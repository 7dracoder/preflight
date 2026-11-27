const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { simulate } = require("../server/simulator.cjs");
const { audit } = require("../server/audit.cjs");

const document = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "environment.json"), "utf8"),
);

test("every changed identity gets exactly one reason", () => {
  const result = simulate({
    document,
    mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: 1500 },
    count: 400,
  });

  const attributed = result.reasons.reduce((sum, reason) => sum + reason.count, 0);
  assert.equal(attributed, result.changed);
});

test("raising the VIP threshold is explained by leaving VIP", () => {
  const result = simulate({
    document,
    mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: 1500 },
    count: 400,
  });

  assert.ok(result.changed > 0);
  assert.equal(result.reasons[0].label, "Left VIP");
  assert.equal(result.reasons[0].count, result.changed);
});

test("a default value change is attributed to the default", () => {
  const result = simulate({
    document,
    mutation: { kind: "feature-value", feature: "free_shipping_threshold", value: 30 },
    count: 400,
  });

  assert.ok(result.changed > 0);
  assert.equal(result.reasons[0].key, "default");
  assert.equal(result.reasons[0].count, result.changed);
});

test("the audit sees a segment that matches everyone", () => {
  const report = audit({ document, count: 400 });
  const beta = report.segments.find((segment) => segment.name === "Beta cohort");

  assert.ok(beta);
  assert.equal(beta.members, report.total);
  assert.ok(
    report.findings.some(
      (finding) => finding.kind === "segment-everyone" && finding.segment === "Beta cohort",
    ),
  );
});

test("the audit flags a default that no identity receives", () => {
  const report = audit({ document, count: 400 });
  const finding = report.findings.find(
    (entry) => entry.kind === "default-unreachable" && entry.flag === "beta_invite",
  );

  assert.ok(finding);
  assert.equal(finding.severity, "high");
  assert.match(finding.title, /never served/);
});

test("the audit reports the sample it scanned", () => {
  const report = audit({ document, count: 250 });

  assert.equal(report.total, 254); // 250 sampled + 4 boundary identities
  assert.equal(report.summary.high + report.summary.info, report.findings.length);
});
