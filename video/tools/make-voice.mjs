/**
 * Narration assembly.
 *
 * Each scene owns a fixed slot of the film. A line is synthesised, then gently
 * time-stretched to fit its slot so the edit never drifts.
 *
 *   node video/tools/make-voice.mjs            # Murf if .local/murf.key exists
 *   SCRATCH=1 node video/tools/make-voice.mjs  # Microsoft en-IN male, timing only
 *
 * Murf: free trial at https://murf.ai/api (100k chars, no card). Save the key in
 * .local/murf.key. VOICE_ID defaults to en-IN-aarav; en-IN-rohan is the other
 * English (India) male narrator.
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
fs.mkdirSync(WORK, { recursive: true });

const LINES = [
  "A flag change looks small. This one moves a quarter of your customers.",
  "Your dashboard shows the rule. It never shows the people it moves.",
  "Preflight evaluates your live Flagsmith environment, and a copy with the change applied, against the same five thousand identities, using Flagsmith's own engine.",
  "Twelve hundred and seventy-one customers change. Every one explained: they left V I P, so their pricing reverts.",
  "Every dot is an identity: lifetime value, orders, country. Red is a different answer. That's the blast radius.",
  "Then it audits the targeting. The beta default has never been served, because one segment overrides everyone. Editing it does nothing.",
  "Gate it in C I. One command fails the pull request above your blast-radius budget. Nothing writes until a human approves.",
  "Rehearse. Explain. Audit. Gate. Preflight. Open source, built on Flagsmith.",
];

const STARTS = [0, 7, 13.5, 25, 34.5, 45, 57, 69];
const SLOTS = [7, 6.5, 11.5, 9.5, 10.5, 12, 12, 15];

function duration(file) {
  const result = spawnSync(ffmpeg, ["-i", file], { encoding: "utf8" });
  const match = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(result.stderr ?? "");
  if (!match) throw new Error(`Could not read duration of ${file}`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function elevenlabs(text, index, previous, next) {
  const key = fs.readFileSync(path.resolve(ROOT, "..", ".local", "eleven.key"), "utf8").trim();
  const voice = process.env.VOICE_ID;
  if (!voice) throw new Error("VOICE_ID is not set");

  const body = {
    text,
    model_id: process.env.MODEL_ID || "eleven_multilingual_v2",
    voice_settings: {
      stability: 0.42,
      similarity_boost: 0.8,
      style: 0.35,
      use_speaker_boost: true,
    },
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

  if (response.stdout.trim() !== "200") {
    throw new Error(`ElevenLabs HTTP ${response.stdout.trim()}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function scratch(text, index) {
  const file = path.join(WORK, `${String(index + 1).padStart(2, "0")}.mp3`);
  let last = "";
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const result = spawnSync(
      "python",
      [
        "-m",
        "edge_tts",
        "--voice",
        "en-IN-PrabhatNeural",
        "--rate=+6%",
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
  const key = fs
    .readFileSync(path.resolve(ROOT, "..", ".local", "murf.key"), "utf8")
    .trim();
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

const scratchMode = process.env.SCRATCH === "1";
const murfKey = path.resolve(ROOT, "..", ".local", "murf.key");
const murfMode = !scratchMode && fs.existsSync(murfKey);
const provider = scratchMode ? "scratch" : murfMode ? "murf" : "elevenlabs";
for (let index = 0; index < LINES.length; index += 1) {
  process.stdout.write(`${index + 1}. ${provider}\n`);
  if (scratchMode) await scratch(LINES[index], index);
  else if (murfMode) await murf(LINES[index], index);
  else elevenlabs(LINES[index], index, LINES[index - 1], LINES[index + 1]);
}

const files = LINES.map((_, index) => path.join(WORK, `${String(index + 1).padStart(2, "0")}.mp3`));
const durations = files.map(duration);
const filters = [];
const pads = [];

files.forEach((file, index) => {
  const fit = Math.max(0.5, SLOTS[index] - 0.45);
  const tempo = durations[index] > fit ? Math.min(1.4, durations[index] / fit) : 1;
  const delay = Math.round(STARTS[index] * 1000);
  filters.push(
    `[${index}:a]atempo=${tempo.toFixed(3)},adelay=${delay}|${delay},apad=pad_dur=0.1[a${index}]`,
  );
  pads.push(`[a${index}]`);
  process.stdout.write(
    `${index + 1}: ${durations[index].toFixed(2)}s in ${SLOTS[index]}s slot (tempo ${tempo.toFixed(2)})\n`,
  );
});

const args = [
  "-y",
  ...files.flatMap((file) => ["-i", file]),
  "-filter_complex",
  `${filters.join(";")};${pads.join("")}amix=inputs=${files.length}:normalize=0,alimiter=limit=0.95[out]`,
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

process.stdout.write(`\nWrote ${OUT}\n`);
