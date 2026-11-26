#!/usr/bin/env node
/**
 * Simulated traffic for the trial_cta_copy experiment.
 *
 * Every user is its own identity, used for both the exposure (getExperimentFlag)
 * and the conversion (trackEvent), which is how Flagsmith joins them.
 *
 * Usage:
 *   npm run simulate                                  # 300 users, defaults below
 *   npm run simulate -- --users 500 --lift 1          # more traffic, bigger effect
 *   npm run simulate -- --users 300 --seed 7          # a different reproducible run
 *
 * Options: --users, --convert, --lift, --concurrency, --seed
 */
import { createFlagsmithInstance } from "@flagsmith/flagsmith/isomorphic";

const FLAG_NAME = "trial_cta_copy";
const EVENT_NAME = "purchase_completed";
const CONTROL_VALUE = "control";

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const USERS = Number(option("users", 300));
const CONVERSION_RATE = Number(option("convert", 0.08)); // control baseline
const LIFT = Number(option("lift", 0.75)); // treatment converts this much more often
const CONCURRENCY = Math.max(1, Number(option("concurrency", 8)));
const SEED = Number(option("seed", 42));

// The page reads .env through Vite; here the same file is loaded directly.
try {
  process.loadEnvFile(".env");
} catch {
  // .env is optional when the variables are already exported.
}

const ENV_KEY = process.env.VITE_FLAGSMITH_ENV_KEY;
const API_URL = process.env.VITE_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";
const EVENTS_URL = process.env.VITE_FLAGSMITH_EVENTS_URL ?? "http://localhost:8000/api/";

if (!ENV_KEY) {
  console.error("Missing VITE_FLAGSMITH_ENV_KEY. Copy .env.example to .env and add the key.");
  process.exit(1);
}

// Deterministic per-user randomness, so a run can be repeated with the same seed.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function newClient() {
  const client = createFlagsmithInstance();
  await client.init({
    environmentID: ENV_KEY,
    enableEvents: true,
    api: API_URL,
    eventProcessorConfig: { eventsApiUrl: EVENTS_URL },
  });
  return client;
}

async function visit(client, index) {
  const id = `sim_${String(index).padStart(4, "0")}`;
  await client.identify(id);

  // Records the exposure, exactly where a visitor would see the variation.
  const flag = client.getExperimentFlag(FLAG_NAME);
  const variant = flag?.variant ?? (flag?.value === CONTROL_VALUE ? "control" : String(flag?.value));
  const enrolled = flag?.experiment?.inExperiment === true && flag.enabled;

  const roll = random(SEED + index)();
  const rate = variant === "control" ? CONVERSION_RATE : CONVERSION_RATE * (1 + LIFT);
  const converted = roll < rate;

  if (converted) {
    client.trackEvent(EVENT_NAME);
  }

  return { variant: String(variant), enrolled, converted };
}

async function main() {
  console.log(`Simulating ${USERS} users against ${API_URL} (events → ${EVENTS_URL})`);

  const results = [];
  const failures = [];
  let next = 0;

  async function worker() {
    const client = await newClient();
    for (;;) {
      const index = next++;
      if (index >= USERS) break;
      try {
        results.push(await visit(client, index));
      } catch (error) {
        failures.push({ index, error });
        if (failures.length === 1) {
          console.error(`First failure (user ${index}):`, error?.cause ?? error);
        }
      }
    }
    // Drains the buffered events before this worker exits.
    await client.close(15000);
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, USERS) }, worker));

  if (!results.length) {
    console.error(`No users were simulated. ${failures.length} failed.`);
    process.exit(1);
  }

  const groups = new Map();
  for (const row of results) {
    const group = groups.get(row.variant) ?? { users: 0, enrolled: 0, conversions: 0 };
    group.users += 1;
    group.enrolled += row.enrolled ? 1 : 0;
    group.conversions += row.converted ? 1 : 0;
    groups.set(row.variant, group);
  }

  console.log("");
  console.log("variant        users  enrolled  conversions  rate");
  for (const [variant, group] of [...groups].sort()) {
    const rate = ((group.conversions / group.users) * 100).toFixed(1);
    console.log(
      `${variant.padEnd(14)} ${String(group.users).padStart(5)} ` +
        `${String(group.enrolled).padStart(9)} ${String(group.conversions).padStart(12)} ` +
        `${rate.padStart(5)}%`,
    );
  }

  if (failures.length) {
    console.error(`\n${failures.length} user(s) failed; see the first failure above.`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("Simulation failed:", error?.cause ?? error);
  process.exit(1);
});
