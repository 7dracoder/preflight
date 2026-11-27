/**
 * Proposal generation.
 *
 * Two layers:
 *   1. Curated proposals for the demo environment (marigold-supply), named so the
 *      UI can tell a story.
 *   2. Generic proposals derived from any environment document, so the tool is
 *      useful on a configuration it has never seen.
 *
 * A proposal is only an intention: { id, title, summary, mutation }. Nothing is
 * written until `apply` is called.
 */

function conditionProperty(condition) {
  return condition.property ?? condition.property_;
}

function walkRules(rules, visit) {
  for (const rule of rules ?? []) {
    visit(rule);
    walkRules(rule.rules, visit);
  }
}

function numericComparisons(segment) {
  const found = [];
  walkRules(segment.rules, (rule) => {
    for (const condition of rule.conditions ?? []) {
      const value = Number(condition.value);
      if (!Number.isFinite(value)) continue;
      if (!["GREATER_THAN", "GREATER_THAN_INCLUSIVE", "LESS_THAN", "LESS_THAN_INCLUSIVE"].includes(condition.operator)) {
        continue;
      }
      found.push({ trait: conditionProperty(condition), operator: condition.operator, value });
    }
  });
  return found;
}

/** Range an operator would plausibly drag through, with a readable step. */
function sliderFor(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const step = numeric >= 1000 ? 50 : numeric >= 200 ? 25 : numeric >= 50 ? 10 : numeric >= 20 ? 5 : 1;
  const max = Math.max(Math.ceil((numeric * 3) / step) * step, step * 10);
  return { min: 0, max, step };
}

/** The demo environment's three stories, kept because they are the ones we can explain. */
function curatedProposals(document) {
  const proposals = [];
  const segments = document.project?.segments ?? [];
  const features = document.feature_states ?? [];

  const vip = segments.find((segment) => segment.name === "VIP");
  const vipCondition = vip ? numericComparisons(vip).find((entry) => entry.trait === "lifetime_value") : null;
  if (vipCondition) {
    // Adapt to the environment: after an apply, the old target is the current
    // value, and proposing it again would be a no-op.
    const target = vipCondition.value < 1000 ? 1000 : Math.round(vipCondition.value * 1.5);
    proposals.push({
      id: "tighten-vip",
      title: "Raise the VIP threshold",
      summary: `Today anyone above $${vipCondition.value} gets VIP pricing. Move the bar and every customer in between is re-priced.`,
      mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: target },
      previousValue: vipCondition.value,
      slider: sliderFor(target),
      segment: "VIP",
    });
  }

  const beta = features.find((state) => state.feature.name === "beta_invite");
  const betaSegment = segments.find((segment) => segment.name === "Beta cohort");
  if (beta && betaSegment) {
    proposals.push({
      id: "retire-beta",
      title: "Retire the beta invitation",
      summary:
        "The Beta cohort rule is IS_SET(country), so it matches every identified customer. The default invitation has never been served to anyone.",
      mutation: { kind: "segment-feature-enabled", segment: "Beta cohort", feature: "beta_invite", enabled: false },
      segment: "Beta cohort",
    });
  }

  const threshold = features.find((state) => state.feature.name === "free_shipping_threshold");
  if (threshold) {
    proposals.push({
      id: "lower-threshold",
      title: "Lower the free shipping threshold",
      summary: "Drops the default threshold for everyone who is not already covered by a segment override.",
      mutation: { kind: "feature-value", feature: "free_shipping_threshold", value: 30 },
      slider: sliderFor(30),
      segment: null,
    });
  }

  return proposals;
}

/** Changes that exist in any environment, derived from what is actually configured. */
function genericProposals(document) {
  const proposals = [];
  const segments = document.project?.segments ?? [];
  const features = document.feature_states ?? [];

  for (const segment of segments) {
    // Flagsmith creates an `experiment-N-rollout` segment per running experiment.
    // Those are managed by the experiment, not by an operator, so they are not
    // useful proposals.
    if (segment.name.startsWith("experiment-")) continue;

    for (const condition of numericComparisons(segment)) {
      // Doubling a lower bound, or halving an upper bound, is the change an
      // operator makes when they want to "tighten" a segment.
      const raised =
        condition.operator === "LESS_THAN" || condition.operator === "LESS_THAN_INCLUSIVE"
          ? Math.round(condition.value / 2)
          : condition.value * 2;
      if (raised === condition.value) continue;
      proposals.push({
        id: `segment:${segment.name}:${condition.trait}`,
        title: `Move the ${segment.name} boundary`,
        summary: `${segment.name} currently matches ${condition.trait} ${condition.operator} ${condition.value}. Moving it to ${raised} changes who is inside.`,
        mutation: { kind: "segment-rule", segment: segment.name, property: condition.trait, value: raised },
        previousValue: condition.value,
        slider: sliderFor(raised),
        segment: segment.name,
      });
    }

    for (const override of segment.feature_states ?? []) {
      if (!override.enabled) continue;
      proposals.push({
        id: `override:${segment.name}:${override.feature.name}`,
        title: `Disable ${override.feature.name} for ${segment.name}`,
        summary: `Removes the ${segment.name} override, so those identities fall through to the flag default.`,
        mutation: {
          kind: "segment-feature-enabled",
          segment: segment.name,
          feature: override.feature.name,
          enabled: false,
        },
        segment: segment.name,
      });
    }
  }

  for (const state of features) {
    const value = Number(state.feature_state_value);
    if (!Number.isFinite(value) || value === 0) continue;
    const raised = Math.round(value * 1.2);
    if (raised === value) continue;
    proposals.push({
      id: `feature:${state.feature.name}`,
      title: `Raise the default for ${state.feature.name}`,
      summary: `Applies a 20% increase to the default value of ${state.feature.name}.`,
      mutation: { kind: "feature-value", feature: state.feature.name, value: raised },
      slider: sliderFor(raised),
      segment: null,
    });
  }

  return proposals;
}

/** Two proposals are the same change if they mutate the same target. */
function mutationKey(mutation) {
  if (mutation.kind === "segment-rule") return `segment-rule:${mutation.segment}:${mutation.property}`;
  if (mutation.kind === "feature-value") return `feature-value:${mutation.feature}`;
  if (mutation.kind === "segment-feature-enabled") {
    return `segment-feature-enabled:${mutation.segment}:${mutation.feature}`;
  }
  return `${mutation.kind}:${mutation.feature}`;
}

function buildProposals(document, { limit = 9 } = {}) {
  const seenIds = new Set();
  const seenMutations = new Set();
  const proposals = [];

  for (const proposal of [...curatedProposals(document), ...genericProposals(document)]) {
    const key = mutationKey(proposal.mutation);
    if (seenIds.has(proposal.id) || seenMutations.has(key)) continue;
    seenIds.add(proposal.id);
    seenMutations.add(key);
    proposals.push(proposal);
    if (proposals.length >= limit) break;
  }
  return proposals;
}

module.exports = { buildProposals, numericComparisons, conditionProperty, walkRules };
