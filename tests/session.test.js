import assert from "node:assert/strict";
import test from "node:test";

import { PaginationSession } from "../web/js/session.js";
import { AuditLog } from "../web/js/audit.js";
import {
  ManualScheduler,
  controlledTransport,
  flushMicrotasks,
  pageEnvelope,
  sampleRecord,
  spyAnnouncer,
} from "./helpers.js";

function createSession(overrides = {}) {
  const scheduler = new ManualScheduler();
  const bench = controlledTransport();
  const announcer = spyAnnouncer();
  const audit = overrides.audit || new AuditLog();
  const session = new PaginationSession({
    entryId: overrides.entryId || "main",
    transport: overrides.transport || bench.transport,
    announce: announcer.announce,
    audit,
    scheduler,
    debounceMs: overrides.debounceMs ?? 100,
    refreshDebounceMs: overrides.refreshDebounceMs ?? 50,
    ...overrides.sessionOptions,
  });
  return { session, scheduler, bench, announcer, audit };
}

test("首次加载稳定后播报一次合并摘要，焦点落到首条记录", async () => {
  const { session, bench, announcer } = createSession();
  session.start();
  assert.equal(bench.calls.length, 1);
  assert.deepEqual(bench.calls[0].params, { page: 1, pageSize: 10, q: "", category: "" });
  bench.resolveLast(pageEnvelope());
  await flushMicrotasks();

  assert.equal(session.state.status, "ok");
  assert.equal(session.state.page, 1);
  assert.equal(session.state.total, 153);
  assert.equal(session.state.focus.id, "REC-0001");
  assert.equal(session.getAnnouncements().length, 1);
  assert.equal(announcer.calls.length, 1);
  const text = announcer.calls[0].message;
  assert.match(text, /第 1 页，共 16 页/);
  assert.match(text, /筛选命中 153 条/);
  assert.match(text, /已选 0 项/);
  assert.match(text, /REC-0001/);
  assert.equal(announcer.calls[0].tone, "polite");
});

test("快速连续筛选只发出最终请求且只播报最终结果", async () => {
  const { session, scheduler, bench, announcer } = createSession();
  session.setQuery("可");
  session.setQuery("可访问");
  session.setQuery("可访问性");
  assert.equal(bench.calls.length, 0, "防抖窗口内不应发请求");
  assert.equal(scheduler.pendingCount(), 1, "连续输入应合并为一个定时器");

  scheduler.runPending();
  assert.equal(bench.calls.length, 1);
  assert.equal(bench.calls[0].params.q, "可访问性");
  assert.equal(bench.calls[0].params.page, 1, "筛选改变后回到第 1 页");

  bench.resolveLast(pageEnvelope({
    echo: { page: 1, pageSize: 10, q: "可访问性", category: "" },
    total: 8,
    totalPages: 1,
    items: [sampleRecord("REC-0004", "可访问性对接联系人 #0004")],
  }));
  await flushMicrotasks();

  assert.equal(announcer.calls.length, 1);
  assert.match(announcer.calls[0].message, /筛选命中 8 条/);
  assert.match(announcer.calls[0].message, /关键词“可访问性”/);
  assert.match(announcer.calls[0].message, /REC-0004/);
});

test("页大小改变防抖后回到第 1 页并按新页大小播报", async () => {
  const { session, scheduler, bench, announcer } = createSession();
  session.start();
  bench.resolveLast(pageEnvelope());
  await flushMicrotasks();

  session.setPageSize(20);
  scheduler.runPending();
  assert.deepEqual(bench.calls[1].params, { page: 1, pageSize: 20, q: "", category: "" });
  bench.resolveCall(1, pageEnvelope({ pageSize: 20, totalPages: 8 }));
  await flushMicrotasks();

  assert.equal(session.state.pageSize, 20);
  assert.match(announcer.calls.at(-1).message, /每页 20 条/);
  assert.match(announcer.calls.at(-1).message, /共 8 页/);
});

test("旧世代响应晚到不会覆盖新结果，也不会产生旧摘要", async () => {
  const { session, bench, announcer, audit } = createSession();
  session.start();
  bench.resolveLast(pageEnvelope());
  await flushMicrotasks();
  assert.equal(announcer.calls.length, 1);

  session.goToPage(2);
  const page2Call = bench.calls.at(-1);
  session.goToPage(3);
  const page3Call = bench.calls.at(-1);
  assert.notEqual(page2Call, page3Call);

  // 第 3 页先返回
  page3Call.wait.resolve(pageEnvelope({
    page: 3, echo: { page: 3, pageSize: 10, q: "", category: "" },
    items: [sampleRecord("REC-0021", "第三页首条")],
  }));
  await flushMicrotasks();
  assert.equal(session.state.page, 3);
  assert.equal(session.state.focus.id, "REC-0021");
  assert.match(announcer.calls.at(-1).message, /第 3 页/);
  const announcementsAfterPage3 = announcer.calls.length;

  // 第 2 页的旧响应后到
  page2Call.wait.resolve(pageEnvelope({
    page: 2, echo: { page: 2, pageSize: 10, q: "", category: "" },
    items: [sampleRecord("REC-0011", "第二页首条")],
  }));
  await flushMicrotasks();

  assert.equal(session.state.page, 3, "旧结果不得改回页码");
  assert.equal(session.state.focus.id, "REC-0021", "旧结果不得改焦点");
  assert.equal(announcer.calls.length, announcementsAfterPage3, "旧摘要不得后到播报");
  assert.ok(audit.count("stale-result-superseded") >= 1);
});

test("翻页失败保留原页状态、列表与选择，并播报区分性错误", async () => {
  const { session, bench, announcer, scheduler } = createSession();
  session.start();
  bench.resolveLast(pageEnvelope());
  await flushMicrotasks();

  session.toggleSelected("REC-0002", true);
  scheduler.runPending(); // 执行选择后的合并刷新播报
  await flushMicrotasks();
  assert.equal(session.state.selectedCount, 1);

  const announcementsBeforeFailure = announcer.calls.length;
  session.goToPage(2);
  bench.resolveLast({
    ok: false,
    error: { code: "PAGE_FETCH_FAILED", message: "模拟翻页失败" },
  });
  await flushMicrotasks();

  assert.equal(session.state.status, "error");
  assert.equal(session.state.page, 1, "失败后必须保留原页码");
  assert.equal(session.state.total, 153);
  assert.equal(session.state.items[0].id, "REC-0001", "失败后列表保持上次成功结果");
  assert.equal(session.state.focus.id, "REC-0001");
  assert.equal(session.state.selectedCount, 1);
  assert.equal(session.state.error.requestedPage, 2);

  const failureCall = announcer.calls.at(-1);
  assert.equal(failureCall.tone, "assertive");
  assert.match(failureCall.message, /翻页失败/);
  assert.match(failureCall.message, /无法加载第 2 页：模拟翻页失败/);
  assert.match(failureCall.message, /已保留在第 1 页/);
  assert.match(failureCall.message, /已选 1 项/);
  assert.doesNotMatch(failureCall.message, /空结果/);
  assert.ok(announcer.calls.length > announcementsBeforeFailure);

  // 重试成功后恢复正常播报
  session.retry();
  bench.resolveLast(pageEnvelope({
    page: 2, echo: { page: 2, pageSize: 10, q: "", category: "" },
    items: [sampleRecord("REC-0011", "第二页首条")],
  }));
  await flushMicrotasks();
  assert.equal(session.state.status, "ok");
  assert.equal(session.state.page, 2);
  assert.equal(announcer.calls.at(-1).tone, "polite");
  assert.match(announcer.calls.at(-1).message, /第 2 页/);
});

test("空结果单独播报且状态为 empty", async () => {
  const { session, scheduler, bench, announcer } = createSession();
  session.start();
  bench.resolveLast(pageEnvelope());
  await flushMicrotasks();

  session.setQuery("zzz-no-such-record");
  scheduler.runPending();
  bench.resolveLast(pageEnvelope({
    echo: { page: 1, pageSize: 10, q: "zzz-no-such-record", category: "" },
    page: 1, total: 0, totalPages: 0, items: [], focus: undefined,
  }));
  await flushMicrotasks();

  assert.equal(session.state.status, "empty");
  assert.equal(session.state.total, 0);
  assert.equal(session.state.focus, null);
  const text = announcer.calls.at(-1).message;
  assert.match(text, /空结果/);
  assert.match(text, /命中 0 条/);
  assert.match(text, /无当前焦点记录/);
  assert.equal(announcer.calls.at(-1).tone, "polite");
});

test("卸载后到达的结果只记入审计，不播报不改状态", async () => {
  const audit = new AuditLog();
  const { session, bench, announcer } = createSession({ audit });
  session.start();
  const pendingCall = bench.calls[0];

  session.dispose();
  assert.ok(audit.count("summarizer-unmounted") === 1);
  assert.equal(announcer.calls.length, 0, "卸载前请求未返回，不应有任何播报");

  pendingCall.wait.resolve(pageEnvelope());
  await flushMicrotasks();

  const late = audit.events.filter((e) => e.type === "late-result-after-unmount");
  assert.equal(late.length, 1);
  assert.equal(late[0].entryId, "main");
  assert.equal(late[0].outcome, "success");
  assert.deepEqual(late[0].params, { page: 1, pageSize: 10, q: "", category: "" });
  assert.equal(announcer.calls.length, 0, "迟到结果不得触发播报");
  assert.equal(session.getAnnouncements().length, 0);

  // 卸载后的交互与定时器都应失效
  session.toggleSelected("REC-0001", true);
  assert.equal(session.state.selectedCount, 0);
  session.setQuery("x");
});

test("两个并行入口互不干扰；卸载入口的迟到结果进共享审计", async () => {
  const sharedAudit = new AuditLog();
  const schedulerA = new ManualScheduler();
  const schedulerB = new ManualScheduler();
  const benchA = controlledTransport();
  const benchB = controlledTransport();
  const announcerA = spyAnnouncer();
  const announcerB = spyAnnouncer();

  const entryA = new PaginationSession({
    entryId: "entry-main", transport: benchA.transport,
    announce: announcerA.announce, audit: sharedAudit, scheduler: schedulerA,
    debounceMs: 10, refreshDebounceMs: 10,
  });
  const entryB = new PaginationSession({
    entryId: "entry-bench", transport: benchB.transport,
    announce: announcerB.announce, audit: sharedAudit, scheduler: schedulerB,
    debounceMs: 10, refreshDebounceMs: 10,
  });

  entryA.start();
  entryB.start();
  benchA.resolveLast(pageEnvelope({ items: [sampleRecord("REC-0001", "入口A首条")] }));
  benchB.resolveLast(pageEnvelope({ items: [sampleRecord("REC-0100", "入口B首条")] }));
  await flushMicrotasks();

  assert.equal(announcerA.calls.length, 1);
  assert.match(announcerA.calls[0].message, /入口A首条/);
  assert.equal(announcerB.calls.length, 1);
  assert.match(announcerB.calls[0].message, /入口B首条/);

  // B 发起第二个慢请求后立即卸载
  entryB.goToPage(2);
  const slowB = benchB.calls.at(-1);
  entryB.dispose();
  assert.equal(announcerB.calls.length, 1, "卸载本身不产生摘要播报");

  slowB.wait.resolve(pageEnvelope({ page: 2, echo: { page: 2 } }));
  await flushMicrotasks();

  const late = sharedAudit.events.filter(
    (e) => e.type === "late-result-after-unmount" && e.entryId === "entry-bench",
  );
  assert.equal(late.length, 1);
  assert.equal(announcerB.calls.length, 1, "B 的迟到结果不得播报");

  // A 仍然正常工作
  entryA.goToPage(2);
  benchA.resolveLast(pageEnvelope({
    page: 2, echo: { page: 2, pageSize: 10, q: "", category: "" },
    items: [sampleRecord("REC-0011", "入口A第二页")],
  }));
  await flushMicrotasks();
  assert.equal(entryA.state.page, 2);
  assert.equal(announcerA.calls.length, 2);
  assert.match(announcerA.calls.at(-1).message, /入口A第二页/);
});

test("连续勾选/聚焦防抖后只合并播报一次最新已选数与焦点", async () => {
  const { session, scheduler, bench, announcer } = createSession();
  session.start();
  bench.resolveLast(pageEnvelope({
    items: [sampleRecord("REC-0001", "第一条"), sampleRecord("REC-0002", "第二条")],
  }));
  await flushMicrotasks();
  assert.equal(announcer.calls.length, 1);

  session.toggleSelected("REC-0001", true);
  session.focusRecord({ id: "REC-0002", title: "第二条" });
  session.toggleSelected("REC-0002", true);
  assert.equal(scheduler.pendingCount(), 1);
  scheduler.runPending();
  await flushMicrotasks();

  assert.equal(announcer.calls.length, 2, "只应有一次合并刷新播报");
  const text = announcer.calls.at(-1).message;
  assert.match(text, /已选 2 项/);
  assert.match(text, /当前焦点记录：《第二条》（REC-0002）/);
});

test("dispose 会取消待执行的防抖定时器", () => {
  const { session, scheduler } = createSession();
  session.setQuery("abc");
  assert.equal(scheduler.pendingCount(), 1);
  session.dispose();
  assert.equal(scheduler.pendingCount(), 0);
  scheduler.runPending();
  assert.equal(scheduler.runs, 0);
});
