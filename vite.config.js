import { createRequire } from "node:module";
import { defineConfig, loadEnv } from "vite";

const require = createRequire(import.meta.url);
const { createApi, API_PREFIX } = require("./server/app.cjs");

/**
 * Development transport for the same API the standalone server runs. Keeping
 * this file thin is the point: no domain logic lives in the build tool.
 */
function preflightPlugin(config) {
  const api = createApi(config);

  return {
    name: "preflight-api",
    configureServer(server) {
      server.middlewares.use(API_PREFIX, (request, response) => api.handle(request, response));
    },
    configurePreviewServer(server) {
      server.middlewares.use(API_PREFIX, (request, response) => api.handle(request, response));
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
        documentPath: env.PREFLIGHT_DOCUMENT,
        experimentPath: env.PREFLIGHT_EXPERIMENT,
      }),
    ],
  };
});
