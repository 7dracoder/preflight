/**
 * Blast radius simulator.
 *
 * Uses the flag engine that ships inside @flagsmith/nodejs — the same code the
 * server-side SDK runs — so a simulated decision cannot drift from production.
 * We build a model from the live environment document, build a second model from
 * a mutated copy of that same document, and evaluate the same identities against
 * both.
 */
const path = require("node:path");

const ENGINE_ROOT = path.resolve(__dirname, "..", "node_modules", "@flagsmith", "nodejs", "build", "cjs");
const engine = require(path.join(ENGINE_ROOT, "flagsmith-engine", "index.js"));
const { buildEnvironmentModel } = require(
  path.join(ENGINE_ROOT, "flagsmith-engine", "environments", "util.js"),
);
const { buildIdentityModel } = require(
  path.join(ENGINE_ROOT, "flagsmith-engine", "identities", "util.js"),
);
const { getEvaluationContext } = require(
  path.join(ENGINE_ROOT, "flagsmith-engine", "evaluation", "evaluationContext", "mappers.js"),
);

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

function sampleIdentities(count, seed = 20261127) {
  const random = mulberry32(seed);
  const identities = [];

  for (let index = 0; index < count; index += 1) {
    identities.push({
      identifier: `preflight_${String(index).padStart(5, "0")}`,
      traits: {
        orders_count: Math.floor(random() * 21),
        lifetime_value: Math.round((random() * 2000) / 10) * 10,
        country: COUNTRIES[Math.floor(random() * COUNTRIES.length)],
      },
    });
  }

  // Boundary identities: both ends of every numeric trait, so a threshold move
  // is measured against people who sit exactly on it.
  const boundary = [
    { orders_count: 0, lifetime_value: 0, country: "US" },
    { orders_count: 1, lifetime_value: 500, country: "US" },
    { orders_count: 5, lifetime_value: 499, country: "GB" },
    { orders_count: 20, lifetime_value: 2000, country: "DE" },
  ];
  boundary.forEach((traits, index) => {
    identities.push({ identifier: `preflight_edge_${index}`, traits });
  });

  return identities;
}

function evaluateMany(environmentModel, identities) {
  return identities.map(({ identifier, traits }) => {
    const identity = buildIdentityModel({
      identifier,
      identity_traits: Object.entries(traits).map(([trait_key, trait_value]) => ({
        trait_key,
        trait_value,
      })),
      environment_api_key: environmentModel.apiKey,
    });
    const context = getEvaluationContext(environmentModel, identity);
    const result = engine.getEvaluationResult(context);
    return result.flags;
  });
}

/** Ordered list of every rule condition in a segment, flattened. */
function segmentConditions(segment) {
  const out = [];
  const walk = (rule) => {
    for (const condition of rule.conditions ?? []) out.push(condition);
    for (const child of rule.rules ?? []) walk(child);
  };
  for (const rule of segment.rules ?? []) walk(rule);
  return out;
}

function findSegment(document, name) {
  return (document.project?.segments ?? []).find((segment) => segment.name === name);
}

function findFeatureState(document, featureName) {
  return (document.feature_states ?? []).find((state) => state.feature.name === featureName);
}

/**
 * Mutations describe an intended change, not an API shape. Each returns a clone
 * of the document with that change applied, so the original stays untouched.
 */
function mutate(document, mutation) {
  const next = JSON.parse(JSON.stringify(document));

  if (mutation.kind === "segment-rule") {
    const segment = findSegment(next, mutation.segment);
    if (!segment) throw new Error(`Unknown segment: ${mutation.segment}`);
    for (const condition of segmentConditions(segment)) {
      if (condition.property === mutation.property || condition.property_ === mutation.property) {
        condition.value = String(mutation.value);
        return next;
      }
    }
    throw new Error(`Segment ${mutation.segment} has no rule on ${mutation.property}`);
  }

  if (mutation.kind === "feature-value") {
    const state = findFeatureState(next, mutation.feature);
    if (!state) throw new Error(`Unknown feature: ${mutation.feature}`);
    state.feature_state_value = mutation.value;
    return next;
  }

  if (mutation.kind === "segment-feature-enabled") {
    const segment = findSegment(next, mutation.segment);
    if (!segment) throw new Error(`Unknown segment: ${mutation.segment}`);
    const state = (segment.feature_states ?? []).find(
      (entry) => entry.feature.name === mutation.feature,
    );
    if (!state) {
      throw new Error(`Segment ${mutation.segment} has no override for ${mutation.feature}`);
    }
    state.enabled = Boolean(mutation.enabled);
    return next;
  }

  if (mutation.kind === "feature-enabled") {
    const state = findFeatureState(next, mutation.feature);
    if (!state) throw new Error(`Unknown feature: ${mutation.feature}`);
    state.enabled = Boolean(mutation.enabled);
    return next;
  }

  throw new Error(`Unknown mutation kind: ${mutation.kind}`);
}

function flagSnapshot(flags) {
  const snapshot = {};
  for (const [key, flag] of Object.entries(flags)) {
    snapshot[key] = {
      enabled: Boolean(flag.enabled),
      value: flag.value,
      variant: flag.variant ?? null,
    };
  }
  return snapshot;
}

function modal(counts) {
  let best = null;
  let bestCount = -1;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function simulate({ document, mutation, count = 5000 }) {
  const proposedDocument = mutate(document, mutation);
  const identities = sampleIdentities(count);

  const baselineFlags = evaluateMany(buildEnvironmentModel(document), identities);
  const proposedFlags = evaluateMany(buildEnvironmentModel(proposedDocument), identities);

  const byFlag = new Map();
  let changedIdentities = 0;
  const changedIds = [];

  for (let index = 0; index < identities.length; index += 1) {
    const before = flagSnapshot(baselineFlags[index]);
    const after = flagSnapshot(proposedFlags[index]);
    let thisIdentityChanged = false;

    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      const a = before[key];
      const b = after[key];
      const changed =
        !a || !b || a.enabled !== b.enabled || JSON.stringify(a.value) !== JSON.stringify(b.value);

      if (!changed) continue;

      thisIdentityChanged = true;
      if (!byFlag.has(key)) {
        byFlag.set(key, {
          flag: key,
          changed: 0,
          fromCounts: new Map(),
          toCounts: new Map(),
          enabledChanges: 0,
        });
      }
      const entry = byFlag.get(key);
      entry.changed += 1;
      if (a?.enabled !== b?.enabled) entry.enabledChanges += 1;
      const fromKey = JSON.stringify(a?.value ?? null);
      const toKey = JSON.stringify(b?.value ?? null);
      entry.fromCounts.set(fromKey, (entry.fromCounts.get(fromKey) ?? 0) + 1);
      entry.toCounts.set(toKey, (entry.toCounts.get(toKey) ?? 0) + 1);
    }

    if (thisIdentityChanged) {
      changedIdentities += 1;
      changedIds.push(index);
    }
  }

  const share = identities.length === 0 ? 0 : changedIdentities / identities.length;
  const verdict =
    changedIdentities === 0
      ? { level: "none", label: "No effect" }
      : share <= 0.02
        ? { level: "low", label: "Low blast radius" }
        : share <= 0.15
          ? { level: "moderate", label: "Moderate blast radius" }
          : { level: "high", label: "High blast radius" };

  return {
    total: identities.length,
    changed: changedIdentities,
    changedIds,
    share,
    verdict,
    flags: [...byFlag.values()]
      .sort((a, b) => b.changed - a.changed)
      .map((entry) => ({
        flag: entry.flag,
        changed: entry.changed,
        from: modal(entry.fromCounts),
        to: modal(entry.toCounts),
        enabledChanges: entry.enabledChanges,
      })),
  };
}

/**
 * Evaluate a caller-supplied list of identities against a document. Used by the
 * fidelity check, which compares this output with the public SDK's own output.
 */
function evaluateIdentities(document, identities) {
  const model = buildEnvironmentModel(document);
  return evaluateMany(model, identities).map(flagSnapshot);
}

module.exports = { simulate, sampleIdentities, segmentConditions, evaluateIdentities, COUNTRIES };
