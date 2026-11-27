import { createRequire } from "node:module";
import { defineConfig, loadEnv } from "vite";

const require = createRequire(import.meta.url);
const { simulate, sampleIdentities, COUNTRIES } = require("./server/simulator.cjs");
const { buildProposals } = require("./server/proposals.cjs");
const { applyProposal } = require("./server/apply.cjs");

const PREFLIGHT_PREFIX = "/api/preflight";

function summarizeExperiment(results, metricNames) {
  const payload = results?.results?.payload;
  if (!payload?.metrics?.length) return null;

  const primary = payload.metrics.find((metric) => metric.metric_id === 3) ?? payload.metrics[0];
  const arms = Object.entries(primary.variants ?? {}).map(([name, value]) => ({
    name,
    sample: value.n,
    conversions: value.sum,
    rate: value.n ? value.sum / value.n : null,
  }));
  const inference = primary.inference?.assurance ?? null;

  return {
    metric: metricNames.get(primary.metric_id) ?? `Metric ${primary.metric_id}`,
    asOf: results.results.as_of ?? null,
    arms,
    lift: inference?.lift ?? null,
    ciLow: inference?.ci_low ?? null,
    ciHigh: inference?.ci_high ?? null,
    chanceToWin: inference?.chance_to_win ?? null,
  };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) request.destroy();
    });
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(new Error(`Invalid JSON body: ${error.message}`));
      }
    });
    request.on("error", reject);
  });
}

function coerceValue(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : undefined;
}

/** A slider supplies a value; the proposal supplies the kind of change. */
function withValue(mutation, value) {
  if (value === undefined) return mutation;
  if (mutation.kind === "segment-rule" || mutation.kind === "feature-value") {
    return { ...mutation, value };
  }
  return mutation;
}

function cacheKey(proposalId, value) {
  return `${proposalId}:${value ?? "default"}`;
}

function send(response, status, payload) {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(payload));
}

function preflightPlugin(settings) {
  const { apiUrl, serverKey, adminKey } = settings;
  const documentCache = { value: null, fetchedAt: 0 };
  const proposalCache = new Map();

  async function fetchDocument(force = false) {
    if (!serverKey) throw new Error("FLAGSMITH_SERVER_KEY is not set");
    if (!force && documentCache.value && Date.now() - documentCache.fetchedAt < 15_000) {
      return documentCache.value;
    }
    const response = await fetch(`${apiUrl}/api/v1/environment-document/`, {
      headers: { "X-Environment-Key": serverKey },
    });
    if (!response.ok) {
      throw new Error(`Environment document returned HTTP ${response.status}`);
    }
    const document = await response.json();
    documentCache.value = document;
    documentCache.fetchedAt = Date.now();
    return document;
  }

  async function fetchExperiment() {
    if (!adminKey) return null;
    try {
      const headers = { authorization: `Token ${adminKey}` };
      const metricNames = new Map([
        [3, "Order completed"],
        [4, "Checkout started"],
      ]);

      const response = await fetch(
        `${apiUrl}/api/v1/environments/${settings.environmentKey}/experiments/3/results/`,
        { headers },
      );
      if (!response.ok) return { error: `HTTP ${response.status}` };
      return summarizeExperiment(await response.json(), metricNames);
    } catch (error) {
      return { error: error.message };
    }
  }

  function proposalById(document, id) {
    const proposals = buildProposals(document);
    const proposal = proposals.find((entry) => entry.id === id);
    if (!proposal) throw new Error(`Unknown proposal: ${id}`);
    return proposal;
  }

  async function handler(request, response) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = url.pathname.replace(PREFLIGHT_PREFIX, "") || "/";

    try {
      if (request.method === "GET" && route === "/state") {
        const document = await fetchDocument();
        proposalCache.clear();
        send(response, 200, {
          environment: { name: document.name, apiKey: document.api_key },
          project: { id: document.project?.id, name: document.project?.name },
          flags: document.feature_states.map((state) => ({
            id: state.id,
            name: state.feature.name,
            enabled: state.enabled,
            value: state.feature_state_value,
          })),
          segments: (document.project?.segments ?? []).map((segment) => ({
            id: segment.id,
            name: segment.name,
            rules: segment.rules,
            overrides: segment.feature_states.map((state) => ({
              flag: state.feature.name,
              value: state.feature_state_value,
              priority: state.feature_segment?.priority ?? null,
            })),
          })),
          experiment: await fetchExperiment(),
          proposals: buildProposals(document),
          // The population view renders exactly the sample the simulator uses:
          // [lifetime_value, orders_count, country index], in evaluation order.
          identities: sampleIdentities(5000).map(({ traits }) => [
            traits.lifetime_value,
            traits.orders_count,
            COUNTRIES.indexOf(traits.country),
          ]),
        });
        return;
      }

      if (request.method === "POST" && route === "/simulate") {
        const body = await readBody(request);
        const document = await fetchDocument(true);
        const base = proposalById(document, body.proposalId);
        const value = coerceValue(body.value);
        const proposal = { ...base, mutation: withValue(base.mutation, value) };
        const startedAt = Date.now();
        const result = simulate({
          document,
          mutation: proposal.mutation,
          count: Math.min(Math.max(Number(body.count) || 5000, 100), 20_000),
        });
        proposalCache.set(cacheKey(base.id, value), { proposal, result });
        send(response, 200, {
          proposalId: base.id,
          value: value ?? null,
          mutation: proposal.mutation,
          previousValue: base.previousValue ?? null,
          ...result,
          elapsedMs: Date.now() - startedAt,
        });
        return;
      }

      if (request.method === "POST" && route === "/apply") {
        const body = await readBody(request);
        const document = await fetchDocument(true);
        const base = proposalById(document, body.proposalId);
        const value = coerceValue(body.value);
        const simulated = proposalCache.get(cacheKey(base.id, value));
        if (!simulated) {
          send(response, 409, {
            error: "Simulate this exact value before applying it.",
          });
          return;
        }
        const proposal = { ...base, mutation: withValue(base.mutation, value) };
        const outcome = await applyProposal({
          config: { apiUrl, environmentKey: settings.environmentKey, adminKey },
          document,
          proposal,
        });
        documentCache.value = null;
        send(response, 200, { ...outcome, proposalId: proposal.id });
        return;
      }

      send(response, 404, { error: `Unknown route ${request.method} ${route}` });
    } catch (error) {
      send(response, 500, { error: error.message });
    }
  }

  return {
    name: "preflight-api",
    configureServer(server) {
      server.middlewares.use(PREFLIGHT_PREFIX, handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(PREFLIGHT_PREFIX, handler);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  return {
    plugins: [
      preflightPlugin({
        apiUrl: (env.FLAGSMITH_API_URL || "http://localhost:8000").replace(/\/$/, ""),
        environmentKey: env.VITE_FLAGSMITH_ENV_KEY,
        serverKey: env.FLAGSMITH_SERVER_KEY,
        adminKey: env.FLAGSMITH_ADMIN_KEY,
      }),
    ],
  };
});
