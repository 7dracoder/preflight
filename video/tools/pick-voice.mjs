/**
 * Find a young Indian male voice in the ElevenLabs shared library and, if
 * ADD=1, add it to the account so text-to-speech can use it.
 *
 *   node video/tools/pick-voice.mjs
 *   ADD=1 node video/tools/pick-voice.mjs
 */
import fs from "node:fs";
import path from "node:path";

const key = fs.readFileSync(path.resolve(import.meta.dirname, "..", "..", ".local", "eleven.key"), "utf8").trim();
const qs = new URLSearchParams({
  gender: "male",
  age: "young",
  accent: "indian",
  page_size: "30",
});
const response = await fetch(`https://api.elevenlabs.io/v1/shared-voices?${qs}`, {
  headers: { "xi-api-key": key },
});
if (!response.ok) {
  console.error(`HTTP ${response.status}: ${await response.text()}`);
  process.exit(1);
}

const data = await response.json();
const voices = data.voices ?? [];
for (const voice of voices) {
  console.log(
    `${voice.voice_id}  ${voice.name.padEnd(22)} ${voice.accent ?? ""} ${voice.age ?? ""} ${voice.gender ?? ""}  ${voice.use_case ?? ""}`,
  );
}

if (!voices.length) {
  console.log("No shared voices matched; browse the library in the ElevenLabs dashboard.");
  process.exit(0);
}

if (process.env.ADD === "1") {
  const voice = voices[0];
  const add = await fetch(
    `https://api.elevenlabs.io/v1/voices/add/${voice.public_owner_id}/${voice.voice_id}`,
    {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ name: voice.name }),
    },
  );
  console.log(`add: HTTP ${add.status} ${await add.text()}`);
}
