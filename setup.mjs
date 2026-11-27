#!/usr/bin/env node
/**
 * One-command setup for the Marigold Supply Co. storefront.
 *
 * Creates (or adopts) the organisation, project and environment, then provisions
 * the four flags, two segments with their overrides, the metrics and the
 * experiment. Safe to run more than once: anything that already exists is reused.
 *
 * Credentials: set FLAGSMITH_ADMIN_KEY to a Flagsmith API token, or run
 * `flagsmith login` first and this reads the token from the CLI.
 *
 * Usage:
 *   npm run setup                     # provision, leave the experiment ready
 *   npm run setup -- --start          # ...and start the experiment
 *   npm run setup -- --project other --environment Staging
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const ORG_DEFAULT = "Marigold";
const PROJECT_DEFAULT = "marigold-supply";
const ENVIRONMENT_DEFAULT = "Production";

const CTA_FLAG = "checkout_cta";
const CTA_CONTROL = "control";
const CTA_VARIANT_KEY = "assurance";
const CTA_VARIANT_VALUE = "Pay now — encrypted checkout";
const EXPERIMENT_NAME = "Checkout CTA copy";
const HYPOTHESIS =
  "Reassuring checkout copy (\"Pay now — encrypted checkout\") converts more completed orders than the neutral \"Complete order\".";

const PROMO_DEFAULT =
  "Free shipping on orders over $50, applied automatically at checkout.";

// Standard flags. `enabled` is the environment-level default; segment overrides
// change the value or turn the flag on for specific audiences.
const FLAGS = [
  {
    name: CTA_FLAG,
    type: "MULTIVARIATE",
    value: CTA_CONTROL,
    enabled: true,
    description: "Copy on the checkout button. Varied by the running experiment.",
  },
  {
    name: "free_shipping_threshold",
    type: "STANDARD",
    value: "50",
    enabled: true,
    description: "Order value in dollars at which shipping becomes free.",
  },
  {
    name: "express_checkout",
    type: "STANDARD",
    value: "false",
    enabled: false,
    description: "Offer a saved-card express checkout. On for returning customers.",
  },
  {
    name: "promo_banner",
    type: "STANDARD",
    value: PROMO_DEFAULT,
    enabled: true,
    description: "Announcement strip above the catalogue.",
  },
  {
    // Deliberately misconfigured fixture: its segment matches everyone, so the
    // default value is unreachable. Preflight is meant to catch exactly this.
    name: "beta_invite",
    type: "STANDARD",
    value: "Beta access opens in March.",
    enabled: true,
    description: "Invite copy for the beta cohort.",
  },
];

const SEGMENTS = [
  {
    name: "Returning customers",
    description: "Anyone with at least one previous order.",
    rules: [
      {
        type: "ALL",
        conditions: [
          { operator: "GREATER_THAN_INCLUSIVE", property: "orders_count", value: "1" },
        ],
      },
    ],
  },
  {
    name: "VIP",
    description: "High lifetime value customers.",
    rules: [
      {
        type: "ALL",
        conditions: [
          { operator: "GREATER_THAN_INCLUSIVE", property: "lifetime_value", value: "500" },
        ],
      },
    ],
  },
  {
    // The planted mistake: `IS_SET` matches every identity that has the trait,
    // which is all of them. A real team would write this by accident.
    name: "Beta cohort",
    description: "Intended: identities with a cohort trait. Actually: everyone.",
    rules: [
      {
        type: "ALL",
        conditions: [{ operator: "IS_SET", property: "country", value: null }],
      },
    ],
  },
];

// Priority matters: VIP is a subset of returning customers, so its override has
// to be evaluated first. Lower number wins.
const OVERRIDES = [
  {
    feature: "free_shipping_threshold",
    segment: "VIP",
    enabled: true,
    value: "25",
    priority: 0,
  },
  {
    feature: "express_checkout",
    segment: "Returning customers",
    enabled: true,
    value: "true",
    priority: 1,
  },
  {
    feature: "promo_banner",
    segment: "VIP",
    enabled: true,
    value: "VIP: free shipping from $25 — and it is already applied.",
    priority: 0,
  },
  {
    feature: "promo_banner",
    segment: "Returning customers",
    enabled: true,
    value: "Welcome back — your saved card is waiting at checkout.",
    priority: 1,
  },
  {
    feature: "beta_invite",
    segment: "Beta cohort",
    enabled: true,
    value: "You're in the beta — early access is open.",
    priority: 0,
  },
];

const METRICS = [
  {
    name: "Order completed",
    aggregation: "occurrence",
    direction: "up",
    definition: { version: 1, event: "order_completed" },
  },
  {
    name: "Checkout started",
    aggregation: "occurrence",
    direction: "up",
    definition: { version: 1, event: "checkout_started" },
  },
];

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const ORG_NAME = option("org", ORG_DEFAULT);
const PROJECT_NAME = option("project", PROJECT_DEFAULT);
const ENVIRONMENT_NAME = option("environment", ENVIRONMENT_DEFAULT);
const SHOULD_START = args.includes("--start");

const API_BASE = (process.env.FLAGSMITH_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
const API = `${API_BASE}/api/v1`;

function adminKey() {
  if (process.env.FLAGSMITH_ADMIN_KEY) return process.env.FLAGSMITH_ADMIN_KEY;
  try {
    const token = execFileSync("flagsmith", ["auth", "token"], { encoding: "utf8" }).trim();
    if (token) return token;
  } catch {
    // fall through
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

// 1. Organisation, project, environment --------------------------------------
let org = await one("organisations/", "name", ORG_NAME);
if (!org) {
  org = await api("organisations/", { method: "POST", body: { name: ORG_NAME } });
  console.log(`✓ created organisation ${ORG_NAME}`);
} else {
  console.log(`· organisation ${ORG_NAME} exists`);
}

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

// 2. Flags -------------------------------------------------------------------
const flags = {};
for (const spec of FLAGS) {
  let feature = await one(`projects/${project.id}/features/`, "name", spec.name);
  if (!feature) {
    feature = await api(`projects/${project.id}/features/`, {
      method: "POST",
      body: {
        name: spec.name,
        type: spec.type,
        initial_value: spec.value,
        default_enabled: spec.enabled,
        description: spec.description,
      },
    });
    console.log(`✓ created flag ${spec.name} (${spec.type.toLowerCase()}, default ${JSON.stringify(spec.value)})`);
  } else {
    console.log(`· flag ${spec.name} exists`);
  }
  flags[spec.name] = feature;
}

// The variation key is read-only on the feature endpoint, so it is set here.
const ctaFeature = flags[CTA_FLAG];
let variation = await one(`projects/${project.id}/features/${ctaFeature.id}/mv-options/`, "key", CTA_VARIANT_KEY);
if (!variation) {
  variation = await api(`projects/${project.id}/features/${ctaFeature.id}/mv-options/`, {
    method: "POST",
    body: {
      feature: ctaFeature.id,
      type: "unicode",
      string_value: CTA_VARIANT_VALUE,
      default_percentage_allocation: 0,
      key: CTA_VARIANT_KEY,
    },
  });
  console.log(`✓ added variation ${CTA_VARIANT_KEY} = "${CTA_VARIANT_VALUE}"`);
} else {
  console.log(`· variation ${CTA_VARIANT_KEY} exists`);
}

// 3. Segments ----------------------------------------------------------------
const segments = {};
for (const spec of SEGMENTS) {
  let segment = await one(`projects/${project.id}/segments/`, "name", spec.name);
  if (!segment) {
    segment = await api(`projects/${project.id}/segments/`, {
      method: "POST",
      body: { name: spec.name, description: spec.description, rules: spec.rules },
    });
    console.log(`✓ created segment ${spec.name}`);
  } else {
    console.log(`· segment ${spec.name} exists`);
  }
  segments[spec.name] = segment;
}

// 4. Segment overrides -------------------------------------------------------
for (const override of OVERRIDES) {
  const feature = flags[override.feature];
  const segment = segments[override.segment];
  if (!feature || !segment) throw new Error(`Override references a missing object: ${JSON.stringify(override)}`);

  const existingLinks = results(
    await api(
      `features/feature-segments/?environment=${environment.id}&feature=${feature.id}&page_size=100`,
    ),
  );
  if (existingLinks.some((item) => item.segment === segment.id)) {
    console.log(`· ${override.feature} × ${override.segment} override exists`);
  } else {
    await api(`environments/${environment.api_key}/features/${feature.id}/create-segment-override/`, {
      method: "POST",
      body: {
        enabled: override.enabled,
        feature_segment: { segment: segment.id, priority: override.priority },
        feature_state_value: { type: "unicode", string_value: String(override.value) },
      },
    });
    console.log(`✓ ${override.segment} → ${override.feature} = ${JSON.stringify(override.value)}`);
  }

}

// Override priority decides which segment wins when a visitor matches several.
// Priorities must be reconciled per feature, in one call, or a swap collides.
for (const featureName of [...new Set(OVERRIDES.map((override) => override.feature))]) {
  const feature = flags[featureName];
  const links = results(
    await api(
      `features/feature-segments/?environment=${environment.id}&feature=${feature.id}&page_size=100`,
    ),
  );

  const wanted = OVERRIDES.filter((override) => override.feature === featureName)
    .map((override) => ({
      link: links.find((item) => item.segment === segments[override.segment]?.id),
      priority: override.priority,
    }))
    .filter((entry) => entry.link);

  if (wanted.length < 2) continue;
  if (wanted.every((entry) => entry.link.priority === entry.priority)) continue;

  await api("features/feature-segments/update-priorities/", {
    method: "POST",
    body: wanted.map((entry) => ({ id: entry.link.id, priority: entry.priority })),
  });
  console.log(`  reordered segment overrides on ${featureName}`);
}

// 5. Metrics -----------------------------------------------------------------
const metrics = {};
for (const spec of METRICS) {
  let metric = await one(`environments/${environment.api_key}/experiment-metrics/`, "name", spec.name);
  if (!metric) {
    metric = await api(`environments/${environment.api_key}/experiment-metrics/`, {
      method: "POST",
      body: spec,
    });
    console.log(`✓ created metric ${spec.name} (event ${spec.definition.event})`);
  } else {
    console.log(`· metric ${spec.name} exists`);
  }
  metrics[spec.name] = metric;
}

// 6. Experiment --------------------------------------------------------------
let experiment = await one(`environments/${environment.api_key}/experiments/`, "name", EXPERIMENT_NAME);
if (!experiment) {
  experiment = await api(`environments/${environment.api_key}/experiments/`, {
    method: "POST",
    body: {
      feature: ctaFeature.id,
      name: EXPERIMENT_NAME,
      hypothesis: HYPOTHESIS,
      metrics: [
        { metric: metrics["Order completed"].id, expected_direction: "increase" },
        { metric: metrics["Checkout started"].id, expected_direction: "increase" },
      ],
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 100,
        feature_state_value: { type: "string", value: CTA_CONTROL },
        multivariate_feature_state_values: [
          { multivariate_feature_option: variation.id, percentage_allocation: 50 },
        ],
      },
    },
  });
  console.log(`✓ created experiment ${EXPERIMENT_NAME} (50/50)`);
} else {
  console.log(`· experiment ${EXPERIMENT_NAME} exists`);
}

// 7. Optionally start it -----------------------------------------------------
if (SHOULD_START && experiment.status !== "running") {
  experiment = await api(`environments/${environment.api_key}/experiments/${experiment.id}/start/`, {
    method: "POST",
  });
  console.log("✓ started the experiment");
} else if (experiment.status === "running") {
  console.log("· experiment already running");
}

// 8. Write .env without clobbering unrelated lines ---------------------------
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
  `${kept.join("\n")}${kept.length ? "\n" : ""}${Object.entries(managed)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")}\n`,
);
console.log("✓ wrote .env");

const dashboard = /localhost|127\.0\.0\.1/.test(API_BASE) ? "http://localhost:8080" : "https://app.flagsmith.com";
console.log("");
console.log(`Flags     ${FLAGS.map((flag) => flag.name).join(", ")}`);
console.log(`Segments  ${SEGMENTS.map((segment) => segment.name).join(", ")}`);
console.log(`Metric    Order completed on "order_completed"`);
console.log(`Status    ${experiment.status}`);
console.log(`Dashboard ${dashboard}/project/${project.id}/environment/${environment.api_key}/experiments/${experiment.id}`);
console.log("");
console.log(
  SHOULD_START || experiment.status === "running"
    ? "Next: npm run dev, then npm run simulate"
    : "Next: npm run setup -- --start, then npm run dev",
);
