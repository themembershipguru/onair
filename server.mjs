// OnAir: a live AI talk show you can call in to.
// Built from a public feature list only. No code from the original was read.
// Zero dependencies: Node's own http server, Server-Sent Events for the live feed.
import http from 'node:http'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'

const ROOT = new URL('.', import.meta.url)
// Engine log: every console line is also kept and streamed to /engine, so the camera sees the real server.
const logLines = []
const logClients = new Set()
const rawLog = console.log.bind(console)
console.log = (...a) => {
  const line = a.join(' ')
  rawLog(line)
  logLines.push(line)
  if (logLines.length > 200) logLines.shift()
  for (const c of logClients) c.write(`data: ${JSON.stringify(line)}\n\n`)
}
// Keys: GEMINI_API_KEY (and GEMINI_API_KEY_2, _3 ... to rotate on rate limits) from the
// environment or from a .env file next to this one. KEYS_FILE points at another file.
const KEYFILE = process.env.KEYS_FILE ? new URL(`file://${process.env.KEYS_FILE}`) : new URL('.env', ROOT)
let fileEnv = {}
try {
  fileEnv = Object.fromEntries(
    readFileSync(KEYFILE, 'utf8')
      .split('\n')
      .filter((l) => /^[A-Z_0-9]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')])
  )
} catch {}
const env = { ...fileEnv, ...process.env }
const KEYS = Object.keys(env)
  .filter((k) => /^GEMINI_API_KEY/.test(k) && env[k])
  .map((k) => env[k])
if (!KEYS.length) {
  console.error('No Gemini key. Put GEMINI_API_KEY=... in .env (see .env.example) or the environment.')
  process.exit(1)
}
let keyAt = 0

// Measured during the build: gemini-3.8-flash took 34.7 s for four lines, far too slow for a
// live show. The lite models answer in about a second, so they go first.
const TEXT_MODELS = (process.env.TEXT_MODELS || 'gemini-3.5-flash-lite,gemini-flash-lite-latest').split(',')
const TTS_MODELS = (process.env.TTS_MODELS || 'gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts').split(',')
const PORT = Number(process.env.PORT || 4100)
const SAMPLE_RATE = 24000

// ---- usage: every model call is counted, so the cost on screen is real ----------------
const usage = { textCalls: 0, textIn: 0, textOut: 0, ttsCalls: 0, ttsIn: 0, ttsOut: 0, audioSeconds: 0, retries: 0 }
const saveUsage = () => writeFileSync(new URL('usage.json', ROOT), JSON.stringify(usage, null, 2))

/** Tries each model in turn, and every key for each, until one answers. */
async function gemini(models, body) {
  let lastError = ''
  for (const model of [].concat(models)) {
    try {
      return await geminiOne(model, body)
    } catch (err) {
      lastError = String(err.message || err)
    }
  }
  throw new Error(lastError)
}

async function geminiOne(model, body) {
  let lastError = ''
  for (let attempt = 0; attempt < KEYS.length; attempt++) {
    const key = KEYS[(keyAt + attempt) % KEYS.length]
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) {
      keyAt = (keyAt + attempt) % KEYS.length
      return json
    }
    lastError = `${res.status} ${json.error?.message || ''}`.slice(0, 160)
    // Out of quota or unpaid on this key: try the next one.
    if (![429, 402, 403, 500, 503].includes(res.status)) break
    usage.retries++
  }
  throw new Error(`${model}: ${lastError}`)
}

async function writeJson(prompt, system) {
  const json = await gemini(TEXT_MODELS, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.9 },
  })
  usage.textCalls++
  usage.textIn += json.usageMetadata?.promptTokenCount || 0
  usage.textOut += json.usageMetadata?.candidatesTokenCount || 0
  const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || ''
  return JSON.parse(text)
}

function wav(pcm) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(SAMPLE_RATE, 24)
  h.writeUInt32LE(SAMPLE_RATE * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

/** Length in seconds of a WAV file, read from its own header. */
function wavSeconds(buf) {
  const byteRate = buf.readUInt32LE(28)
  let at = 12
  while (at + 8 <= buf.length) {
    const size = buf.readUInt32LE(at + 4)
    if (buf.toString('ascii', at, at + 4) === 'data') return Math.min(size, buf.length - at - 8) / byteRate
    at += 8 + size + (size % 2)
  }
  return (buf.length - 44) / byteRate
}

/** Two hosts, two voices, one request. Returns a WAV file and its length. */
async function speak(lines, hosts) {
  const json = await gemini(TTS_MODELS, {
    // The voice model wants every line labelled with who says it.
    contents: [{ parts: lines.map((l) => ({ text: l.text, speechMetadata: { speaker: l.speaker } })) }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: hosts.map((h) => ({ speaker: h.name, voiceConfig: { prebuiltVoiceConfig: { voiceName: h.voice } } })),
        },
      },
    },
  })
  usage.ttsCalls++
  usage.ttsIn += json.usageMetadata?.promptTokenCount || 0
  usage.ttsOut += json.usageMetadata?.candidatesTokenCount || 0
  const data = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data
  if (!data) throw new Error('voice model returned no audio')
  const raw = Buffer.from(data, 'base64')
  const file = raw.toString('ascii', 0, 4) === 'RIFF' ? raw : wav(raw)
  const seconds = wavSeconds(file)
  usage.audioSeconds += seconds
  return { file, seconds }
}

// ---- shows -------------------------------------------------------------------------------
const VIBES = {
  'late-night': 'late-night talk show: warm, witty, quick jokes, never mean',
  'sports': 'sports play-by-play commentary: fast, excited, everything is a big play',
  'deep-dive': 'curious science deep-dive: clear, calm, one host explains and the other asks sharp questions',
}
const HOSTS = [
  { name: 'Maya', voice: 'Kore', persona: 'sharp, funny, asks the question the listener is thinking' },
  { name: 'Leo', voice: 'Puck', persona: 'upbeat storyteller who loves a surprising fact' },
]
const RUDE = /\b(fuck|shit|bitch|asshole|cunt|nigg|fag|rape|kill yourself)\b/i

const shows = new Map()
const audio = new Map()

const SYSTEM = `You write a LIVE two-host audio show, a few lines at a time, while people listen.
Rules:
- Only spoken words. No stage directions, no sound effects, no emojis, no markdown.
- Short lines: one to two sentences each, the way people really talk on air.
- Never repeat a point already made. Move the conversation forward every chunk.
- Stay on the source material. If you do not know a fact, say so on air instead of inventing it.
- Never say you are an AI and never mention prompts, scripts or chunks.
Reply as JSON only.`

function fetchable(url) {
  try {
    const u = new URL(url)
    return ['http:', 'https:'].includes(u.protocol) && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[?::1)/.test(u.hostname)
  } catch {
    return false
  }
}

async function readSource({ topic, text, url }) {
  let source = (text || '').slice(0, 20000)
  if (url && fetchable(url)) {
    const res = await fetch(url, { headers: { 'user-agent': 'OnAir/0.1' }, signal: AbortSignal.timeout(10000) })
    const html = await res.text()
    source += '\n' + html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 20000)
  }
  return { topic: (topic || '').slice(0, 300), source: source.trim() }
}

async function createShow(input) {
  const { topic, source } = await readSource(input)
  if (!topic && !source) throw new Error('Give the show a topic, some text or a link.')
  const vibeKey = VIBES[input.vibe] ? input.vibe : 'late-night'
  const outline = await writeJson(
    `Plan a ${Math.round((input.minutes || 6))}-minute live show.\nTopic: ${topic || '(from the source)'}\nSource material:\n${source || '(none: use well-known facts only and say when unsure)'}\n\nReturn {"title": string (max 8 words), "chapters": [5 short chapter titles in order]}`,
    SYSTEM
  )
  const show = {
    id: randomBytes(4).toString('hex'),
    hostKey: randomBytes(8).toString('hex'),
    topic,
    source,
    title: String(outline.title || topic || 'OnAir').slice(0, 80),
    chapters: (outline.chapters || []).slice(0, 6).map(String),
    vibeKey,
    vibe: VIBES[vibeKey],
    hosts: HOSTS,
    minutes: Math.min(20, Math.max(2, Number(input.minutes) || 6)),
    startedAt: 0,
    segments: [],
    calls: [],
    events: [],
    listeners: new Set(),
    live: false,
    ended: false,
    producing: false,
    scheduledEnd: 0,
    spoken: [],
  }
  shows.set(show.id, show)
  return show
}

function send(show, type, data) {
  const event = { type, at: Date.now(), ...data }
  show.events.push(event)
  const frame = `data: ${JSON.stringify(event)}\n\n`
  for (const res of show.listeners) res.write(frame)
}

function publicState(show) {
  return {
    id: show.id,
    title: show.title,
    chapters: show.chapters,
    vibeKey: show.vibeKey,
    hosts: show.hosts.map((h) => ({ name: h.name })),
    live: show.live,
    ended: show.ended,
    startedAt: show.startedAt,
    now: Date.now(),
    listeners: show.listeners.size,
    segments: show.segments.filter((s) => s.endsAt > Date.now() - 60000),
    calls: show.calls.map((c) => ({ id: c.id, name: c.name, message: c.message, status: c.status, askedAt: c.askedAt, onAirAt: c.onAirAt })),
  }
}

/** Writes and voices the next few lines, then puts them on the shared clock. */
async function produce(show) {
  if (show.producing || show.ended) return
  show.producing = true
  try {
    const elapsed = show.startedAt ? (Date.now() - show.startedAt) / 1000 : 0
    const index = show.segments.length
    const finale = elapsed > show.minutes * 60 - 25
    const chapter = show.chapters[Math.min(show.chapters.length - 1, Math.floor((elapsed / (show.minutes * 60)) * show.chapters.length))] || ''
    const pending = show.calls.filter((c) => c.status === 'waiting')
    // The first full show thanked two callers who never existed, so the real list is spelled out.
    const answered = [...new Set(show.calls.filter((c) => c.status === 'on-air').map((c) => c.name))]
    const [a, b] = show.hosts
    const started = Date.now()
    const out = await writeJson(
      `Show: "${show.title}". Style right now: ${show.vibe}.
Hosts: ${a.name} (${a.persona}) and ${b.name} (${b.persona}).
Source material:
${show.source || '(none: use well-known facts about "' + show.topic + '" only)'}

Chapters: ${show.chapters.join(' | ')}
Current chapter: ${chapter}
Last lines on air:
${show.spoken.slice(-10).map((l) => `${l.speaker}: ${l.text}`).join('\n') || '(the show has not started)'}

${index === 0 ? `This is the OPENING: welcome listeners, say the hosts' names and what the show is about, in the first two lines.` : ''}
${show.restyled ? `The style just changed to "${show.vibe}". Switch to it immediately, and have one host notice the change in a few words.` : ''}
${pending.length ? `LISTENER CALL-INS, answer them NOW, first thing in this chunk. Read the caller's name and their message aloud, then answer in character:\n${pending.map((c) => `- ${c.name} says: "${c.message}"`).join('\n')}` : ''}
${
  finale
    ? `This is the SIGN-OFF: wrap up in a sentence each and say goodbye. ${
        answered.length
          ? `Thank these callers by name, and ONLY these: ${answered.join(', ')}.`
          : 'Nobody called in today, so do not thank any caller.'
      }`
    : `Real callers so far: ${answered.join(', ') || 'none'}. Never mention a caller who is not in that list, and never invent a caller, a name or a city.`
}

Write the next ${pending.length ? 5 : 4} lines, alternating speakers.
Return {"lines": [{"speaker": "${a.name}" or "${b.name}", "text": string}]}`,
      SYSTEM
    )
    const lines = (out.lines || [])
      .filter((l) => l && typeof l.text === 'string' && show.hosts.some((h) => h.name === l.speaker))
      .slice(0, 6)
      .map((l) => ({ speaker: l.speaker, text: l.text.replace(/\s+/g, ' ').trim() }))
    if (!lines.length) throw new Error('script model returned no lines')
    const wroteMs = Date.now() - started
    const { file, seconds } = await speak(lines, show.hosts)
    const madeMs = Date.now() - started
    const audioId = `${show.id}-${index}`
    audio.set(audioId, file)
    if (!show.startedAt) show.startedAt = Date.now() + 600
    const startsAt = Math.max(Date.now() + 400, show.scheduledEnd || show.startedAt)
    const gapMs = show.scheduledEnd ? Math.max(0, startsAt - show.scheduledEnd) : 0
    show.scheduledEnd = startsAt + seconds * 1000
    const segment = { index, lines, audio: `/audio/${audioId}.wav`, seconds, startsAt, endsAt: show.scheduledEnd, wroteMs, madeMs, gapMs, vibeKey: show.vibeKey, chapter }
    show.segments.push(segment)
    show.spoken.push(...lines)
    show.restyled = false
    for (const c of pending) {
      c.status = 'on-air'
      c.onAirAt = startsAt
    }
    const clock = new Date().toTimeString().slice(0, 8)
    console.log(`${clock}  segment ${String(index + 1).padStart(2)}  written ${(wroteMs / 1000).toFixed(1)}s  voiced ${((madeMs - wroteMs) / 1000).toFixed(1)}s  ${seconds.toFixed(1)}s of talk  dead air ${gapMs} ms`)
    for (const c of pending) console.log(`${clock}  CALLER ${c.name} goes on air ${((startsAt - c.askedAt) / 1000).toFixed(1)}s after hitting send`)
    send(show, 'segment', { segment })
    if (pending.length) send(show, 'calls', { calls: publicState(show).calls })
    if (finale) {
      show.ended = true
      setTimeout(() => send(show, 'ended', {}), Math.max(0, show.scheduledEnd - Date.now()))
    }
  } catch (err) {
    console.log(`${new Date().toTimeString().slice(0, 8)}  ERROR ${String(err.message || err).slice(0, 120)} (retrying)`)
    send(show, 'error', { message: String(err.message || err).slice(0, 200) })
    await new Promise((r) => setTimeout(r, 1500))
  } finally {
    show.producing = false
    saveUsage()
  }
}

// Keep each live show a little ahead of what is playing, and no further: the shorter the
// lead, the sooner a call-in gets on air.
// 9 s was too tight: voicing a chunk took up to 11.4 s in the first full show, which left
// dead air of 0.9, 1.0 and 2.9 s on 3 of 17 segments.
const LEAD_MS = Number(process.env.LEAD_MS || 13000)
setInterval(() => {
  for (const show of shows.values()) {
    if (!show.live || show.ended || show.producing) continue
    const waiting = show.calls.some((c) => c.status === 'waiting')
    if (show.scheduledEnd - Date.now() < LEAD_MS || (waiting && show.scheduledEnd - Date.now() < LEAD_MS + 8000)) void produce(show)
  }
}, 250)

// ---- http ----------------------------------------------------------------------------------
const body = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (c) => {
      raw += c
      if (raw.length > 200000) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'))
      } catch {
        resolve({})
      }
    })
  })
const reply = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const parts = url.pathname.split('/').filter(Boolean)
  try {
    if (req.method === 'GET' && (url.pathname === '/' || parts[0] === 's')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(readFileSync(new URL('public/index.html', ROOT)))
    }
    if (req.method === 'GET' && parts[0] === 'audio') {
      const clip = audio.get((parts[1] || '').replace('.wav', ''))
      if (!clip) return reply(res, 404, { error: 'not found' })
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': clip.length, 'cache-control': 'public, max-age=3600' })
      return res.end(clip)
    }
    if (req.method === 'GET' && url.pathname === '/engine') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(readFileSync(new URL('public/engine.html', ROOT)))
    }
    if (req.method === 'GET' && url.pathname === '/api/log') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      for (const l of logLines.slice(-40)) res.write(`data: ${JSON.stringify(l)}\n\n`)
      logClients.add(res)
      req.on('close', () => logClients.delete(res))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/log' && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress)) {
      const { line } = await body(req)
      console.log(String(line || '').slice(0, 300))
      return reply(res, 200, { ok: true })
    }
    if (req.method === 'GET' && url.pathname === '/api/usage') return reply(res, 200, usage)
    if (req.method === 'POST' && url.pathname === '/api/shows') {
      const t0 = Date.now()
      const show = await createShow(await body(req))
      console.log(`${new Date().toTimeString().slice(0, 8)}  new show "${show.title}" planned in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${show.chapters.length} chapters`)
      return reply(res, 200, { id: show.id, hostKey: show.hostKey, title: show.title, chapters: show.chapters })
    }
    const show = shows.get(parts[2])
    if (parts[0] === 'api' && parts[1] === 'shows' && show) {
      const action = parts[3]
      if (req.method === 'GET' && !action) return reply(res, 200, publicState(show))
      if (req.method === 'GET' && action === 'live') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
        res.write(`data: ${JSON.stringify({ type: 'hello', at: Date.now(), state: publicState(show) })}\n\n`)
        show.listeners.add(res)
        send(show, 'listeners', { count: show.listeners.size })
        console.log(`${new Date().toTimeString().slice(0, 8)}  listener joined, ${show.listeners.size} listening`)
        req.on('close', () => {
          show.listeners.delete(res)
          send(show, 'listeners', { count: show.listeners.size })
        })
        return
      }
      const input = req.method === 'POST' ? await body(req) : {}
      const isHost = input.hostKey === show.hostKey
      if (req.method === 'POST' && action === 'start') {
        if (!isHost) return reply(res, 403, { error: 'Only the creator can start the show.' })
        if (!show.live) {
          show.live = true
          send(show, 'live', {})
          void produce(show)
        }
        return reply(res, 200, { ok: true })
      }
      if (req.method === 'POST' && action === 'call') {
        const name = String(input.name || 'A listener').replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 24) || 'A listener'
        const message = String(input.message || '').replace(/\s+/g, ' ').trim().slice(0, 240)
        if (!message) return reply(res, 400, { error: 'Type a message first.' })
        if (show.ended) return reply(res, 400, { error: 'The show has ended.' })
        const call = { id: randomBytes(3).toString('hex'), name, message, askedAt: Date.now(), status: RUDE.test(message + ' ' + name) ? 'skipped' : 'waiting' }
        show.calls.push(call)
        console.log(`${new Date().toTimeString().slice(0, 8)}  call-in from ${name}: "${message.slice(0, 60)}"`)
        send(show, 'calls', { calls: publicState(show).calls })
        return reply(res, 200, { id: call.id, status: call.status })
      }
      if (req.method === 'POST' && action === 'style') {
        if (!isHost) return reply(res, 403, { error: 'Only the creator can restyle the show.' })
        if (!VIBES[input.vibe]) return reply(res, 400, { error: 'Unknown style.' })
        show.vibeKey = input.vibe
        show.vibe = VIBES[input.vibe]
        show.restyled = true
        show.restyledAt = Date.now()
        send(show, 'style', { vibeKey: show.vibeKey })
        return reply(res, 200, { ok: true })
      }
      if (req.method === 'GET' && action === 'export') {
        // Saves the show exactly as it went out: every clip, and when each one played.
        const dir = new URL(`footage/${show.id}/`, ROOT)
        mkdirSync(dir, { recursive: true })
        for (const seg of show.segments) writeFileSync(new URL(`seg-${String(seg.index).padStart(3, '0')}.wav`, dir), audio.get(`${show.id}-${seg.index}`))
        writeFileSync(new URL('timeline.json', dir), JSON.stringify({ ...publicState(show), segments: show.segments, events: show.events.filter((e) => e.type !== 'segment'), usage }, null, 2))
        return reply(res, 200, { saved: show.segments.length, dir: `footage/${show.id}` })
      }
      if (req.method === 'POST' && action === 'end') {
        if (!isHost) return reply(res, 403, { error: 'Only the creator can end the show.' })
        show.minutes = 0
        return reply(res, 200, { ok: true })
      }
    }
    reply(res, 404, { error: 'not found' })
  } catch (err) {
    reply(res, 500, { error: String(err.message || err).slice(0, 200) })
  }
})

server.listen(PORT, '0.0.0.0', () => {
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address
  console.log(`OnAir is up: http://localhost:${PORT}` + (lan ? `  (phones on this Wi-Fi: http://${lan}:${PORT})` : ''))
})
