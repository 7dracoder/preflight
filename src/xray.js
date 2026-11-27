import flagsmith from "@flagsmith/flagsmith";

/**
 * X-Ray's engine. Everything here goes through the real Flagsmith SDK: the same
 * evaluation your users get, with the SDK's own explanation of why.
 */

const ENV_KEY = import.meta.env.VITE_FLAGSMITH_ENV_KEY;
const API_URL = import.meta.env.VITE_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";

export const TRAITS = [
  { key: "orders_count", label: "Orders", min: 0, max: 20, step: 1, kind: "number" },
  { key: "lifetime_value", label: "Lifetime value", min: 0, max: 2000, step: 10, kind: "number" },
  {
    key: "country",
    label: "Country",
    kind: "select",
    options: ["US", "GB", "DE", "IN", "BR", "JP"],
  },
];

export const environment = { key: ENV_KEY, api: API_URL };

export async function boot() {
  if (!ENV_KEY) {
    throw new Error(
      "VITE_FLAGSMITH_ENV_KEY is missing — copy .env.example to .env and add your environment key.",
    );
  }
  await flagsmith.init({ environmentID: ENV_KEY, api: API_URL, enableEvents: false });
}

const SEGMENT_RE = /segment=([^;]+)/;

/** Turn the SDK's reason string into structured provenance. */
export function provenance(reason = "") {
  const segment = reason.match(SEGMENT_RE)?.[1]?.trim() ?? null;

  if (reason.startsWith("SPLIT")) {
    const weight = reason.match(/weight=([\d.]+)/)?.[1];
    return { kind: "split", segment: null, weight: weight ? Number(weight) : null, raw: reason };
  }
  if (reason.startsWith("TARGETING_MATCH")) {
    // Experiment rollouts arrive as a synthetic feature segment.
    const experiment = segment && /^experiment-\d+-rollout$/.test(segment);
    return {
      kind: experiment ? "experiment" : "segment",
      segment: experiment ? null : segment,
      experimentRollout: Boolean(experiment),
      raw: reason,
    };
  }
  return { kind: "default", segment: null, raw: reason || "STATIC" };
}

async function readAll(identity, traits) {
  await flagsmith.identify(identity, traits);
  const all = flagsmith.getAllFlags() ?? {};

  return Object.entries(all).map(([key, flag]) => ({
    key,
    enabled: Boolean(flag.enabled),
    value: flag.value,
    variant: flag.variant ?? null,
    experiment: flag.experiment ?? null,
    provenance: provenance(flag.reason ?? ""),
  }));
}

export function evaluate(identity, traits) {
  return readAll(identity, traits);
}

/* ------------------------------------------------------------ sweep */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNTRIES = ["US", "GB", "DE", "IN", "BR", "JP"];

export function sampleTraits(index, total, seed = 20261127) {
  const random = mulberry32(seed + index * 7919);
  return {
    orders_count: Math.floor(random() * 21),
    lifetime_value: Math.round((random() * 2000) / 10) * 10,
    country: COUNTRIES[Math.floor(random() * COUNTRIES.length)],
    // A little grid coverage so boundary identities appear too.
    ...(index < total * 0.2 ? { orders_count: index % 2 === 0 ? 0 : 20 } : {}),
  };
}

/**
 * Drive N synthetic identities through the SDK and look for configuration whose
 * effect never shows up. Sampling, not proof — the UI says so.
 */
export async function sweep({ count = 200, onProgress } = {}) {
  const samples = [];

  for (let index = 0; index < count; index += 1) {
    const traits = sampleTraits(index, count);
    const flags = await readAll(`xray_${String(index).padStart(3, "0")}`, traits);
    samples.push({ traits, flags });
    if (onProgress && index % 5 === 0) onProgress(index + 1, count);
  }

  return analyse(samples, count);
}

function tally(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function analyse(samples, count) {
  const perFlag = new Map();
  // A segment is counted once per identity, not once per flag it overrides:
  // otherwise a segment touching four flags reports 400%.
  const segmentHits = new Map();

  for (const sample of samples) {
    const matchedSegments = new Set();

    for (const flag of sample.flags) {
      if (!perFlag.has(flag.key)) {
        perFlag.set(flag.key, {
          key: flag.key,
          values: new Map(),
          variants: new Map(),
          segments: new Map(),
          reasons: new Map(),
          enabledCount: 0,
          experiment: flag.experiment,
        });
      }
      const entry = perFlag.get(flag.key);
      tally(entry.values, String(flag.value));
      if (flag.variant) tally(entry.variants, flag.variant);
      if (flag.provenance.segment) {
        tally(entry.segments, flag.provenance.segment);
        matchedSegments.add(flag.provenance.segment);
      }
      tally(entry.reasons, flag.provenance.kind);
      if (flag.enabled) entry.enabledCount += 1;
    }

    for (const segment of matchedSegments) tally(segmentHits, segment);
  }

  const findings = [];

  for (const entry of perFlag.values()) {
    if (entry.values.size === 1) {
      const [only] = [...entry.values.keys()];
      findings.push({
        severity: "warn",
        title: `${entry.key} never varies`,
        detail: `All ${count} sampled identities received ${JSON.stringify(only)}.`,
      });
    }

    if (entry.variants.size === 1 && entry.experiment) {
      findings.push({
        severity: "alert",
        title: `${entry.key} serves one arm only`,
        detail: `Every sampled identity landed in "${[...entry.variants.keys()][0]}". A multivariate experiment should split.`,
      });
    }

    const segmentTotal = [...entry.segments.values()].reduce((sum, n) => sum + n, 0);
    for (const [segment, hits] of entry.segments) {
      if (hits === count) {
        findings.push({
          severity: "warn",
          title: `${segment} matches everyone`,
          detail: `On ${entry.key}, "${segment}" overrode all ${count} identities — the environment default is unreachable.`,
        });
      } else if (hits > 0 && segmentTotal === hits && entry.segments.size === 1 && count >= 40 && hits / count > 0.95) {
        findings.push({
          severity: "info",
          title: `${segment} dominates ${entry.key}`,
          detail: `${hits}/${count} sampled identities matched it.`,
        });
      }
    }

    if (!entry.reasons.has("segment") && !entry.reasons.has("experiment")) {
      findings.push({
        severity: "info",
        title: `${entry.key} has no segment in play`,
        detail: "No sampled identity matched a segment override; the value comes from defaults or splits.",
      });
    }
  }

  for (const [segment, hits] of segmentHits) {
    if (count >= 40 && hits / count >= 0.97) {
      findings.push({
        severity: "alert",
        title: `${segment} swallows the environment`,
        detail: `${hits} of ${count} sampled identities matched it. Anything below it — including the default value — can never be seen.`,
      });
    }
  }

  // Experiment arms, straight from the sample.
  for (const entry of perFlag.values()) {
    if (!entry.experiment || entry.variants.size === 0) continue;
    const arms = [...entry.variants.entries()].sort((a, b) => b[1] - a[1]);
    if (arms.length < 2) continue;
    const [top] = arms;
    const share = top[1] / count;
    if (share > 0.62) {
      findings.push({
        severity: "alert",
        title: `${entry.key} is lopsided`,
        detail: `${top[0]} took ${(share * 100).toFixed(0)}% of ${count} identities. Expected roughly even.`
      });
    }
  }

  return {
    count,
    findings,
    segments: [...segmentHits.entries()].sort((a, b) => b[1] - a[1]),
    flags: [...perFlag.values()].map((entry) => ({
      key: entry.key,
      values: [...entry.values.entries()].sort((a, b) => b[1] - a[1]),
      variants: [...entry.variants.entries()].sort((a, b) => b[1] - a[1]),
      segments: [...entry.segments.entries()].sort((a, b) => b[1] - a[1]),
      experiment: entry.experiment,
    })),
  };
}

export function encodeReceipt({ identity, traits }) {
  const params = new URLSearchParams({ identity });
  for (const [key, value] of Object.entries(traits)) params.set(key, String(value));
  return params.toString();
}

export function decodeReceipt(search = location.search) {
  const params = new URLSearchParams(search);
  const identity = params.get("identity");
  if (!identity) return null;

  const traits = {};
  for (const trait of TRAITS) {
    const raw = params.get(trait.key);
    if (raw === null) continue;
    traits[trait.key] = trait.kind === "number" ? Number(raw) : raw;
  }
  return { identity, traits };
}
