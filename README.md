# OnAir

A live AI talk show you can call in to. Type a topic, and two hosts (Maya and Leo) go on air, writing and voicing the show a few lines at a time. Anyone with the link hears the same second of the show. Type a question to call in, and the hosts read your name and answer it on air.

Built for episode 1 of **AI Era by Neel**'s rebuild series: an award-winning app, rebuilt from its public feature list against a running clock. The real build times, failures and costs are in [BUILDLOG.md](BUILDLOG.md).

## Credit

OnAir is a rebuild of the idea behind [Impromptu: AI Podcasts](https://github.com/AstroMC98/Impromptu), an award winner. It was built only from that project's public feature list. None of its code was opened or copied. Go and look at the original.

## What it does

- Create a show from any topic; it starts in about 2 seconds
- Two hosts with their own voices, live captions and a transcript
- Call in with a typed question; answered on air in roughly 10-30 seconds
- Change the show's style mid-show (for example to a sports broadcast)
- Share link: every listener hears the same moment, with a listener count

## Run it

Needs Node 18 or newer and a Gemini API key. No packages to install.

```bash
cp .env.example .env    # then put your key in .env
node server.mjs
```

Open http://localhost:4100. Phones on the same Wi-Fi can use the second address it prints.

Open http://localhost:4100/engine to watch the show next to the live server log: every segment's write and voice time, dead air, and how long each caller waited.

Settings (environment variables): `PORT` (default 4100), `LEAD_MS` (how far ahead the show is written, default 13000), `TEXT_MODELS` and `TTS_MODELS` (comma-separated, tried in order), `KEYS_FILE` (read keys from another file).

## Cost

One 6-minute show cost about $0.07 to $0.10 at Google's list prices in December 2026. How that was worked out is in [BUILDLOG.md](BUILDLOG.md). Prices change, so check your own usage at `/api/usage`.

## How it works

One file of Node (`server.mjs`, no dependencies) and one page (`public/index.html`). The server keeps a shared clock per show, writes the script in small chunks with a fast Gemini text model, voices each chunk with Gemini's two-speaker voice model, and streams segments to every listener over Server-Sent Events. Callers' questions go into the next chunk the writer produces.

## License

MIT
