// 可访问分页结果摘要器 —— 浏览器入口编排。
// 核心状态机在 session.js（与 DOM 解耦、可 Node 测试）；本文件只负责
// DOM 绑定、渲染、ARIA 直播区、写回与韧性测试台。

import { PaginationSession } from "./session.js";
import { AuditLog } from "./audit.js";
import { createDomAnnouncer } from "./announcer.js";
import { WritebackManager } from "./writeback.js";
import { fetchAudit, fetchHealth, fetchRecords, postAuditEvents, postWriteback } from "./api-client.js";

const $ = (id) => document.getElementById(id);

const els = {
  q: $("filter-q"),
  category: $("filter-category"),
  pageSize: $("page-size"),
  prev: $("prev-page"),
  next: $("next-page"),
  goto: $("goto-page"),
  gotoBtn: $("goto-btn"),
  pageIndicator: $("page-indicator"),
  errorBanner: $("error-banner"),
  errorMessage: $("error-message"),
  retry: $("retry-btn"),
  badge: $("state-badge"),
  summaryCard: $("summary-card"),
  sumPage: $("sum-page"),
  sumTotal: $("sum-total"),
  sumSelected: $("sum-selected"),
  sumFocus: $("sum-focus"),
  sumFilter: $("sum-filter"),
  tbody: $("record-tbody"),
  tableRegion: $("table-region"),
  table: document.querySelector(".record-table"),
  emptyState: $("empty-state"),
  emptyDetail: $("empty-detail"),
  clearFilter: $("clear-filter-btn"),
  loadingRow: $("loading-row"),
  listCount: $("list-count"),
  sampleMeta: $("sample-meta"),
  wbNote: $("writeback-note"),
  wbAuto: $("wb-auto"),
  wbNow: $("writeback-now"),
  wbRetry: $("writeback-retry"),
  wbFault: $("arm-wb-fault"),
  wbStatus: $("writeback-status"),
  wbBadge: $("wb-badge"),
  wbReceipt: $("writeback-receipt"),
  pageFault: $("arm-page-fault"),
  benchDelay: $("bench-delay"),
  entry2Delay: $("entry2-delay"),
  entry2Mount: $("entry2-mount"),
  entry2Unmount: $("entry2-unmount"),
  entry2State: $("entry2-state"),
  auditList: $("audit-list"),
  serverAuditList: $("server-audit-list"),
  refreshAudit: $("refresh-audit"),
  resetServer: $("reset-server"),
};

const STATUS_LABEL = {
  idle: "初始化中",
  loading: "加载中",
  ok: "结果稳定",
  empty: "空结果",
  error: "翻页失败",
};

function auditItemNode(event) {
  const li = document.createElement("li");
  const type = document.createElement("span");
  const isLate = String(event.type || "").startsWith("late-result");
  const isUnmount = String(event.type || "").startsWith("summarizer-unmounted");
  type.className = `audit-type ${isLate ? "late" : isUnmount ? "unmount" : "stale"}`;
  type.textContent = event.type;
  const detail = document.createElement("span");
  const bits = [
    event.entryId || "",
    event.seq ? `#${event.seq}` : "",
    event.epoch ? `epoch ${event.epoch}` : "",
    event.outcome ? `到达结局 ${event.outcome}` : "",
    event.code ? `code ${event.code}` : "",
    event.params && event.params.page ? `请求第 ${event.params.page} 页` : "",
    event.at ? new Date(event.at).toLocaleTimeString("zh-CN", { hour12: false }) : "",
  ].filter(Boolean);
  detail.textContent = ` ${bits.join(" · ")}`;
  li.append(type, detail);
  return li;
}

function renderClientAudit() {
  const events = auditLog.list().slice(-40).reverse();
  if (events.length === 0) {
    els.auditList.innerHTML = '<li class="hint">暂无审计事件</li>';
    return;
  }
  els.auditList.replaceChildren(...events.map(auditItemNode));
}

async function refreshServerAudit() {
  try {
    const body = await fetchAudit(100);
    const events = (body.events || []).slice(-40).reverse();
    if (events.length === 0) {
      els.serverAuditList.innerHTML = '<li class="hint">服务端暂无审计事件（data/audit.jsonl）</li>';
      return;
    }
    els.serverAuditList.replaceChildren(...events.map(auditItemNode));
  } catch (error) {
    els.serverAuditList.innerHTML = "";
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = `读取服务端审计失败：${error.message}`;
    els.serverAuditList.appendChild(li);
  }
}

const auditLog = new AuditLog({
  sink: (event) => postAuditEvents([event]).catch(() => {}),
  onRecord: (event) => {
    renderClientAudit();
    if (String(event.type || "").startsWith("late-result")) {
      setTimeout(refreshServerAudit, 500);
    }
  },
});

const announcer = createDomAnnouncer({ politeId: "summary-live", alertId: "alert-live" });

let armPageFault = false;
const mainTransport = async (params) => {
  const query = { ...params };
  const delayMs = Number(els.benchDelay.value) || 0;
  if (delayMs > 0) query.delayMs = delayMs;
  if (armPageFault) {
    query.fault = "page-error";
    armPageFault = false;
    els.pageFault.checked = false;
  }
  return fetchRecords(query);
};

const session = new PaginationSession({
  entryId: "main",
  transport: mainTransport,
  announce: announcer.announce,
  audit: auditLog,
  debounceMs: 240,
  refreshDebounceMs: 220,
});

function currentRecordMap(state) {
  return new Map(state.items.map((record) => [record.id, record]));
}

function renderRows(state) {
  const fragment = document.createDocumentFragment();
  for (const record of state.items) {
    const row = document.createElement("tr");
    row.dataset.id = record.id;
    row.tabIndex = 0;
    row.setAttribute("aria-label", `记录 ${record.id}：${record.title}`);

    const checkCell = document.createElement("td");
    checkCell.className = "col-check";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "row-select";
    checkbox.checked = session.isSelected(record.id);
    checkbox.setAttribute("aria-label", `选择记录 ${record.id} ${record.title}`);
    checkbox.addEventListener("change", () => {
      session.toggleSelected(record.id, checkbox.checked);
    });
    checkCell.appendChild(checkbox);

    const idCell = document.createElement("td");
    idCell.className = "record-id";
    idCell.textContent = record.id;

    const titleCell = document.createElement("td");
    titleCell.className = "record-title";
    titleCell.textContent = record.title;
    const focusMark = document.createElement("span");
    focusMark.className = "row-focus-mark";
    focusMark.dataset.focusMark = "true";
    focusMark.textContent = "（焦点）";
    focusMark.hidden = true;
    titleCell.appendChild(focusMark);

    const categoryCell = document.createElement("td");
    const categoryTag = document.createElement("span");
    categoryTag.className = "tag";
    categoryTag.textContent = record.category;
    categoryCell.appendChild(categoryTag);

    const ownerCell = document.createElement("td");
    ownerCell.textContent = record.owner;

    const statusCell = document.createElement("td");
    const statusTag = document.createElement("span");
    statusTag.className = `tag tag-status-${record.status}`;
    statusTag.textContent = record.status;
    statusCell.appendChild(statusTag);

    row.append(checkCell, idCell, titleCell, categoryCell, ownerCell, statusCell);

    row.addEventListener("click", (event) => {
      if (event.target.closest("input")) return;
      row.focus();
      session.focusRecord(record);
    });
    row.addEventListener("keydown", (event) => handleRowKeydown(event, row, record));
    fragment.appendChild(row);
  }
  els.tbody.replaceChildren(fragment);
  syncRowFocus(state);
}

function handleRowKeydown(event, row, record) {
  const rows = Array.from(els.tbody.querySelectorAll("tr[data-id]"));
  const index = rows.indexOf(row);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    rows[Math.min(rows.length - 1, index + 1)]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    rows[Math.max(0, index - 1)]?.focus();
  } else if (event.key === "Home") {
    event.preventDefault();
    rows[0]?.focus();
  } else if (event.key === "End") {
    event.preventDefault();
    rows[rows.length - 1]?.focus();
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    session.toggleSelected(record.id);
  }
}

function syncRowSelectionAndFocus(state) {
  for (const row of els.tbody.querySelectorAll("tr[data-id]")) {
    const id = row.dataset.id;
    const checkbox = row.querySelector(".row-select");
    if (checkbox) checkbox.checked = session.isSelected(id);
  }
  syncRowFocus(state);
}

function syncRowFocus(state) {
  const focusId = state.focus ? state.focus.id : null;
  for (const row of els.tbody.querySelectorAll("tr[data-id]")) {
    const isFocus = row.dataset.id === focusId;
    if (isFocus) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
    const mark = row.querySelector("[data-focus-mark]");
    if (mark) mark.hidden = !isFocus;
  }
}

function renderSummaryCard(state) {
  els.badge.dataset.state = state.status;
  els.badge.textContent = STATUS_LABEL[state.status] || state.status;
  els.summaryCard.dataset.state = state.status;
  els.sumPage.textContent = state.total > 0 || state.status === "ok"
    ? `第 ${state.page} 页 / 共 ${state.totalPages} 页`
    : `第 ${state.page} 页`;
  els.sumTotal.textContent = `${state.total} 条`;
  els.sumSelected.textContent = `${state.selectedCount} 项`;
  els.sumFocus.textContent = state.focus
    ? `${state.focus.title}（${state.focus.id}）`
    : "无";
  const description = [
    state.q ? `关键词“${state.q}”` : "",
    state.category ? `分类“${state.category}”` : "",
  ].filter(Boolean).join("、");
  els.sumFilter.textContent = description ? `当前筛选：${description}` : "当前未设置筛选条件";
  els.pageIndicator.textContent =
    state.totalPages > 0 ? `第 ${state.page} / ${state.totalPages} 页` : `第 ${state.page} 页`;
  els.prev.disabled = state.page <= 1 || state.status === "loading";
  els.next.disabled =
    (state.totalPages > 0 && state.page >= state.totalPages) || state.status === "loading";
  if (document.activeElement !== els.goto) {
    els.goto.value = String(state.page);
  }
}

function renderPanelState(state) {
  els.tableRegion.setAttribute("aria-busy", state.status === "loading" ? "true" : "false");
  els.loadingRow.hidden = state.status !== "loading";
  const isEmpty = state.status === "empty";
  els.emptyState.hidden = !isEmpty;
  if (els.table) els.table.hidden = isEmpty;
  if (isEmpty) {
    const description = [
      state.q ? `关键词“${state.q}”` : "",
      state.category ? `分类“${state.category}”` : "",
    ].filter(Boolean).join("、");
    els.emptyDetail.textContent = description
      ? `筛选条件：${description}；服务端返回命中 0 条。这是空结果，不是加载失败。`
      : "当前列表没有任何记录。";
  }
  if (state.status === "error" && state.error) {
    els.errorBanner.hidden = false;
    els.errorBanner.dataset.state = "error";
    els.errorMessage.textContent =
      `${state.error.message}（请求第 ${state.error.requestedPage} 页；当前仍停留在第 ${state.page} 页）`;
  } else {
    els.errorBanner.hidden = true;
    els.errorBanner.dataset.state = "hidden";
  }
  els.listCount.textContent =
    state.status === "empty" ? "命中 0 条" : `共 ${state.total} 条 · 本页 ${state.items.length} 条`;
}

function render(state, reason) {
  renderSummaryCard(state);
  renderPanelState(state);
  if (reason === "settled") {
    renderRows(state);
  } else {
    syncRowSelectionAndFocus(state);
  }
  if (els.wbAuto.checked) {
    writeback.schedule(buildWritebackSnapshot());
  }
}

function buildWritebackSnapshot() {
  return {
    kind: "aps-writeback-v1",
    entryId: "main",
    clientAt: new Date().toISOString(),
    page: session.state.page,
    pageSize: session.state.pageSize,
    q: session.state.q,
    category: session.state.category,
    total: session.state.total,
    selectedIds: Array.from(session.state.selected),
    focus: session.state.focus,
    note: els.wbNote.value.trim(),
  };
}

let armWbFault = false;
const writeback = new WritebackManager({
  debounceMs: 700,
  transport: async (snapshot) => {
    const query = armWbFault ? { fault: "writeback-error" } : {};
    armWbFault = false;
    els.wbFault.checked = false;
    return postWriteback(snapshot, { query });
  },
  onStatus: renderWriteback,
});

function renderWriteback(status) {
  els.wbStatus.dataset.state = status.state;
  els.wbBadge.dataset.state = status.state;
  let statusText;
  let badgeText;
  if (status.state === "persisted" && status.receipt) {
    statusText = `已完成：数据已真实落盘到 ${status.receipt.path}（${status.receipt.bytes ?? "?"} 字节，sha256 ${String(status.receipt.sha256).slice(0, 16)}…）。`;
    badgeText = "已落盘完成";
  } else if (status.state === "pending") {
    statusText = "后台写回中…正在写入本地文件并等待 fsync 回执，尚未确认完成。";
    badgeText = "写回中";
  } else if (status.state === "error") {
    statusText = `写回失败，未显示完成：${status.error}。数据没有被确认落盘。`;
    badgeText = "写回失败";
  } else {
    statusText = "尚未写回";
    badgeText = "未写回";
  }
  els.wbStatus.textContent = statusText;
  els.wbBadge.textContent = badgeText;
  els.wbRetry.hidden = status.state !== "error";
  if (status.state === "persisted" && status.receipt) {
    els.wbReceipt.hidden = false;
    els.wbReceipt.textContent = JSON.stringify(
      {
        persisted: status.receipt.persisted,
        fsynced: status.receipt.fsynced,
        path: status.receipt.path,
        bytes: status.receipt.bytes,
        sha256: status.receipt.sha256,
        writtenAtUnixMs: status.receipt.writtenAtUnixMs,
      },
      null,
      2,
    );
  } else {
    els.wbReceipt.hidden = true;
    els.wbReceipt.textContent = "";
  }
}

// ---- 主入口控件绑定 ----

els.q.addEventListener("input", () => session.setQuery(els.q.value));
els.category.addEventListener("change", () => session.setCategory(els.category.value));
els.pageSize.addEventListener("change", () => session.setPageSize(els.pageSize.value));
els.prev.addEventListener("click", () => session.prevPage());
els.next.addEventListener("click", () => session.nextPage());
els.gotoBtn.addEventListener("click", () => session.goToPage(Number(els.goto.value)));
els.goto.addEventListener("keydown", (event) => {
  if (event.key === "Enter") session.goToPage(Number(els.goto.value));
});
els.retry.addEventListener("click", () => session.retry());
els.clearFilter.addEventListener("click", () => {
  els.q.value = "";
  els.category.value = "";
  session.setQuery("");
  session.setCategory("");
  els.q.focus();
});

els.pageFault.addEventListener("change", () => {
  armPageFault = els.pageFault.checked;
});
els.wbFault.addEventListener("change", () => {
  armWbFault = els.wbFault.checked;
});

els.wbNow.addEventListener("click", () => {
  writeback.submit(buildWritebackSnapshot()).catch(() => {});
});
els.wbRetry.addEventListener("click", () => {
  writeback.retry().catch(() => {});
});
els.wbNote.addEventListener("input", () => {
  if (els.wbAuto.checked) writeback.schedule(buildWritebackSnapshot());
});
els.wbAuto.addEventListener("change", () => {
  if (els.wbAuto.checked) writeback.schedule(buildWritebackSnapshot(), 50);
});

els.refreshAudit.addEventListener("click", () => refreshServerAudit());
els.resetServer.addEventListener("click", async () => {
  try {
    await fetch("/api/debug/reset", { method: "POST" });
  } catch {
    // 重置失败不影响本地审计展示
  }
  auditLog.clear();
  renderClientAudit();
  await refreshServerAudit();
  writeback.resetStatus?.();
});

// 表格内焦点委托：键盘/点击让行成为“当前焦点记录”。
els.tbody.addEventListener("focusin", (event) => {
  const row = event.target.closest("tr[data-id]");
  if (!row) return;
  const record = currentRecordMap(session.getState()).get(row.dataset.id);
  if (record) session.focusRecord(record);
});

// ---- 第二入口：与主入口并行的独立摘要器实例 ----

const entry2Announcer = createDomAnnouncer({
  politeId: "entry2-summary-live",
  alertId: "entry2-alert-live",
});

let entry2 = null;

function setEntry2State(text, state) {
  els.entry2State.textContent = text;
  els.entry2State.dataset.state = state;
}

els.entry2Mount.addEventListener("click", () => {
  if (entry2) {
    entry2.dispose();
    entry2 = null;
  }
  const delayMs = Number(els.entry2Delay.value) || 0;
  entry2 = new PaginationSession({
    entryId: "entry-bench",
    transport: (params) => fetchRecords({ ...params, delayMs }),
    announce: entry2Announcer.announce,
    audit: auditLog,
    scheduler: {
      set: (fn, ms) => globalThis.setTimeout(fn, ms),
      clear: (handle) => globalThis.clearTimeout(handle),
    },
    debounceMs: 0,
    refreshDebounceMs: 120,
  });
  entry2.subscribe((state) => {
    if (state.status === "loading") {
      setEntry2State(`第二入口加载中（注入延迟 ${delayMs} ms）…`, "mounted");
    } else if (state.status === "error") {
      setEntry2State(`第二入口失败：${state.error?.message || "未知错误"}（原状态保留）`, "error");
    } else {
      setEntry2State(
        `第二入口稳定：第 ${state.page} 页 · 命中 ${state.total} 条 · 已选 ${state.selectedCount} 项 · 焦点 ${state.focus?.id || "无"}`,
        "mounted",
      );
    }
  });
  els.entry2Mount.disabled = true;
  els.entry2Unmount.disabled = false;
  setEntry2State("第二入口已挂载，请求已发出…", "mounted");
  entry2.start();
});

els.entry2Unmount.addEventListener("click", () => {
  if (!entry2) return;
  entry2.dispose();
  entry2 = null;
  els.entry2Mount.disabled = false;
  els.entry2Unmount.disabled = true;
  setEntry2State("第二入口已卸载；在途结果到达后只会写入审计，不播报、不改界面", "unmounted");
  const delayMs = Number(els.entry2Delay.value) || 0;
  globalThis.setTimeout(refreshServerAudit, delayMs + 600);
});

// ---- 健康检查与启动 ----

async function initHealth() {
  try {
    const health = await fetchHealth();
    els.sampleMeta.dataset.state = "ok";
    els.sampleMeta.textContent =
      `本地 Go 服务已连接 · 样例版本 ${health.sampleVersion} · ${health.recordCount} 条确定性记录 · 落盘目录 ${health.dataDir}`;
  } catch (error) {
    els.sampleMeta.dataset.state = "error";
    els.sampleMeta.textContent =
      `无法连接本地 Go 服务：${error.message}。请在项目根目录运行 go run .（默认 http://localhost:18059）。`;
  }
}

session.subscribe(render);
renderClientAudit();
renderWriteback(writeback.getStatus());
initHealth();
refreshServerAudit();
session.start();
