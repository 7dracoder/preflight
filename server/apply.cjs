/**
 * Write a rehearsed change back to Flagsmith.
 *
 * This is the only module in the project that mutates anything, and it is only
 * reached after a simulation has been shown to a human (the UI asks twice, the
 * CLI requires --yes). The segment-rule path has to normalise `property_` back
 * to `property`: the environment document uses the former, the admin API the
 * latter, and sending the wrong one is silently ignored.
 */
const path = require("node:path");

function segmentRulesForApi(segment, mutation) {
  const rules = JSON.parse(JSON.stringify(segment.rules ?? []));
  let matched = false;

  const walk = (rule) => {
    for (const condition of rule.conditions ?? []) {
      const property = condition.property ?? condition.property_;
      if (property !== mutation.property) continue;
      condition.property = property;
      delete condition.property_;
      condition.value = String(mutation.value);
      matched = true;
    }
    for (const child of rule.rules ?? []) walk(child);
  };
  rules.forEach(walk);

  if (!matched) {
    throw new Error(`Segment ${segment.name} has no rule on ${mutation.property}`);
  }
  return rules;
}

async function applyProposal({ config, document, proposal }) {
  if (!config.adminKey) {
    throw new Error(
      "FLAGSMITH_ADMIN_KEY is not set. Add a master API key from Flagsmith (Organisation settings -> API keys) to apply changes.",
    );
  }

  const mutation = proposal.mutation;
  const headers = {
    authorization: `Token ${config.adminKey}`,
    "content-type": "application/json",
  };
  const environmentKey = config.environmentKey || document.api_key;

  const patch = async (url, body) => {
    const response = await fetch(url, { method: "PATCH", headers, body: JSON.stringify(body) });
    if (!response.ok) {
      throw new Error(`Flagsmith rejected the change: HTTP ${response.status} ${await response.text()}`);
    }
    return response.json().catch(() => ({}));
  };

  if (mutation.kind === "segment-rule") {
    const segment = (document.project?.segments ?? []).find((entry) => entry.name === mutation.segment);
    if (!segment) throw new Error(`No segment named ${mutation.segment}`);
    const rules = segmentRulesForApi(segment, mutation);
    await patch(`${config.apiUrl}/api/v1/projects/${document.project.id}/segments/${segment.id}/`, { rules });
    return { applied: true, kind: mutation.kind, target: `${mutation.segment}.${mutation.property}` };
  }

  if (mutation.kind === "segment-feature-enabled") {
    const segment = (document.project?.segments ?? []).find((entry) => entry.name === mutation.segment);
    const state = (segment?.feature_states ?? []).find((entry) => entry.feature.name === mutation.feature);
    if (!state) throw new Error(`Segment ${mutation.segment} has no override for ${mutation.feature}`);
    const stateId = state.django_id ?? state.featurestate_uuid ?? state.id;
    await patch(`${config.apiUrl}/api/v1/environments/${environmentKey}/featurestates/${stateId}/`, {
      enabled: Boolean(mutation.enabled),
    });
    return { applied: true, kind: mutation.kind, target: `${mutation.segment}.${mutation.feature}` };
  }

  if (mutation.kind === "feature-enabled" || mutation.kind === "feature-value") {
    const state = (document.feature_states ?? []).find((entry) => entry.feature.name === mutation.feature);
    if (!state) throw new Error(`No feature state for ${mutation.feature}`);
    const stateId = state.django_id ?? state.featurestate_uuid ?? state.id;
    const body =
      mutation.kind === "feature-enabled"
        ? { enabled: Boolean(mutation.enabled) }
        : { feature_state_value: mutation.value };
    await patch(`${config.apiUrl}/api/v1/environments/${environmentKey}/featurestates/${stateId}/`, body);
    return { applied: true, kind: mutation.kind, target: mutation.feature };
  }

  throw new Error(`Cannot apply mutation kind ${mutation.kind}`);
}

module.exports = { applyProposal, segmentRulesForApi };
