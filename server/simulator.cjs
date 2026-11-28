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

/**
 * Evaluate one identity. `evaluateSegments` + `evaluateFeatures` is exactly what
 * `getEvaluationResult` does internally, but keeping the two calls lets us see
 * *which* segments matched and which segment supplied each override. That is
 * what makes a blast radius explainable.
 */
function evaluateIdentity(environmentModel, { identifier, traits }) {
  const identity = buildIdentityModel({
    identifier,
    identity_traits: Object.entries(traits).map(([trait_key, trait_value]) => ({
      trait_key,
      trait_value,
    })),
    environment_api_key: environmentModel.apiKey,
  });
  const context = getEvaluationContext(environmentModel, identity);
  // Flagsmith experiments write their rollout rule against `$.identity.key`,
  // but this engine's identity context only exposes `identifier`. Mirror it so
  // percentage-split experiment segments evaluate instead of silently missing.
  if (context.identity && context.identity.key === undefined) {
    context.identity.key = context.identity.identifier;
  }
  const { segments, segmentOverrides } = engine.evaluateSegments(context);
  const flags = engine.evaluateFeatures(context, segmentOverrides);

  return {
    flags: flagSnapshot(flags),
    segments: (segments ?? []).map((segment) => segment.name),
    overrides: Object.fromEntries(
      Object.entries(segmentOverrides ?? {}).map(([flag, override]) => [flag, override.segmentName]),
    ),
  };
}

function evaluateDetailed(document, identities) {
  const model = buildEnvironmentModel(document);
  return identities.map((identity) => evaluateIdentity(model, identity));
}

function evaluateMany(environmentModel, identities) {
  return identities.map((identity) => evaluateIdentity(environmentModel, identity).flags);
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

/**
 * Why one identity's configuration moved. Membership changes come first because
 * they are the most human explanation; then the override that supplied the
 * changed flag; the default is the fallback.
 */
function attributeReason(before, after, changedFlags) {
  const left = before.segments.filter((name) => !after.segments.includes(name));
  if (left.length) return { key: `left:${left[0]}`, label: `Left ${left[0]}` };

  const entered = after.segments.filter((name) => !before.segments.includes(name));
  if (entered.length) return { key: `entered:${entered[0]}`, label: `Entered ${entered[0]}` };

  for (const flag of changedFlags) {
    const segment = after.overrides[flag] ?? before.overrides[flag];
    if (segment) return { key: `override:${segment}`, label: `Override in ${segment}` };
  }

  return { key: "default", label: "Default value" };
}

function simulate({ document, mutation, count = 5000 }) {
  const proposedDocument = mutate(document, mutation);
  const identities = sampleIdentities(count);

  const baseline = evaluateDetailed(document, identities);
  const proposed = evaluateDetailed(proposedDocument, identities);

  const byFlag = new Map();
  const reasonCounts = new Map();
  let changedIdentities = 0;
  const changedIds = [];

  for (let index = 0; index < identities.length; index += 1) {
    const before = baseline[index].flags;
    const after = proposed[index].flags;
    const changedFlags = [];

    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      const a = before[key];
      const b = after[key];
      const changed =
        !a || !b || a.enabled !== b.enabled || JSON.stringify(a.value) !== JSON.stringify(b.value);

      if (!changed) continue;
      changedFlags.push(key);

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

    if (changedFlags.length) {
      changedIdentities += 1;
      changedIds.push(index);

      const reason = attributeReason(baseline[index], proposed[index], changedFlags);
      const existing = reasonCounts.get(reason.key);
      if (existing) existing.count += 1;
      else reasonCounts.set(reason.key, { ...reason, count: 1 });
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
    reasons: [...reasonCounts.values()].sort((a, b) => b.count - a.count),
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
  return evaluateMany(model, identities).map((flags) => flags);
}

module.exports = {
  simulate,
  sampleIdentities,
  segmentConditions,
  evaluateIdentities,
  evaluateDetailed,
  COUNTRIES,
};
