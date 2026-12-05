import test from "node:test";
import assert from "node:assert/strict";
import { invalidatedSteps, diffChanges } from "../../web/js/deps.js";

test("region change selectively invalidates env and its transitive dependents", () => {
  const got = invalidatedSteps({ basics: ["region"] });
  assert.deepEqual(got, ["env", "assign", "review"]);
});

test("category change does not touch env", () => {
  const got = invalidatedSteps({ basics: ["category"] });
  assert.deepEqual(got, ["targets", "assign", "review"]);
});

test("unrelated field invalidates nothing", () => {
  assert.deepEqual(invalidatedSteps({ basics: ["unknown"] }), []);
});

test("diff only reports actually changed fields", () => {
  const { changed, invalidated } = diffChanges(
    "basics",
    { category: "canary", region: "cn" },
    { category: "canary", region: "eu" },
  );
  assert.deepEqual(changed, { basics: ["region"] });
  assert.deepEqual(invalidated, ["env", "assign", "review"]);
});

test("identical payload produces no invalidation", () => {
  const result = diffChanges("env", { envType: "prod" }, { envType: "prod" });
  assert.deepEqual(result.invalidated, []);
});
