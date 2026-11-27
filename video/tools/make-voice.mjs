/**
 * Narration for the Preflight film.
 *
 * The film is one fixed 84-second camera journey, so every line has an absolute
 * start time tied to what is on screen. Edge and Murf generate one line at a
 * time; ElevenLabs renders the whole script as a single take and applies one
 * uniform tempo, because stitching per-line clips made words sound clipped.
 *
 *   node video/tools/make-voice.mjs                 # Murf if .local/murf.key exists, else Edge
 *   PROVIDER=edge node video/tools/make-voice.mjs   # Microsoft neural voice
 *   PROVIDER=murf VOICE_ID=en-IN-aarav node ...     # Murf trial voice
 *   PROVIDER=elevenlabs VOICE_ID=... node ...       # ElevenLabs (needs .local/eleven.key)
 *
 * Edge default: en-US-BrianMultilingualNeural, a young, conversational male.
 * Murf has the Indian English males: en-IN-aarav (young) and en-IN-rohan.
 *
 * The film opens on the builder, then the incident that caused it, so the
 * product beats read as the answer rather than a feature list. Edit the two
 * opening lines and the sign-off to match your own story.
 *
 * Also writes docs/preflight-demo.srt from the measured line lengths.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ffmpeg = require("ffmpeg-static");

const ROOT = path.resolve(import.meta.dirname, "..");
const WORK = path.resolve(ROOT, "..", ".local", "vo");
const OUT = path.join(ROOT, "assets", "vo.mp3");
const SRT = path.resolve(ROOT, "..", "docs", "preflight-demo.srt");
const DURATION = 84;
const TRIM = path.join(WORK, "trim");
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(TRIM, { recursive: true });

/* at = seconds into the film. Keep each line inside its scene. */
const LINES = [
  {
    at: 0.3,
    text: "Hi. This all started with one flag edit, and one bad call I still think about.",
  },
  {
    at: 4.0,
    text: "Last year, that edit sent our VIP price to every single customer at once, in production.",
  },
  {
    at: 8.95,
    text: "The dashboard showed the rule, but not the 5,004 people it moved, or who they were.",
  },
  {
    at: 13.7,
    text: "So I built Preflight. It rehearses your change on your live Flagsmith data: the same 5,004 identities, the same engine production runs, so nothing drifts.",
  },
  { at: 23.2, text: "Before and after, side by side." },
  {
    at: 25.2,
    text: "1,271 customers get a different answer. That's 25.4 percent of everyone we tested, found in 387 milliseconds.",
  },
  { at: 32.5, text: "They left VIP, so their price quietly reverts." },
  {
    at: 35.7,
    text: "Every dot is a real identity: its value, its orders, its country, pulled from real data.",
  },
  {
    at: 41.0,
    text: "Red is a different answer. That's the blast radius, and it's the only number that matters.",
  },
  { at: 45.4, text: "I've merged changes like that blind, more than once. I won't do it again." },
  {
    at: 49.5,
    text: "Preflight's audit found a rule that's never served: one segment overrides everyone, so editing it does nothing at all. It looks live, but it isn't.",
  },
  {
    at: 57.4,
    text: "In CI, one command fails the pull request whenever a change goes over your blast-radius budget, before it merges.",
  },
  {
    at: 63.2,
    text: "Nothing writes to production until a real human approves it. Every time, no exceptions. That's the whole point.",
  },
  { at: 69.7, text: "Rehearse. Explain. Audit. Gate. That's the whole loop, every single time." },
  {
    at: 74.0,
    text: "Preflight is open source, built on Flagsmith's own engine, and free to run right now.",
  },
  {
    at: 79.3,
    text: "Try it on your next flag change, before it reaches production. It's one command, and it's free.",
  },
];

const EDGE_VOICE = process.env.VOICE_ID || "en-US-BrianMultilingualNeural";
const EDGE_RATE = process.env.RATE || "-2%";

/* ElevenLabs leaves up to a second of silence at the end of a clip. Trim it so
   the fit below stretches speech rather than silence. */
function trimTail(input, output) {
  const result = spawnSync(
    ffmpeg,
    [
      "-y",
      "-i",
      input,
      "-af",
      "silenceremove=stop_periods=-1:stop_duration=0.2:stop_threshold=-50dB",
      "-c:a",
      "libmp3lame",
      "-q:a",
      "2",
      output,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0 || !fs.existsSync(output) || fs.statSync(output).size < 1000) return input;
  return output;
}

function duration(file) {
  const result = spawnSync(ffmpeg, ["-i", file], { encoding: "utf8" });
  const match = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(result.stderr ?? "");
  if (!match) throw new Error(`Could not read duration of ${file}`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function edge(text, index) {
  const file = path.join(WORK, `${String(index + 1).padStart(2, "0")}.mp3`);
  let last = "";
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const result = spawnSync(
      "python",
      [
        "-m",
        "edge_tts",
        "--voice",
        EDGE_VOICE,
        `--rate=${EDGE_RATE}`,
        "--text",
        text,
        "--write-media",
        file,
      ],
      { encoding: "utf8" },
    );
    if (result.status === 0 && fs.existsSync(file) && fs.statSync(file).size > 2000) return;
    last = result.stderr || "edge-tts failed";
    await sleep(1200 * attempt);
  }
  throw new Error(`line ${index + 1}: ${last}`);
}

async function murf(text, index) {
  const key = fs.readFileSync(path.resolve(ROOT, "..", ".local", "murf.key"), "utf8").trim();
  const voice = process.env.VOICE_ID || "en-IN-aarav";
  const file = path.join(WORK, `${String(index + 1).padStart(2, "0")}.mp3`);

  const response = await fetch("https://api.murf.ai/v1/speech/generate", {
    method: "POST",
    headers: { "api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      text,
      voiceId: voice,
      locale: "en-IN",
      format: "MP3",
      sampleRate: 48000,
      channelType: "MONO",
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Murf HTTP ${response.status}: ${detail}`);
  }
  const data = await response.json();
  if (!data.audioFile) throw new Error(`Murf returned no audioFile: ${JSON.stringify(data).slice(0, 300)}`);

  const audio = await fetch(data.audioFile);
  if (!audio.ok) throw new Error(`Could not download Murf audio: HTTP ${audio.status}`);
  fs.writeFileSync(file, Buffer.from(await audio.arrayBuffer()));
}

function elevenlabs(text, index, previous, next) {
  const key = fs.readFileSync(path.resolve(ROOT, "..", ".local", "eleven.key"), "utf8").trim();
  const voice = process.env.VOICE_ID;
  if (!voice) throw new Error("VOICE_ID is not set");

  const body = {
    text,
    model_id: process.env.MODEL_ID || "eleven_multilingual_v2",
    voice_settings: { stability: 0.42, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true },
    previous_text: previous || undefined,
    next_text: next || undefined,
  };

  const response = spawnSync(
    "curl",
    [
      "-sS",
      "-X",
      "POST",
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
      "-H",
      `xi-api-key: ${key}`,
      "-H",
      "content-type: application/json",
      "--data-binary",
      JSON.stringify(body),
      "-o",
      path.join(WORK, `${String(index + 1).padStart(2, "0")}.mp3`),
      "-w",
      "%{http_code}",
    ],
    { encoding: "utf8" },
  );
  if (response.stdout.trim() !== "200") throw new Error(`ElevenLabs HTTP ${response.stdout.trim()}`);
}

/* ---------- subtitles ---------- */

function stamp(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const r = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${r}`;
}

function wrap(text, max = 46) {
  const words = text.split(/\s+/);
  const out = [];
  let line = "";
  for (const word of words) {
    if (!line) line = word;
    else if (`${line} ${word}`.length <= max) line += ` ${word}`;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out;
}

function splitLong(sentence, max) {
  if (sentence.length <= max) return [sentence];
  for (const cut of [": ", " — ", ", "]) {
    let best = -1;
    for (let index = sentence.indexOf(cut); index !== -1; index = sentence.indexOf(cut, index + 1)) {
      if (Math.abs(index - sentence.length / 2) < Math.abs(best - sentence.length / 2)) best = index;
    }
    if (best > 8) {
      const left = sentence.slice(0, best + cut.length).trim();
      const right = sentence.slice(best + cut.length).trim();
      if (left.length > 8 && right.length > 8) {
        return [...splitLong(left, max), ...splitLong(right, max)];
      }
    }
  }
  return wrap(sentence, max);
}

function splitCues(text) {
  const sentences = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  const pieces = sentences.flatMap((sentence) => splitLong(sentence, 88));
  const cues = [];
  for (const piece of pieces) {
    const last = cues[cues.length - 1];
    const combined = last ? `${last} ${piece}` : "";
    if (last && combined.length <= 92 && wrap(combined, 46).length <= 2) {
      cues[cues.length - 1] = combined;
    } else cues.push(piece);
  }
  return cues;
}

function writeSrt(entries) {
  const blocks = [];
  entries.forEach((entry, index) => {
    blocks.push(
      `${index + 1}\n${stamp(entry.start)} --> ${stamp(entry.end)}\n${entry.text}\n`,
    );
  });
  fs.writeFileSync(SRT, blocks.join("\n"), "utf8");
}

/* ---------- main ---------- */

const provider =
  process.env.PROVIDER ||
  (fs.existsSync(path.resolve(ROOT, "..", ".local", "murf.key")) ? "murf" : "edge");

/* ElevenLabs: one continuous take for the whole film, slowed as a single piece.
   Stitching per-line clips is what made words sound clipped and unnatural. */
async function elevenFull() {
  const key = fs.readFileSync(path.resolve(ROOT, "..", ".local", "eleven.key"), "utf8").trim();
  const voice = process.env.VOICE_ID;
  if (!voice) throw new Error("VOICE_ID is not set");
  const text = LINES.map((line) => line.text).join(" ");
  const body = {
    text,
    model_id: process.env.MODEL_ID || "eleven_multilingual_v2",
    voice_settings: { stability: 0.42, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true },
  };
  const target = DURATION - 0.6;
  let best = null;
  /* ElevenLabs pacing varies between calls, so keep the take whose length is
     closest to the film and let one uniform tempo cover the difference. */
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}/with-timestamps?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw new Error(`ElevenLabs HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const data = await response.json();
    const file = path.join(WORK, `full-${attempt}.mp3`);
    fs.writeFileSync(file, Buffer.from(data.audio_base64, "base64"));
    const length = duration(file);
    process.stdout.write(`take ${attempt}: ${length.toFixed(2)}s\n`);
    if (!best || Math.abs(length - target) < Math.abs(best.length - target)) best = { data, file, length };
    if (Math.abs(length - target) <= target * 0.03) break;
  }

  const raw = best.file;
  const rawDuration = best.length;
  const data = best.data;
  const tempo = Math.min(1.25, Math.max(0.85, rawDuration / target));
  const start = 0.3;
  const delay = Math.round(start * 1000);

  const mix = spawnSync(
    ffmpeg,
    [
      "-y",
      "-i",
      raw,
      "-af",
      `atempo=${tempo.toFixed(3)},highpass=f=70,adelay=${delay}|${delay},apad=whole_dur=${DURATION},loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.94`,
      "-ar",
      "44100",
      "-ac",
      "2",
      "-b:a",
      "192k",
      OUT,
    ],
    { encoding: "utf8" },
  );
  if (mix.status !== 0) {
    process.stderr.write(mix.stderr?.slice(-2000) ?? "");
    throw new Error("ffmpeg mix failed");
  }

  const align = data.alignment;
  let cursor = 0;
  const cues = [];
  LINES.forEach((line) => {
    const from = align.character_start_times_seconds[cursor] / tempo + start;
    const to = align.character_end_times_seconds[cursor + line.text.length - 1] / tempo + start;
    cursor += line.text.length + 1;
    const chunks = splitCues(line.text);
    const totalChars = chunks.reduce((sum, chunk) => sum + chunk.replace(/\n/g, " ").length, 0);
    let at = from;
    chunks.forEach((chunk, index) => {
      const share = (chunk.replace(/\n/g, " ").length / totalChars) * (to - from);
      const end = index === chunks.length - 1 ? to + 0.05 : at + share - 0.04;
      cues.push({ start: at, end: Math.min(DURATION - 0.2, end), text: wrap(chunk, 46).join("\n") });
      at += share;
    });
  });
  for (let index = 0; index < cues.length - 1; index += 1) {
    const limit = cues[index + 1].start - 0.05;
    if (cues[index].end > limit && limit > cues[index].start + 0.2) cues[index].end = limit;
  }
  writeSrt(cues);

  process.stdout.write(
    `full take ${rawDuration.toFixed(2)}s, tempo ${tempo.toFixed(3)}, ${cues.length} cues\n`,
  );
  process.stdout.write(`Wrote ${OUT}\nWrote ${SRT}\n`);
}

const srtOnly = process.env.SRT_ONLY === "1";
if (provider === "elevenlabs" && process.env.PER_LINE !== "1") {
  await elevenFull();
  process.exit(0);
}
if (!srtOnly) {
  for (let index = 0; index < LINES.length; index += 1) {
    process.stdout.write(`${index + 1}. ${provider}\n`);
    if (provider === "edge") await edge(LINES[index].text, index);
    else if (provider === "murf") await murf(LINES[index].text, index);
    else if (provider === "elevenlabs")
      elevenlabs(LINES[index].text, index, LINES[index - 1]?.text, LINES[index + 1]?.text);
    else throw new Error(`Unknown PROVIDER "${provider}" (edge, murf or elevenlabs)`);
  }
}

const files = LINES.map((_, index) => {
  const name = `${String(index + 1).padStart(2, "0")}.mp3`;
  return trimTail(path.join(WORK, name), path.join(TRIM, name));
});
const durations = files.map(duration);
const filters = [];
const pads = [];
const subtitles = [];

files.forEach((file, index) => {
  const next = LINES[index + 1]?.at ?? DURATION;
  /* Leave a short beat before the next scene, and stretch or squeeze the line to
     land there, so the narration never trails off into a long silence. */
  const available = next - LINES[index].at - 0.3;
  const tempo =
    durations[index] > available
      ? Math.min(1.18, durations[index] / available)
      : Math.max(0.82, durations[index] / available);
  const fitted = durations[index] / tempo;
  const delay = Math.round(LINES[index].at * 1000);
  const fadeOut = Math.max(0, fitted - 0.08);
  filters.push(
    `[${index}:a]highpass=f=70,atempo=${tempo.toFixed(3)},afade=t=in:st=0:d=0.02,afade=t=out:st=${fadeOut.toFixed(2)}:d=0.08,adelay=${delay}|${delay},apad=pad_dur=0.08[a${index}]`,
  );
  pads.push(`[a${index}]`);

  const chunks = splitCues(LINES[index].text);
  let cursor = LINES[index].at;
  const totalChars = chunks.reduce((sum, chunk) => sum + chunk.replace(/\n/g, " ").length, 0);
  chunks.forEach((chunk, chunkIndex) => {
    const chars = chunk.replace(/\n/g, " ").length;
    const share = (chars / totalChars) * fitted;
    const start = cursor;
    const end = chunkIndex === chunks.length - 1 ? start + share : start + share - 0.04;
    subtitles.push({ start, end: Math.min(DURATION - 0.2, end), text: wrap(chunk, 46).join("\n") });
    cursor += share;
  });

  process.stdout.write(
    `${index + 1}: ${durations[index].toFixed(2)}s at ${LINES[index].at.toFixed(1)}s` +
      `${tempo > 1 ? ` (tempo ${tempo.toFixed(2)})` : ""}${tempo >= 1.18 ? "  <-- TIGHT" : ""}\n`,
  );
});

const args = [
  "-y",
  ...files.flatMap((file) => ["-i", file]),
  "-filter_complex",
  `${filters.join(";")};${pads.join("")}amix=inputs=${files.length}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.94[out]`,
  "-map",
  "[out]",
  "-ar",
  "44100",
  "-ac",
  "2",
  "-b:a",
  "192k",
  OUT,
];

const encode = spawnSync(ffmpeg, args, { encoding: "utf8" });
if (encode.status !== 0) {
  process.stderr.write(encode.stderr?.slice(-2000) ?? "");
  throw new Error("ffmpeg mix failed");
}

writeSrt(subtitles);
process.stdout.write(`\nWrote ${OUT}\nWrote ${SRT}\n`);
