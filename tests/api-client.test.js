import assert from "node:assert/strict";
import test from "node:test";

import { ApiError, fetchAudit, fetchRecords, postAuditEvents, postWriteback } from "../web/js/api-client.js";

function stubFetch(handler) {
  return async (url, options) => handler(String(url), options);
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test("fetchRecords 构造分页查询并解析成功信封", async () => {
  let captured;
  const fetchImpl = stubFetch(async (url, options) => {
    captured = { url, options };
    return jsonResponse({ ok: true, total: 8, items: [] });
  });
  const body = await fetchRecords(
    { page: 2, pageSize: 20, q: "可访问性", category: "" },
    { fetchImpl },
  );
  assert.equal(body.total, 8);
  const url = new URL(captured.url);
  assert.equal(url.pathname, "/api/records");
  assert.equal(url.searchParams.get("page"), "2");
  assert.equal(url.searchParams.get("pageSize"), "20");
  assert.equal(url.searchParams.get("q"), "可访问性");
  assert.equal(url.searchParams.get("category"), null, "空参数不应出现在 URL");
  assert.equal(captured.options.method, "GET");
});

test("fetchRecords 把错误信封归一为 ApiError", async () => {
  const fetchImpl = stubFetch(async () =>
    jsonResponse({ ok: false, error: { code: "PAGE_FETCH_FAILED", message: "boom" } }, 500),
  );
  await assert.rejects(
    () => fetchRecords({ page: 9 }, { fetchImpl }),
    (error) => error instanceof ApiError && error.code === "PAGE_FETCH_FAILED" && error.status === 500,
  );
});

test("postWriteback 发送 JSON 并返回落盘回执", async () => {
  let captured;
  const fetchImpl = stubFetch(async (url, options) => {
    captured = { url, options, body: JSON.parse(options.body) };
    return jsonResponse({ ok: true, persisted: true, fsynced: true, sha256: "b".repeat(64) });
  });
  const receipt = await postWriteback({ selectedIds: ["REC-0001"] }, { fetchImpl });
  assert.equal(receipt.persisted, true);
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers["Content-Type"], "application/json");
  assert.deepEqual(captured.body.selectedIds, ["REC-0001"]);
});

test("postAuditEvents 与 fetchAudit 走审计接口", async () => {
  const posts = [];
  const fetchImpl = stubFetch(async (url, options) => {
    if (options.method === "POST") {
      posts.push({ url, body: JSON.parse(options.body) });
      return jsonResponse({ ok: true, appended: 1, persisted: true });
    }
    return jsonResponse({ ok: true, count: 1, events: [{ type: "late-result-after-unmount" }] });
  });
  const postResult = await postAuditEvents([{ type: "late-result-after-unmount" }], { fetchImpl });
  assert.equal(postResult.appended, 1);
  assert.equal(posts[0].body.events[0].type, "late-result-after-unmount");
  const audit = await fetchAudit(50, { fetchImpl });
  assert.equal(audit.count, 1);
  assert.equal(audit.events[0].type, "late-result-after-unmount");
});
