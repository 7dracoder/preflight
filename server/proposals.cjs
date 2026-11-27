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

/** The demo environment's three stories, kept because they are the ones we can explain. */
function curatedProposals(document) {
  const proposals = [];
  const segments = document.project?.segments ?? [];
  const features = document.feature_states ?? [];

  const vip = segments.find((segment) => segment.name === "VIP");
  const vipCondition = vip ? numericComparisons(vip).find((entry) => entry.trait === "lifetime_value") : null;
  if (vipCondition) {
    proposals.push({
      id: "tighten-vip",
      title: "Raise VIP entry to $1,000",
      summary: `Today anyone above $${vipCondition.value} gets VIP pricing. Raising it to $1,000 re-prices every customer in between.`,
      mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: 1000 },
      previousValue: vipCondition.value,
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
      title: "Lower free shipping to $30",
      summary: "Drops the default threshold for everyone who is not already covered by a segment override.",
      mutation: { kind: "feature-value", feature: "free_shipping_threshold", value: 30 },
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
        title: `Move ${segment.name} boundary to ${raised}`,
        summary: `${segment.name} currently matches ${condition.trait} ${condition.operator} ${condition.value}. Moving it to ${raised} changes who is inside.`,
        mutation: { kind: "segment-rule", segment: segment.name, property: condition.trait, value: raised },
        previousValue: condition.value,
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
      title: `Raise ${state.feature.name} to ${raised}`,
      summary: `Applies a 20% increase to the default value of ${state.feature.name}.`,
      mutation: { kind: "feature-value", feature: state.feature.name, value: raised },
      segment: null,
    });
  }

  return proposals;
}

function buildProposals(document, { limit = 9 } = {}) {
  const seen = new Set();
  const proposals = [];
  for (const proposal of [...curatedProposals(document), ...genericProposals(document)]) {
    if (seen.has(proposal.id)) continue;
    seen.add(proposal.id);
    proposals.push(proposal);
    if (proposals.length >= limit) break;
  }
  return proposals;
}

module.exports = { buildProposals, numericComparisons, conditionProperty, walkRules };
