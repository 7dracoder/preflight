# Preflight — demo film

An 84-second product film built with [Bang Motion](https://github.com/bangtutorial/bang-motion) (MIT): one continuous camera path through the real app, real captures of the 3D population, and a frame-exact MP4 export. No screen recording, no slides.

## Watch

- `../docs/preflight-demo.mp4` — the rendered film.
- `index.html` — the same film in a browser, autoplay + loop. `?debug=1` adds a scrub bar; `?clean=1` holds frame 0 for rendering.

## What is in it

| Time | Beat | Evidence shown |
|---|---|---|
| 0:00 | Hi — this started with one flag edit | The proposal, the 1,271 identities |
| 0:07 | The dashboard showed the rule, not the 5,004 people | Live experiment + proposals |
| 0:13 | So I built Preflight: rehearse on live Flagsmith data | Real 25.4% result from the engine, 387 ms |
| 0:25 | Why | Every changed identity attributed to “Left VIP” |
| 0:34 | The population | 96 real frames captured from the rotating Three.js view |
| 0:45 | Targeting audit | “Default value of beta_invite is never served”, stamped |
| 0:57 | CI gate | `preflight check` exits 1 above 15% blast radius |
| 1:09 | End card | Repo URL, four verbs, built on Flagsmith's engine |

## Rebuild

The film reads captures of the running app, so start it first:

```bash
npm run build
npm start                     # http://127.0.0.1:8787
```

Then, from the repo root:

```bash
cd video && npm install       # puppeteer + ffmpeg-static

node tools/capture.mjs        # app screenshot, layout boxes, 96 population frames
node tools/serve.mjs          # http://127.0.0.1:5199 in another terminal
node tools/snap.mjs           # optional key frames in .local/keys
node tools/export.mjs         # 2,520 PNG frames -> video/frames/
```

Encode with sound:

```bash
FF=node_modules/ffmpeg-static/ffmpeg.exe
"$FF" -y -framerate 30 -i frames/f%05d.png -i assets/vo.mp3 \
  -filter_complex "[1:a]apad=whole_dur=84[a]" -map 0:v -map "[a]" \
  -c:v libx264 -pix_fmt yuv420p -crf 18 -preset medium \
  -c:a aac -b:a 192k -movflags +faststart ../docs/preflight-demo.mp4
```

## Voice

The narration is one continuous ElevenLabs take (`tools/make-voice.mjs`) — no per-line stitching, so words are never clipped. One uniform tempo fits the take to the film, and the subtitles are rebuilt from ElevenLabs' character timings. It opens with the incident that prompted the project, then explains each product beat in plain language; edit the lines in `LINES` to tell your own version of that story.

```bash
# Edge (default): a natural, conversational young male.
PROVIDER=edge node tools/make-voice.mjs
RATE=-4% PROVIDER=edge node tools/make-voice.mjs

# Murf (default when .local/murf.key exists). Free API trial: https://murf.ai/api
# en-IN-aarav is the young Indian male; en-IN-rohan is the narrator alternative.
PROVIDER=murf node tools/make-voice.mjs
PROVIDER=murf VOICE_ID=en-IN-rohan node tools/make-voice.mjs

# ElevenLabs (needs .local/eleven.key and VOICE_ID)
PROVIDER=elevenlabs VOICE_ID=... node tools/make-voice.mjs
```

The script also rewrites `../docs/preflight-demo.srt` from the measured line lengths.

`tools/pick-voice.mjs` lists young Indian male voices from the ElevenLabs shared library.

## Credits

Structure and export method follow Bang Motion v1.19 by Bang Tutorial, MIT. All product footage is from this repository's own app.
