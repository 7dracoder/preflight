#!/usr/bin/env node
/**
 * Drives the storefront funnel with synthetic visitors, through the real
 * Flagsmith SDK: identify with traits, read the flags the app reads, track the
 * events the app tracks, flush. The experiment's numbers come from this traffic.
 *
 *   npm run simulate                     # 900 visitors
 *   npm run simulate -- --users 200
 *   npm run simulate -- --seed 7
 */
import { createFlagsmithInstance } from "@flagsmith/flagsmith/isomorphic";
import { PRODUCTS } from "./src/catalog.js";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : Number(args[index + 1]);
};

const USERS = option("users", 900);
const SEED = option("seed", 20261127);
// Re-running with a new seed but the same identities would just re-identify the
// same visitors, and exposures are counted once per identity. Offset the ids so
// a second cohort adds new people instead of rewriting the first.
const OFFSET = option("offset", 0);

const ENV_KEY = process.env.VITE_FLAGSMITH_ENV_KEY;
const API_URL = process.env.VITE_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";
const EVENTS_URL = process.env.VITE_FLAGSMITH_EVENTS_URL ?? "http://localhost:8000/api/";

if (!ENV_KEY) {
  console.error("VITE_FLAGSMITH_ENV_KEY is missing from the environment. Run `npm run setup` first.");
  process.exit(1);
}

// Deterministic RNG so a run can be reproduced exactly.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = mulberry32(SEED);

const PERSONAS = [
  {
    key: "new",
    weight: 0.7,
    traits: { orders_count: 0, country: "US", lifetime_value: 0 },
  },
  {
    key: "returning",
    weight: 0.22,
    traits: { orders_count: 3, country: "US", lifetime_value: 186 },
  },
  {
    key: "vip",
    weight: 0.08,
    traits: { orders_count: 12, country: "US", lifetime_value: 940 },
  },
];

function pickPersona() {
  const roll = random();
  let cumulative = 0;
  for (const persona of PERSONAS) {
    cumulative += persona.weight;
    if (roll <= cumulative) return persona;
  }
  return PERSONAS[0];
}

// Behavioural model for the checkout button copy. Deliberately modest: the point
// is a clean, defensible comparison, not an absurd lift.
const CONVERSION = {
  control: 0.19,
  assurance: 0.31,
};

const flagValue = (instance, key) => instance.getValue(key);
const isOn = (instance, key) => Boolean(instance.hasFeature(key));

async function main() {
  const flagsmith = createFlagsmithInstance();

  await flagsmith.init({
    environmentID: ENV_KEY,
    enableEvents: true,
    api: API_URL,
    eventProcessorConfig: { eventsApiUrl: EVENTS_URL },
  });

  const tally = {
    control: { exposed: 0, checkout: 0, orders: 0 },
    assurance: { exposed: 0, checkout: 0, orders: 0 },
  };

  const started = Date.now();

  for (let index = 0; index < USERS; index += 1) {
    const persona = pickPersona();
    const identity = `sim_${String(index + OFFSET).padStart(4, "0")}`;

    await flagsmith.identify(identity, persona.traits);

    // Reading the experiment flag is what records the exposure, exactly as the
    // checkout page does. The SDK puts the arm in `variant`; `value` is the copy.
    const flag = flagsmith.getExperimentFlag("checkout_cta");
    const variation =
      flag?.enabled && (flag.variant === "assurance" || flag.value === "Pay now — encrypted checkout")
        ? "assurance"
        : "control";
    tally[variation].exposed += 1;

    const addsToCart = random() < 0.78;
    if (!addsToCart) {
      await flagsmith.flushEvents();
      continue;
    }

    const itemCount = 1 + (random() < 0.34 ? 1 : 0) + (random() < 0.1 ? 1 : 0);
    const basket = [...PRODUCTS]
      .sort(() => random() - 0.5)
      .slice(0, itemCount)
      .reduce((sum, product) => sum + product.price, 0);

    const threshold = Number(flagValue(flagsmith, "free_shipping_threshold") ?? 50) * 100;
    const express = isOn(flagsmith, "express_checkout");
    const freeShipping = basket >= threshold;

    const reachesCheckout = random() < 0.66;
    if (!reachesCheckout) {
      await flagsmith.flushEvents();
      continue;
    }

    flagsmith.trackEvent("checkout_started");
    tally[variation].checkout += 1;

    let probability = CONVERSION[variation];
    if (express) probability += 0.05;
    probability += freeShipping ? 0.04 : -0.03;

    if (random() < probability) {
      flagsmith.trackEvent("order_completed");
      tally[variation].orders += 1;
    }

    await flagsmith.flushEvents();

    if ((index + 1) % 100 === 0) {
      const seconds = ((Date.now() - started) / 1000).toFixed(0);
      console.log(`  ${index + 1}/${USERS} visitors · ${seconds}s`);
    }
  }

  await flagsmith.flushEvents();

  const rate = (part, whole) => (whole === 0 ? 0 : (part / whole) * 100);
  console.log("");
  console.log("variation    exposed   checkout   orders   conversion");
  for (const key of ["control", "assurance"]) {
    const row = tally[key];
    console.log(
      `${key.padEnd(11)} ${String(row.exposed).padStart(7)} ${String(row.checkout).padStart(10)} ${String(row.orders).padStart(8)} ${rate(row.orders, row.exposed).toFixed(1).padStart(11)}%`,
    );
  }
  console.log("");
  console.log("Next: refresh the experiment in Flagsmith to compute the result.");
  console.log("  POST /api/v1/environments/<key>/experiments/<id>/results/refresh/");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
