#!/usr/bin/env node
/**
 * One-command setup for the experiment.
 *
 * Creates (or adopts) the organisation, project, environment, multivariate flag,
 * its keyed variation, the metric and the experiment, then writes .env.
 * Safe to run more than once: anything that already exists is reused.
 *
 * Credentials: set FLAGSMITH_ADMIN_KEY to a Flagsmith user API token, or run
 * `flagsmith login` first and this reads the token from the CLI.
 *
 * Usage:
 *   npm run setup                       # create everything, leave the experiment ready
 *   npm run setup -- --start            # ...and start the experiment
 *   npm run setup -- --org "My Org" --project trial-cta --environment Production
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FLAG = "trial_cta_copy";
const CONTROL_VALUE = "control";
const VARIANT_KEY = "try_it_free";
const VARIANT_VALUE = "Try it free";
const METRIC_NAME = "Purchase completed";
const METRIC_EVENT = "purchase_completed";
const EXPERIMENT_NAME = "Free-trial CTA copy";
const HYPOTHESIS =
  '"Try it free" converts more visitors to a completed purchase than "Start free trial".';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const ORG_NAME = option("org", "Flagsmith Starter");
const PROJECT_NAME = option("project", "trial-cta");
const ENVIRONMENT_NAME = option("environment", "Production");
const SHOULD_START = args.includes("--start");

const API_BASE = (process.env.FLAGSMITH_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
const API = `${API_BASE}/api/v1`;

function adminKey() {
  if (process.env.FLAGSMITH_ADMIN_KEY) return process.env.FLAGSMITH_ADMIN_KEY;
  try {
    const token = execFileSync("flagsmith", ["auth", "token"], { encoding: "utf8" }).trim();
    if (token) return token;
  } catch {
    // fall through to the error below
  }
  throw new Error(
    "No admin credentials. Set FLAGSMITH_ADMIN_KEY to a Flagsmith API token, or run `flagsmith login` first.",
  );
}

const ADMIN_KEY = adminKey();

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(`${API}/${path.replace(/^\/+/, "")}`, {
    method,
    headers: {
      authorization: `Token ${ADMIN_KEY}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const detail = typeof data === "string" ? data : JSON.stringify(data);
    throw new Error(`${method} ${path} → ${response.status}: ${detail}`);
  }
  return data;
}

const results = (data) => (Array.isArray(data) ? data : (data?.results ?? []));
const one = async (path, key, value) => results(await api(path)).find((item) => item[key] === value);

console.log(`Setting up against ${API_BASE}`);

// 1. Organisation
let org = await one("organisations/", "name", ORG_NAME);
if (!org) {
  org = await api("organisations/", { method: "POST", body: { name: ORG_NAME } });
  console.log(`✓ created organisation ${ORG_NAME}`);
} else {
  console.log(`· organisation ${ORG_NAME} exists`);
}

// 2. Project
let project = results(await api("projects/")).find(
  (item) => item.name === PROJECT_NAME && item.organisation === org.id,
);
if (!project) {
  project = await api("projects/", {
    method: "POST",
    body: { name: PROJECT_NAME, organisation: org.id },
  });
  console.log(`✓ created project ${PROJECT_NAME}`);
} else {
  console.log(`· project ${PROJECT_NAME} exists`);
}

// 3. Environment (mints the client-side SDK key the app uses)
let environment = await one(`projects/${project.id}/environments/`, "name", ENVIRONMENT_NAME);
if (!environment) {
  environment = await api("environments/", {
    method: "POST",
    body: { name: ENVIRONMENT_NAME, project: project.id },
  });
  console.log(`✓ created environment ${ENVIRONMENT_NAME}`);
} else {
  console.log(`· environment ${ENVIRONMENT_NAME} exists`);
}

// 4. Multivariate flag
let feature = await one(`projects/${project.id}/features/`, "name", FLAG);
if (!feature) {
  feature = await api(`projects/${project.id}/features/`, {
    method: "POST",
    body: {
      name: FLAG,
      type: "MULTIVARIATE",
      initial_value: CONTROL_VALUE,
      default_enabled: true,
      description: "Copy test on the free-trial call to action",
    },
  });
  console.log(`✓ created flag ${FLAG}`);
} else {
  console.log(`· flag ${FLAG} exists`);
  if (String(feature.type).toLowerCase() !== "multivariate") {
    await api(`projects/${project.id}/features/${feature.id}/`, {
      method: "PATCH",
      body: { type: "MULTIVARIATE" },
    });
    console.log("  made it multivariate");
  }
}

// The variation key is read-only on the feature endpoint, so it is set here.
let variant = await one(`projects/${project.id}/features/${feature.id}/mv-options/`, "key", VARIANT_KEY);
if (!variant) {
  variant = await api(`projects/${project.id}/features/${feature.id}/mv-options/`, {
    method: "POST",
    body: {
      feature: feature.id,
      type: "unicode",
      string_value: VARIANT_VALUE,
      default_percentage_allocation: 0,
      key: VARIANT_KEY,
    },
  });
  console.log(`✓ added variation ${VARIANT_KEY} = "${VARIANT_VALUE}"`);
} else {
  console.log(`· variation ${VARIANT_KEY} exists`);
}

// 5. Metric
let metric = await one(`environments/${environment.api_key}/experiment-metrics/`, "name", METRIC_NAME);
if (!metric) {
  metric = await api(`environments/${environment.api_key}/experiment-metrics/`, {
    method: "POST",
    body: {
      name: METRIC_NAME,
      aggregation: "occurrence",
      direction: "up",
      definition: { version: 1, event: METRIC_EVENT },
    },
  });
  console.log(`✓ created metric ${METRIC_NAME} (event ${METRIC_EVENT})`);
} else {
  console.log(`· metric ${METRIC_NAME} exists`);
}

// 6. Experiment
let experiment = await one(`environments/${environment.api_key}/experiments/`, "name", EXPERIMENT_NAME);
if (!experiment) {
  experiment = await api(`environments/${environment.api_key}/experiments/`, {
    method: "POST",
    body: {
      feature: feature.id,
      name: EXPERIMENT_NAME,
      hypothesis: HYPOTHESIS,
      metrics: [{ metric: metric.id, expected_direction: "increase" }],
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 100,
        feature_state_value: { type: "string", value: CONTROL_VALUE },
        multivariate_feature_state_values: [
          { multivariate_feature_option: variant.id, percentage_allocation: 50 },
        ],
      },
    },
  });
  console.log(`✓ created experiment ${EXPERIMENT_NAME}`);
} else {
  console.log(`· experiment ${EXPERIMENT_NAME} exists`);
}

// 7. Optionally start it
if (SHOULD_START && experiment.status !== "running") {
  experiment = await api(`environments/${environment.api_key}/experiments/${experiment.id}/start/`, {
    method: "POST",
  });
  console.log("✓ started the experiment");
} else if (experiment.status === "running") {
  console.log("· experiment already running");
}

// 8. Write .env without clobbering unrelated lines
const envLine = (key, value) => `${key}=${value}`;
const managed = {
  VITE_FLAGSMITH_ENV_KEY: environment.api_key,
  VITE_FLAGSMITH_API_URL: `${API_BASE}/api/v1/`,
  VITE_FLAGSMITH_EVENTS_URL: `${API_BASE}/api/`,
};
const existing = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/) : [];
const kept = existing.filter(
  (line) => line.trim() && !Object.keys(managed).some((key) => line.startsWith(`${key}=`)),
);
writeFileSync(
  ".env",
  `${kept.join("\n")}${kept.length ? "\n" : ""}${Object.entries(managed).map(([k, v]) => envLine(k, v)).join("\n")}\n`,
);
console.log("✓ wrote .env");

const dashboard = /localhost|127\.0\.0\.1/.test(API_BASE) ? "http://localhost:8080" : "https://app.flagsmith.com";
console.log("");
console.log(`Flag      ${FLAG} (control = "${CONTROL_VALUE}", ${VARIANT_KEY} = "${VARIANT_VALUE}")`);
console.log(`Metric    ${METRIC_NAME} on "${METRIC_EVENT}"`);
console.log(`Status    ${experiment.status}`);
console.log(`Dashboard ${dashboard}/project/${project.id}/environment/${environment.api_key}/experiments/${experiment.id}`);
console.log("");
console.log(
  SHOULD_START || experiment.status === "running"
    ? "Next: npm run dev, then npm run simulate"
    : "Next: npm run setup -- --start, then npm run dev",
);
