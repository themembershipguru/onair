# OnAir build log (rebuild episode 1)

Real wall-clock times. Nothing here is estimated or rounded in our favour.
Built from the feature list in the original README only; their code was never opened.

| When | Event |
|---|---|
| 2026-12-13 01:06:32 IST | TIMER START. Folder created, services check begins. |
| 2026-12-13 01:08:50 IST | SNAG: first service check failed twice. The script model name was retired (404) and the first key was over its voice quota (429). Fix: use gemini-3.8-flash for the script and gemini-3.8-flash-tts for voices, and rotate keys. |
| 2026-12-13 01:08:50 IST | STEP 1-2 START: topic in, outline, two hosts writing a few lines at a time. |
| 2026-12-13 01:11:41 IST | SNAG: first real show. Creating it took 36 s and no audio came. Measured: gemini-3.8-flash took 34.7 s for 4 lines; gemini-3.5-flash-lite took 1.2 s. The two-voice request was rejected (400): the new voice model wants a speaker label on every line. |
| 2026-12-13 01:14:19 IST | STEP 1-2 DONE (server side): show created in 2 s. Each chunk written in 0.9-1.0 s and voiced in 6.0-7.2 s total, for 20-25 s of audio. Gap between segments: 0 ms. Fixes: lite script model, speaker label on every line, voice model returns a WAV file not raw samples. |
| 2026-12-13 01:14:19 IST | STEP 3-6 START: live player, call-in, restyle, share link. |
| 2026-12-13 01:15:49 IST | STEP 3 DONE: live player works in the browser (ON AIR badge, speaking host lit, live captions, transcript). |
| 2026-12-13 01:15:49 IST | STEP 4 DONE, FIRST TRY: caller "Priya" typed a question; the hosts read her name and answered on air 9.8 s later. Chunks: written in 1.4-1.5 s, voiced in 7.4-7.6 s total, gap 0 ms. |
| 2026-12-13 01:19:10 IST | STEP 5 DONE: restyle to sports mid-show; hosts switched in the next chunk and noticed it on air. Take 1 filmed. Call-in to air this time: 27.4 s. |
| 2026-12-13 01:20:48 IST | STEP 6 DONE: a second listener joined the same live show in a phone-sized window (2 listening) and called in as "Sam"; answered on air by name after 27.8 s. |
| 2026-12-13 01:20:48 IST | TIMER STOP: all six scoped steps work. |
| 2026-12-13 01:23:15 IST | AFTER THE TIMER, flaws found in the first full 6-minute show: (1) dead air on 3 of 17 segments (0.9 s, 1.0 s, 2.9 s) because voicing took up to 11.4 s against a 9 s lead; (2) the sign-off thanked "Dave in Seattle and Sarah in Boston", callers who never existed (real callers: Priya, Sam). Fixes: lead raised to 13 s; the script writer now gets the real caller list and is told never to invent one. |
| 2026-12-13 01:30:48 IST | RE-FILMED after the fixes (show 999be85b, "The Strange Biology of the Octopus"): 16 segments, 375.8 s, dead air 0 ms on all 16, voicing 5.6-8.6 s per chunk. Priya answered after 14.2 s, Sam (second listener, phone-sized window, 2 listening) after 25.0 s. Sign-off thanked Priya and Sam only. Usage for this one show: 19 text calls (9,893 in / 2,892 out tokens), 16 voice calls (1,245 in / 9,400 out tokens), 7 retries on busy keys. Footage: footage/take1-desktop.mov, footage/take2-phone.mov (screen only, no sound), show audio + timeline in footage/999be85b/. First filming attempt was wasted: the browser pane was hidden, so it recorded the chat window. |
| 2026-12-13 01:31:45 IST | COST of the filmed 6 min 16 s show at Google's list prices (aistudio.google.com/docs/pricing, read 2026-12-13): script 9,893 in x $0.30/M + 2,892 out x $2.50/M = $0.010; voice 1,245 text tokens x $0.50/M = $0.001 plus 9,400 audio tokens (25 per second) x $6/M (flash-lite-tts) = $0.056, or x $9/M (flash-tts) = $0.085. Total $0.07 to $0.10 per show, depending on which voice model answered. Voice prices double on 2027-01-01. |
