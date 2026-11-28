/**
 * Flagsmith connection settings, shared by the CLI and the Vite plugin.
 * Values come from the environment; nothing is hard-coded except local defaults.
 */
const fs = require("node:fs");

const DEFAULT_API_URL = "http://localhost:8000";

function readConfig(overrides = {}) {
  return {
    apiUrl: (overrides.apiUrl ?? process.env.FLAGSMITH_API_URL ?? DEFAULT_API_URL).replace(/\/$/, ""),
    environmentKey: overrides.environmentKey ?? process.env.VITE_FLAGSMITH_ENV_KEY ?? "",
    serverKey: overrides.serverKey ?? process.env.FLAGSMITH_SERVER_KEY ?? "",
    adminKey: overrides.adminKey ?? process.env.FLAGSMITH_ADMIN_KEY ?? "",
    /* When set, reads come from this saved document instead of a live instance. */
    documentPath: overrides.documentPath ?? process.env.PREFLIGHT_DOCUMENT ?? "",
    /* Optional saved experiment result, used by the bundled demo. */
    experimentPath: overrides.experimentPath ?? process.env.PREFLIGHT_EXPERIMENT ?? "",
  };
}

function readDocumentFile(file) {
  const document = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!document || !Array.isArray(document.feature_states) || !document.project) {
    throw new Error(`${file} is not a Flagsmith environment document.`);
  }
  return document;
}

async function fetchDocument(config) {
  if (!config.serverKey) {
    throw new Error(
      "FLAGSMITH_SERVER_KEY is not set. Mint a server-side key in Flagsmith (Environment settings -> SDK keys) and put it in .env.",
    );
  }
  const response = await fetch(`${config.apiUrl}/api/v1/environment-document/`, {
    headers: { "X-Environment-Key": config.serverKey },
  });
  if (!response.ok) {
    throw new Error(`Environment document returned HTTP ${response.status}. Check FLAGSMITH_API_URL and the key.`);
  }
  return response.json();
}

module.exports = { readConfig, readDocumentFile, fetchDocument, DEFAULT_API_URL };
