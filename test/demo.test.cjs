const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { readConfig } = require("../server/config.cjs");
const { createApi } = require("../server/app.cjs");

const FIXTURES = path.join(__dirname, "fixtures");

function demoApi() {
  return createApi(
    readConfig({
      apiUrl: "http://127.0.0.1:1",
      serverKey: "",
      documentPath: path.join(FIXTURES, "environment.json"),
      experimentPath: path.join(FIXTURES, "experiment.json"),
    }),
  );
}

function call(api, route, method = "GET") {
  return new Promise((resolve, reject) => {
    const request = { url: `/api/preflight${route}`, method };
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) {
        this.headers[key] = value;
      },
      end(body) {
        resolve({ status: this.statusCode, body: body ? JSON.parse(body) : null });
      },
    };
    api.handle(request, response).catch(reject);
  });
}

test("the bundled demo serves without a Flagsmith key", async () => {
  const api = demoApi();

  const health = await call(api, "/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.environment, "Production");
  assert.equal(health.body.flags, 6);

  const state = await call(api, "/state");
  assert.equal(state.status, 200);
  assert.equal(state.body.demo, true);
  assert.equal(state.body.project.name, "marigold-supply");
  assert.equal(state.body.identities.length, 5004);
  assert.ok(state.body.proposals.some((proposal) => proposal.id === "tighten-vip"));
  assert.equal(state.body.experiment.sample, true);
  assert.equal(state.body.experiment.chanceToWin, 0.94);
});

test("the bundled demo cannot write to Flagsmith", async () => {
  const api = demoApi();
  const response = await call(api, "/apply", "POST");
  assert.equal(response.status, 400);
  assert.match(response.body.error, /bundled demo document/);
});
