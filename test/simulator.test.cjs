const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { simulate } = require("../server/simulator.cjs");

const document = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "environment.json"), "utf8"),
);

function vipThreshold() {
  const vip = document.project.segments.find((segment) => segment.name === "VIP");
  const condition = vip.rules[0].conditions.find(
    (entry) => (entry.property ?? entry.property_) === "lifetime_value",
  );
  return Number(condition.value);
}

test("a feature value change reaches identities that no override covers", () => {
  const result = simulate({
    document,
    mutation: { kind: "feature-value", feature: "free_shipping_threshold", value: 30 },
    count: 400,
  });

  assert.ok(result.total >= 400);
  assert.ok(result.changed > 0, "some identities must see the new threshold");
  assert.ok(
    result.changed < result.total,
    "segment overrides should shield part of the sample",
  );
});

test("a larger threshold move affects more identities", () => {
  const base = vipThreshold();
  const small = simulate({
    document,
    mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: base + 200 },
    count: 500,
  });
  const large = simulate({
    document,
    mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: base + 600 },
    count: 500,
  });

  assert.ok(large.changed > small.changed);
});

test("setting a rule to its current value changes nothing", () => {
  const result = simulate({
    document,
    mutation: {
      kind: "segment-rule",
      segment: "VIP",
      property: "lifetime_value",
      value: vipThreshold(),
    },
    count: 300,
  });

  assert.equal(result.changed, 0);
  assert.deepEqual(result.changedIds, []);
});

test("the sample and its diff are deterministic", () => {
  const mutation = { kind: "feature-value", feature: "free_shipping_threshold", value: 30 };
  const first = simulate({ document, mutation, count: 300 });
  const second = simulate({ document, mutation, count: 300 });

  assert.equal(first.total, second.total);
  assert.equal(first.changed, second.changed);
  assert.deepEqual(first.changedIds, second.changedIds);
});

test("the document is not mutated by a simulation", () => {
  const before = JSON.stringify(document);
  simulate({
    document,
    mutation: { kind: "segment-rule", segment: "VIP", property: "lifetime_value", value: 1500 },
    count: 200,
  });
  assert.equal(JSON.stringify(document), before);
});

test("an unknown segment is rejected", () => {
  assert.throws(
    () =>
      simulate({
        document,
        mutation: { kind: "segment-rule", segment: "Does not exist", property: "x", value: 1 },
        count: 100,
      }),
    /Unknown segment/,
  );
});
