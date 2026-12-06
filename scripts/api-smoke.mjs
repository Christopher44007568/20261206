#!/usr/bin/env node
import assert from "node:assert/strict";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:18021";
const API_V2 = "copy-queue/2026-12-06.v2";
const API_V1 = "copy-queue/2026-12-06.v1";

let passed = 0;
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  console.log(`PASS ${String(passed).padStart(2, "0")} ${name}`);
}

async function request(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(new URL(path, BASE_URL), {
      ...options,
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, headers: response.headers, data };
  } finally {
    clearTimeout(timer);
  }
}

async function post(path, body) {
  return request(path, { method: "POST", body: JSON.stringify(body || {}) });
}

async function main() {
  const health = await request("/api/health");
  check("health returns 200", health.status === 200);
  check("health marks feature", health.data.feature === "翻译优先级排队器");
  check("health marks v2 response", health.data.responseVersion === API_V2);

  const catalog = await request("/api/stub/versions");
  check("stub catalog has two versions", catalog.data.versions.length === 2);
  check("catalog marks v1 response", catalog.data.versions[0].responseVersion === API_V1);
  check("catalog marks v2 current", catalog.data.versions[1].current === true);

  const v1 = await request("/api/queue/state?api_version=v1");
  check("v1 status 200", v1.status === 200);
  check("v1 response header", v1.headers.get("x-response-version") === API_V1);
  check("v1 legacy queue shape", Array.isArray(v1.data.queue) && v1.data.queue.length === 9);
  check("v1 omits rich active field", v1.data.active === undefined);

  const v2 = await request("/api/queue/state?api_version=v2");
  check("v2 response header", v2.headers.get("x-response-version") === API_V2);
  check("v2 seed counts", v2.data.counts.total === 9 && v2.data.counts.resources === 10);
  check("v2 active/deferred/locked/drafts",
    v2.data.counts.active === 8 && v2.data.counts.deferred === 1 &&
    v2.data.counts.locked === 1 && v2.data.counts.drafts === 2);
  const cta = v2.data.items.find((item) => item.taskId === "TR-CTA-01");
  check("duplicate CTA aggregates two sources", cta.sourceCount === 2);
  check("duplicate keeps highest source", cta.bestSourceId === "src-res-home-cta");
  check("duplicate retains conflict info", cta.conflicts.some((c) => c.type === "duplicate_source"));

  const stubSources = v2.data.resources ? [] : [
    { text: "开始免费试用", visitOrder: 1, visibleRatio: 1, importance: 95 },
    { text: "年度套餐支持导出", visitOrder: 7, visibleRatio: 0.31, importance: 58 }
  ];
  const planV1 = await post("/api/stub/plan", { apiVersion: "v1", sources: stubSources });
  const planV2 = await post("/api/stub/plan", { apiVersion: "v2", sources: stubSources });
  check("stub v1 marker", planV1.data.responseVersion === API_V1 && planV1.data.results[0].components === undefined);
  check("stub v2 marker", planV2.data.responseVersion === API_V2 && planV2.data.results[0].components !== undefined);
  check("result versions differ by version", planV1.data.resultVersion !== planV2.data.resultVersion);

  const target = v2.data.active.find((item) => !item.locked);
  const lock = await post("/api/queue/mutations", {
    action: "lock", itemId: target.id, baseVersion: target.itemVersion, actor: "api-smoke"
  });
  check("lock mutation succeeds", lock.status === 200 && lock.data.ok === true);
  const stale = await post("/api/queue/mutations", {
    action: "unlock", itemId: target.id, baseVersion: target.itemVersion, actor: "api-smoke"
  });
  check("stale CAS returns 409", stale.status === 409 && stale.data.code === "version_conflict");
  const refreshed = await request("/api/queue/state?api_version=v2");
  const updatedTarget = refreshed.data.items.find((item) => item.id === target.id);
  const unlock = await post("/api/queue/mutations", {
    action: "unlock", itemId: target.id, baseVersion: updatedTarget.itemVersion, actor: "api-smoke"
  });
  check("current CAS unlock succeeds", unlock.status === 200);

  const pageUpdate = await post("/api/page/update", {});
  check("page stub update succeeds", pageUpdate.status === 200 && pageUpdate.data.pageRevision >= 4);
  const reconcile = await post("/api/queue/reconcile", {});
  check("reconcile detects page drift", reconcile.data.reconcile.changedItems >= 1 && reconcile.data.reconcile.newConflicts >= 1);

  const restoreOld = await post("/api/queue/versions/QV-OLD-20261206-01/restore", { actor: "api-smoke" });
  check("old version restore succeeds", restoreOld.status === 200);
  check("old drafts follow original tasks", restoreOld.data.restore.drafts.length === 2 &&
    JSON.stringify(restoreOld.data.restore.drafts).includes("Bring the team’s translation priorities into clear view."));

  const clear = await post("/api/queue/clear", {});
  check("clear reports retained resources", clear.data.result.clear.retainedResources === 10);
  const resources = await request("/api/queue/resources");
  check("original resources survive clear", resources.data.count === 10 && resources.data.protected === true);
  const emptyState = await request("/api/queue/state?api_version=v2");
  check("queue is empty after clear", emptyState.data.counts.total === 0);

  const safetyId = clear.data.result.clear.safetyVersionId;
  const restoreSafety = await post(`/api/queue/versions/${safetyId}/restore`, { actor: "api-smoke" });
  check("clear safety snapshot restores queue", restoreSafety.status === 200 && restoreSafety.data.restore.items.length === 9);

  const opStart = await post("/api/queue/operations", { action: "reconcile", delayMs: 10, actor: "api-smoke" });
  check("async operation accepted", opStart.status === 202 && opStart.data.operation.id);
  let operation = opStart.data.operation;
  for (let i = 0; i < 50 && !["succeeded", "failed"].includes(operation.status); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const poll = await request(`/api/queue/operations/${operation.id}`);
    operation = poll.data.operation;
  }
  check("async operation completes", operation.status === "succeeded");

  console.log(`\nAPI_SMOKE_OK (${passed} assertions)`);
}

main().catch((error) => {
  console.error("API_SMOKE_FAILED", error);
  process.exit(1);
});
