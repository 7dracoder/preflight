#!/usr/bin/env node
/**
 * Production entry point.
 *
 * Serves the built UI from dist/ and the API from the same origin, on one port.
 * This is the same handler Vite mounts in development — the difference is the
 * transport, not the behaviour.
 *
 *   npm run build && npm start
 *   PORT=9000 npm start
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const { createApi, API_PREFIX } = require("./app.cjs");
const { readConfig } = require("./config.cjs");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || "127.0.0.1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};

if (!fs.existsSync(path.join(DIST, "index.html"))) {
  process.stderr.write("No build found in dist/. Run: npm run build\n");
  process.exit(1);
}

const demo = process.argv.includes("--demo");
const config = readConfig({
  documentPath: demo ? path.join(ROOT, "test", "fixtures", "environment.json") : undefined,
  experimentPath: demo ? path.join(ROOT, "test", "fixtures", "experiment.json") : undefined,
});
if (!config.serverKey && !config.documentPath) {
  process.stderr.write(
    "FLAGSMITH_SERVER_KEY is not set. Add it to .env or export it before starting.\n" +
      "For the bundled demo, run: npm run demo\n",
  );
  process.exit(1);
}

const api = createApi(config);

function sendFile(response, filePath) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on("open", () => {
      response.writeHead(200, {
        "content-type": MIME[path.extname(filePath)] ?? "application/octet-stream",
      });
      stream.pipe(response);
      stream.on("end", resolve);
    });
    stream.on("error", reject);
  });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

    if (url.pathname.startsWith(API_PREFIX)) {
      await api.handle(request, response);
      return;
    }

    let relative = decodeURIComponent(url.pathname);
    if (relative === "/") relative = "/index.html";

    const filePath = path.join(DIST, relative);
    if (!filePath.startsWith(DIST)) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    try {
      await sendFile(response, filePath);
    } catch {
      if (response.headersSent) {
        response.end();
        return;
      }
      // Single-page app: only extension-less paths fall back to the shell. A
      // missing asset must be a 404, not HTML with a 200.
      if (path.extname(relative)) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Not found");
        return;
      }
      await sendFile(response, path.join(DIST, "index.html"));
    }
  } catch (error) {
    if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
    response.end("Internal error");
    process.stderr.write(`${error.message}\n`);
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Preflight listening on http://${HOST}:${PORT}\n`);
  process.stdout.write(`  environment: ${config.apiUrl}\n`);
  if (config.documentPath) {
    process.stdout.write("  data: bundled demo environment (no Flagsmith required)\n");
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
