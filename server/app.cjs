/**
 * The Preflight API.
 *
 * One handler, two transports: the Vite dev middleware and the standalone Node
 * server both call `handle`. Routes are thin — they validate input and delegate
 * to the domain modules (proposals, simulator, apply). Nothing in this file
 * knows about Vite.
 */
const fs = require("node:fs");

const { simulate, sampleIdentities, COUNTRIES } = require("./simulator.cjs");
const { buildProposals } = require("./proposals.cjs");
const { applyProposal } = require("./apply.cjs");
const { audit } = require("./audit.cjs");
const { fetchDocument: fetchEnvironmentDocument, readDocumentFile } = require("./config.cjs");

const API_PREFIX = "/api/preflight";
const DEFAULT_COUNT = 5000;
const MAX_BODY_BYTES = 1_000_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, payload) {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        reject(new HttpError(413, "Request body is too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(new HttpError(400, `Invalid JSON body: ${error.message}`));
      }
    });
    request.on("error", reject);
  });
}

function requireMethod(request, method) {
  if (request.method !== method) {
    throw new HttpError(405, `${request.method} is not allowed here. Use ${method}.`);
  }
}

/** The slider may send a number or a numeric string; anything else is a 400. */
function coerceValue(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) throw new HttpError(400, "value must be a number");
  return numeric;
}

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

function createApi(config, { documentTtlMs = 15_000 } = {}) {
  const documentCache = { value: null, fetchedAt: 0 };
  const proposalCache = new Map();

  async function getDocument(force = false) {
    if (!force && documentCache.value && Date.now() - documentCache.fetchedAt < documentTtlMs) {
      return documentCache.value;
    }
    const document = config.documentPath
      ? readDocumentFile(config.documentPath)
      : await fetchEnvironmentDocument(config);
    documentCache.value = document;
    documentCache.fetchedAt = Date.now();
    return document;
  }

  async function getExperiment() {
    if (config.experimentPath) {
      try {
        return JSON.parse(fs.readFileSync(config.experimentPath, "utf8"));
      } catch (error) {
        return { error: error.message };
      }
    }
    if (!config.adminKey) return null;
    try {
      const metricNames = new Map([
        [3, "Order completed"],
        [4, "Checkout started"],
      ]);
      const headers = { authorization: `Token ${config.adminKey}` };
      const base = `${config.apiUrl}/api/v1/environments/${config.environmentKey}/experiments/3`;
      const [detailResponse, resultsResponse] = await Promise.all([
        fetch(`${base}/`, { headers }),
        fetch(`${base}/results/`, { headers }),
      ]);
      if (!detailResponse.ok) return { error: `HTTP ${detailResponse.status}` };
      if (!resultsResponse.ok) return { error: `HTTP ${resultsResponse.status}` };
      const detail = await detailResponse.json();
      return {
        ...summarizeExperiment(await resultsResponse.json(), metricNames),
        status: detail.status ?? null,
        endedAt: detail.ended_at ?? null,
        rolloutDecision: detail.rollout_decision ?? null,
        rolloutVariant: detail.rollout_variant ?? null,
      };
    } catch (error) {
      return { error: error.message };
    }
  }

  function proposalById(document, id) {
    if (!id) throw new HttpError(400, "proposalId is required");
    const proposal = buildProposals(document).find((entry) => entry.id === id);
    if (!proposal) throw new HttpError(400, `Unknown proposal: ${id}`);
    return proposal;
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = url.pathname.replace(API_PREFIX, "") || "/";

    try {
      if (route === "/health") {
        requireMethod(request, "GET");
        const document = await getDocument();
        send(response, 200, {
          ok: true,
          environment: document.name,
          project: document.project?.name ?? null,
          flags: document.feature_states?.length ?? 0,
          segments: document.project?.segments?.length ?? 0,
          engine: "@flagsmith/nodejs",
        });
        return;
      }

      if (route === "/audit") {
        requireMethod(request, "GET");
        const document = await getDocument();
        send(response, 200, audit({ document }));
        return;
      }

      if (route === "/state") {
        requireMethod(request, "GET");
        const document = await getDocument();
        proposalCache.clear();
        send(response, 200, {
          demo: Boolean(config.documentPath),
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
          experiment: await getExperiment(),
          proposals: buildProposals(document),
          // Exactly the sample the simulator uses: [lifetime, orders, country].
          identities: sampleIdentities(DEFAULT_COUNT).map(({ traits }) => [
            traits.lifetime_value,
            traits.orders_count,
            COUNTRIES.indexOf(traits.country),
          ]),
        });
        return;
      }

      if (route === "/simulate") {
        requireMethod(request, "POST");
        const body = await readBody(request);
        const document = await getDocument(true);
        const base = proposalById(document, body.proposalId);
        const value = coerceValue(body.value);
        const proposal = { ...base, mutation: withValue(base.mutation, value) };
        const startedAt = Date.now();
        const result = simulate({
          document,
          mutation: proposal.mutation,
          count: Math.min(Math.max(Number(body.count) || DEFAULT_COUNT, 100), 20_000),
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

      if (route === "/apply") {
        requireMethod(request, "POST");
        if (config.documentPath) {
          throw new HttpError(
            400,
            "This is the bundled demo document. Start Preflight against your own Flagsmith instance to apply changes.",
          );
        }
        const body = await readBody(request);
        const document = await getDocument(true);
        const base = proposalById(document, body.proposalId);
        const value = coerceValue(body.value);
        if (!proposalCache.has(cacheKey(base.id, value))) {
          throw new HttpError(409, "Simulate this exact value before applying it.");
        }
        const proposal = { ...base, mutation: withValue(base.mutation, value) };
        const outcome = await applyProposal({
          config,
          document,
          proposal,
        });
        documentCache.value = null;
        send(response, 200, { ...outcome, proposalId: proposal.id });
        return;
      }

      send(response, 404, { error: `Unknown route ${request.method} ${route}` });
    } catch (error) {
      send(response, error.status ?? 500, { error: error.message });
    }
  }

  return { handle, getDocument };
}

module.exports = { createApi, API_PREFIX, HttpError };
