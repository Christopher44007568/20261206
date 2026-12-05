// Cross-check: fetch boundary vectors from the Go mock server and verify them
// with the exact same module the browser uses (web/siglink.js).
// Usage: node tools/crosscheck.mjs [baseUrl]
import { verifyLink, expectedCategoryFor, RESULT } from "../web/siglink.js";

const base = process.argv[2] || "http://localhost:8080";

const resp = await fetch(`${base}/api/testvectors`);
if (!resp.ok) {
  console.error(`fetch failed: ${resp.status}`);
  process.exit(1);
}
const set = await resp.json();
const now = Math.floor(Date.now() / 1000);

let failures = 0;
for (const v of set.vectors) {
  const actual = await verifyLink(v.link, set.demoKey, v.requiredScope, now);
  const expected = expectedCategoryFor(v, now);
  const ok = actual.category === expected;
  if (!ok) failures++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${v.id.padEnd(24)} expected=${expected}  actual=${actual.category}/${actual.code}`
  );
}

// Spot-check: a signature produced by Go must verify as ok in JS.
const valid = set.vectors.find((v) => v.id === "valid_5min");
const spot = await verifyLink(valid.link, set.demoKey, "read", now);
if (spot.category !== RESULT.OK) {
  console.error("spot check failed: Go-signed link did not verify in JS");
  failures++;
}

console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
