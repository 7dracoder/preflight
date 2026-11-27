/**
 * Targeting audit.
 *
 * The simulator answers "what changes if I ship this?". The audit answers the
 * question that comes before it: "is my targeting doing anything at all?".
 *
 * It evaluates the current document once over the same sample and looks for
 * rules that cannot fire or cannot discriminate:
 *
 *   high  a segment matches no identity
 *   high  an override never wins for anyone
 *   info  a segment matches every identity
 *   info  an override repeats the default value
 *   info  a flag resolves to one value for the whole sample
 *
 * Everything is derived from the engine's own segment membership, so this cannot
 * disagree with what production would serve.
 */
const { sampleIdentities, evaluateDetailed } = require("./simulator.cjs");

const MANAGED_SEGMENT = /^experiment-\d+-rollout$/;

function audit({ document, count = 5000 }) {
  const identities = sampleIdentities(count);
  const evaluations = evaluateDetailed(document, identities);
  const total = identities.length;

  const segments = document.project?.segments ?? [];
  const defaults = new Map(
    (document.feature_states ?? []).map((state) => [state.feature.name, state]),
  );

  const membership = new Map();
  const overrideWins = new Map();
  const overrideCoverage = new Map();
  const overrideWinners = new Map();
  const signatures = new Map();

  for (const evaluation of evaluations) {
    for (const name of evaluation.segments) {
      membership.set(name, (membership.get(name) ?? 0) + 1);
    }

    for (const [flag, segmentName] of Object.entries(evaluation.overrides)) {
      overrideWins.set(`${segmentName}\u0000${flag}`, (overrideWins.get(`${segmentName}\u0000${flag}`) ?? 0) + 1);
      overrideCoverage.set(flag, (overrideCoverage.get(flag) ?? 0) + 1);
      if (!overrideWinners.has(flag)) overrideWinners.set(flag, new Set());
      overrideWinners.get(flag).add(segmentName);
    }

    for (const [flag, state] of Object.entries(evaluation.flags)) {
      if (!signatures.has(flag)) signatures.set(flag, new Set());
      signatures
        .get(flag)
        .add(`${state.enabled}|${JSON.stringify(state.value)}|${state.variant ?? ""}`);
    }
  }

  const findings = [];

  for (const segment of segments) {
    if (MANAGED_SEGMENT.test(segment.name)) continue;
    const members = membership.get(segment.name) ?? 0;

    if (members === 0) {
      findings.push({
        severity: "high",
        kind: "segment-empty",
        segment: segment.name,
        title: `Segment "${segment.name}" matches no identity`,
        detail: `Its conditions never fire across ${total.toLocaleString()} sampled identities.`,
      });
    } else if (members === total) {
      findings.push({
        severity: "info",
        kind: "segment-everyone",
        segment: segment.name,
        title: `Segment "${segment.name}" matches every identity`,
        detail: "It cannot target a subset: every sampled identity is inside it.",
      });
    }
  }

  for (const segment of segments) {
    if (MANAGED_SEGMENT.test(segment.name)) continue;
    const members = membership.get(segment.name) ?? 0;

    for (const override of segment.feature_states ?? []) {
      const flag = override.feature.name;
      const wins = overrideWins.get(`${segment.name}\u0000${flag}`) ?? 0;
      const fallback = defaults.get(flag);

      if (members > 0 && wins === 0) {
        findings.push({
          severity: "high",
          kind: "override-shadowed",
          segment: segment.name,
          flag,
          title: `Override for ${flag} in "${segment.name}" never wins`,
          detail: `All ${members.toLocaleString()} members are covered by a higher-priority segment for this flag.`,
        });
        continue;
      }

      if (!fallback) continue;
      const sameValue = String(override.feature_state_value) === String(fallback.feature_state_value);
      const sameEnabled = Boolean(override.enabled) === Boolean(fallback.enabled);
      if (sameValue && sameEnabled) {
        findings.push({
          severity: "info",
          kind: "override-redundant",
          segment: segment.name,
          flag,
          title: `Override for ${flag} in "${segment.name}" equals the default`,
          detail: `It changes nothing for the ${wins.toLocaleString()} identities it reaches.`,
        });
      }
    }
  }

  // A default nobody receives is worse than a dead segment: the operator edits
  // it, ships, and sees no change because every identity is overridden.
  for (const [flag, covered] of overrideCoverage) {
    const fallback = defaults.get(flag);
    if (!fallback || covered !== total) continue;

    const winners = [...(overrideWinners.get(flag) ?? [])];
    const overrides = winners.map((name) =>
      (segments.find((segment) => segment.name === name)?.feature_states ?? []).find(
        (state) => state.feature.name === flag,
      ),
    );
    const sameAsDefault = overrides.every(
      (override) =>
        override &&
        String(override.feature_state_value) === String(fallback.feature_state_value) &&
        Boolean(override.enabled) === Boolean(fallback.enabled),
    );
    if (sameAsDefault) continue;

    const managedOnly = winners.every((name) => MANAGED_SEGMENT.test(name));
    findings.push({
      severity: managedOnly ? "info" : "high",
      kind: "default-unreachable",
      flag,
      title: `Default value of ${flag} is never served`,
      detail: `An override covers all ${total.toLocaleString()} identities${
        winners.length ? ` (${winners.join(", ")})` : ""
      }; changing the default has no effect.`,
    });
  }

  for (const [flag, values] of signatures) {
    if (values.size !== 1) continue;
    findings.push({
      severity: "info",
      kind: "flag-uniform",
      flag,
      title: `${flag} is the same for every identity`,
      detail: "Every identity evaluates to the same value; there is no segment-level variation.",
    });
  }

  const rank = { high: 0, info: 1 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);

  return {
    total,
    segments: segments
      .filter((segment) => !MANAGED_SEGMENT.test(segment.name))
      .map((segment) => ({
        name: segment.name,
        members: membership.get(segment.name) ?? 0,
        overrides: (segment.feature_states ?? []).length,
      })),
    flags: (document.feature_states ?? []).length,
    findings,
    summary: {
      high: findings.filter((finding) => finding.severity === "high").length,
      info: findings.filter((finding) => finding.severity === "info").length,
    },
  };
}

module.exports = { audit };
