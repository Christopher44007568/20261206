/* 跨字段矛盾检测器前端（原生 JS，无构建依赖）。
 * 数据来源：Go 服务的 /api/* ；边界数据由 Go 测试端点生成。
 * 设计要点：
 * - 总览始终渲染当前结论/实时重算结果，隐藏分区冲突同样渲染；
 * - 人工确认与忽略理由按 conflict key 持久化，修复一组不清空其他确认；
 * - 取消的检测任务其迟到结果只进检测历史，不覆盖最近确认结论；
 * - 历史中的取消对象可随时重新定位到冲突卡片与字段。
 */
"use strict";

const KIND_META = {
  date: { label: "日期范围", color: "#1d6fe0" },
  number: { label: "数值依赖", color: "#d48806" },
  option: { label: "选项组合", color: "#722ed1" },
  attachment: { label: "附件引用", color: "#08979c" },
};
const KIND_ORDER = ["date", "number", "option", "attachment"];

const state = {
  cases: [],
  doc: null,
  conclusion: null,
  viewResult: null,
  userState: { confirmations: {}, ignores: {} },
  jobs: [],
  tab: "overview",
  filter: "all",
  showHidden: true,
  pendingIgnoreKey: null,
  lastRunJobId: null,
  pollTimer: null,
  locatedKey: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function toast(message, type = "info", ttl = 3800) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.dataset.testid = "toast";
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity .25s";
    setTimeout(() => el.remove(), 260);
  }, ttl);
}

async function api(path, options = {}) {
  const opts = { headers: { "Content-Type": "application/json" }, ...options };
  if (opts.body && typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* non-json */ }
  if (!res.ok) {
    const err = new Error(data?.error || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function currentResult() {
  return state.viewResult || state.conclusion?.result || null;
}

function dispositionOf(key) {
  const confirmation = state.userState.confirmations[key] || null;
  const ignoreRec = state.userState.ignores[key] || null;
  const ignoredActive = !!(ignoreRec && !ignoreRec.restored);
  return { confirmation, ignoreRec, ignoredActive };
}

function switchTab(name) {
  state.tab = name;
  $$(".tab-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === name));
  $$(".panel").forEach((panel) => {
    const active = panel.dataset.panel === name;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
  if (name === "form") renderForm();
  if (name === "history") renderHistory();
  if (name === "ignored") renderIgnored();
}

function setRunStatus(text, tone = "") {
  const el = $("#runStatus");
  el.textContent = text;
  el.className = `run-status ${tone}`;
}

function bindEvents() {
  $$(".tab-btn").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

  $("#filterChips").addEventListener("click", (ev) => {
    const chip = ev.target.closest(".chip");
    if (!chip) return;
    state.filter = chip.dataset.filter;
    $$(".chip", $("#filterChips")).forEach((c) => c.classList.toggle("active", c === chip));
    renderOverview();
  });
  $("#hiddenToggle").addEventListener("change", (ev) => {
    state.showHidden = ev.target.checked;
    renderOverview();
  });

  $("#loadBoundaryBtn").addEventListener("click", loadBoundaryCase);
  $("#detectBtn").addEventListener("click", runDetectionJob);
  $("#delayMs").addEventListener("keydown", (ev) => { if (ev.key === "Enter") runDetectionJob(); });

  $("#reasonCancelBtn").addEventListener("click", closeReasonModal);
  $("#reasonOkBtn").addEventListener("click", submitReason);
  $("#reasonInput").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) submitReason();
  });
  $("#reasonModal").addEventListener("click", (ev) => { if (ev.target === $("#reasonModal")) closeReasonModal(); });

  $("#conflictList").addEventListener("click", onConflictAction);
  $("#ignoredOverview").addEventListener("click", onConflictAction);
  $("#ignoredList").addEventListener("click", onIgnoredTabAction);
  $("#jobList").addEventListener("click", onJobAction);

  $("#formSections").addEventListener("input", onFieldInput);
  $("#formSections").addEventListener("change", onFieldChange);
  $("#formSections").addEventListener("click", onFormClick);
}

let recomputeTimer = null;
function scheduleRecompute(delay = 320) {
  clearTimeout(recomputeTimer);
  recomputeTimer = setTimeout(recomputeFromDocument, delay);
}

async function recomputeFromDocument() {
  if (!state.doc) return;
  try {
    const result = await api("/api/detect", { method: "POST", body: { document: state.doc } });
    state.viewResult = result;
    renderOverview();
    updateBadges();
  } catch (err) {
    toast(`重算失败：${err.message}`, "error");
  }
}

async function loadBoundaryCase() {
  const caseId = $("#boundaryCaseSelect").value || "all-conflicts";
  try {
    const data = await api(`/api/test/boundary-data?case=${encodeURIComponent(caseId)}`);
    state.doc = data.document;
    state.viewResult = null;
    renderForm();
    await recomputeFromDocument();
    toast(`已载入 Go 测试端点边界数据「${data.caseTitle}」，期望 ${data.expected.total} 条冲突；页面选择保持不变`, "ok", 5200);
  } catch (err) {
    toast(`载入边界数据失败：${err.message}`, "error");
  }
}

async function runDetectionJob() {
  if (!state.doc) {
    toast("工作区文档尚未就绪", "error");
    return;
  }
  const delayMs = Math.max(0, Number($("#delayMs").value || 0));
  try {
    const { job } = await api("/api/detect/jobs", {
      method: "POST",
      body: { document: state.doc, delayMs, caseId: $("#boundaryCaseSelect").value || "all-conflicts" },
    });
    state.lastRunJobId = job.id;
    setRunStatus(`检测任务 ${job.id} 运行中（延迟 ${delayMs}ms），可取消`, "running");
    toast(`已创建跨字段矛盾检测任务 ${job.id}；重复点击会创建新任务，取消的对象仍可在历史中重新定位`, "info", 5200);
    await refreshJobs();
    ensureJobPolling();
  } catch (err) {
    toast(`创建检测任务失败：${err.message}`, "error");
  }
}

async function refreshBootstrap() {
  try {
    const health = await api("/api/health");
    const pill = $("#healthPill");
    pill.textContent = `${health.service} · 引擎 ${health.engine} · 在线`;
    pill.classList.add("ok");
  } catch (_) {
    $("#healthPill").textContent = "服务连接失败";
    $("#healthPill").classList.add("bad");
  }
  try {
    const data = await api("/api/test/boundary-cases");
    state.cases = data.cases || [];
    const select = $("#boundaryCaseSelect");
    select.innerHTML = state.cases
      .map((c) => `<option value="${esc(c.id)}">${esc(c.title)}（${c.expected.total} 条）</option>`)
      .join("");
  } catch (err) {
    toast(`边界用例目录加载失败：${err.message}`, "error");
  }
  try {
    const data = await api("/api/test/boundary-data?case=all-conflicts");
    state.doc = data.document;
    renderForm();
  } catch (err) {
    toast(`初始边界数据加载失败：${err.message}`, "error");
  }
  try {
    const conclusion = await api("/api/detect/conclusion");
    if (conclusion && conclusion.result) {
      state.conclusion = conclusion;
      state.viewResult = conclusion.result;
    }
  } catch (err) {
    toast(`确认结论加载失败：${err.message}`, "error");
  }
  await refreshState();
  await refreshJobs();
  renderAll();
}

async function refreshState() {
  state.userState = await api("/api/state");
}

async function refreshJobs() {
  const data = await api("/api/detect/jobs");
  state.jobs = data.jobs || [];
  renderHistory();
  updateBadges();
  return state.jobs;
}

function ensureJobPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(pollJobs, 700);
  pollJobs();
}

async function pollJobs() {
  let jobs;
  try {
    jobs = await refreshJobs();
  } catch (_) {
    return;
  }
  const running = jobs.some((j) => j.status === "running");
  const last = jobs.find((j) => j.id === state.lastRunJobId);
  if (last) {
    if (last.status === "running") {
      setRunStatus(`检测任务 ${last.id} 运行中…`, "running");
    } else if (last.status === "cancelled") {
      setRunStatus(`任务 ${last.id} 已取消：过期结果仅进入检测历史`, "cancelled");
      toast(`检测任务 ${last.id} 已取消，迟到的过期数据仅转入检测历史；总览仍以最近确认结论为准`, "warn", 5200);
    } else if (last.status === "completed") {
      setRunStatus(`检测任务 ${last.id} 已完成（${last.summary?.total ?? 0} 条冲突），可在历史中确认为结论`, "done");
      if (last.result && state.viewResult === state.conclusion?.result) {
        state.viewResult = last.result;
        renderOverview();
      }
    }
  }
  if (!running) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function renderAll() {
  renderOverview();
  renderForm();
  renderHistory();
  renderIgnored();
  updateBadges();
}

function updateBadges() {
  const result = currentResult();
  const activeKeys = (result?.conflicts || []).filter((c) => !dispositionOf(c.key).ignoredActive);
  $("#tabBadgeOverview").textContent = String(activeKeys.length);
  $("#tabBadgeHistory").textContent = String(state.jobs.length);
  const ignoredCount = Object.values(state.userState.ignores || {}).filter((r) => !r.restored).length;
  $("#tabBadgeIgnored").textContent = String(ignoredCount);
}

function renderOverview() {
  const result = currentResult();
  renderSummary(result?.summary);
  renderConclusionBar(result);
  const all = result?.conflicts || [];

  const visible = all.filter((c) => {
    const disp = dispositionOf(c.key);
    if (disp.ignoredActive) return false;
    if (state.filter !== "all" && c.kind !== state.filter) return false;
    if (!state.showHidden && c.hidden) return false;
    return true;
  });

  const list = $("#conflictList");
  list.innerHTML = visible.map((c) => conflictCardHTML(c)).join("");
  $("#overviewEmpty").hidden = visible.length !== 0;

  const ignoredActive = all.filter((c) => dispositionOf(c.key).ignoredActive);
  const ignoredBox = $("#ignoredOverview");
  if (ignoredActive.length) {
    ignoredBox.innerHTML = `<h3>已忽略（${ignoredActive.length}）· 理由已记录，可恢复</h3><div class="conflict-list">${ignoredActive.map((c) => conflictCardHTML(c, true)).join("")}</div>`;
  } else {
    ignoredBox.innerHTML = "";
  }

  if (state.locatedKey) {
    const card = list.querySelector(`.conflict-card[data-key="${cssEscape(state.locatedKey)}"]`)
      || ignoredBox.querySelector(`.conflict-card[data-key="${cssEscape(state.locatedKey)}"]`);
    if (card) flashElement(card);
    state.locatedKey = null;
  }
  updateBadges();
}

function cssEscape(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

function flashElement(el) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1700);
}

function renderSummary(summary) {
  const cards = [
    { cls: "kind-total", num: summary?.total ?? 0, label: "矛盾总数（含隐藏分区）", testid: "stat-total" },
    ...KIND_ORDER.map((kind) => ({
      cls: `kind-${kind}`, num: summary?.byKind?.[kind] ?? 0,
      label: `${KIND_META[kind].label}冲突`, testid: `stat-${kind}`,
    })),
    { cls: "kind-hidden", num: summary?.hidden ?? 0, label: "隐藏分区矛盾（仍入总览）", testid: "stat-hidden" },
  ];
  $("#summaryCards").innerHTML = cards.map((c) => `
    <div class="stat-card ${c.cls}" data-testid="${c.testid}">
      <div class="stat-num">${c.num}</div>
      <div class="stat-label">${esc(c.label)}</div>
    </div>`).join("");
}

function renderConclusionBar(result) {
  const bar = $("#conclusionBar");
  const conc = state.conclusion;
  const concTime = conc?.confirmedAt ? fmtTime(conc.confirmedAt) : "";
  const isLive = result && conc?.result && result !== conc.result && state.viewResult !== conc.result;
  const parts = [];
  if (conc) {
    parts.push(`<span data-testid="conclusion-job">当前确认结论：${esc(conc.jobId)}${concTime ? ` · 确认于 ${esc(concTime)}` : ""}</span>`);
    parts.push(`<span>结论冲突 ${conc.result?.summary?.total ?? 0} 条</span>`);
  }
  if (isLive) {
    parts.push(`<span class="live-tag" data-testid="live-recompute">工作区已编辑：正在展示实时重算结果（${result?.summary?.total ?? 0} 条），确认结论仍以最近确认为准</span>`);
  }
  bar.innerHTML = parts.join("");
  bar.style.display = parts.length ? "flex" : "none";
}

function sourceKindLabel(source) {
  if (source.sourceKind === "rule") return "检测规则来源";
  if (source.sourceKind === "attachment") return "附件登记库来源";
  return "字段来源";
}

function sourceCardHTML(source) {
  const absent = source.present === false;
  const hiddenTag = source.hidden ? `<span class="hidden-badge">隐藏分区</span>` : "";
  const attachmentExtra = source.attachment
    ? `<div class="source-meta">${esc(source.attachment.type || "")}${source.attachment.version ? ` · 附件版本 v${source.attachment.version}` : ""}</div>`
    : "";
  return `
    <div class="source" data-side="${esc(source.side)}" data-testid="conflict-source">
      <div class="source-head">
        <span class="side-tag">来源 ${esc(source.side)}</span>
        <span class="source-kind">${esc(sourceKindLabel(source))}</span>
      </div>
      <div class="source-field">${esc(source.fieldLabel || "来源")}
        ${source.sectionTitle ? `<span class="source-meta"> · ${esc(source.sectionTitle)}</span>` : ""}
        ${hiddenTag}
      </div>
      <div class="source-value ${absent ? "source-absent" : ""}" data-testid="source-value">${esc(source.value || "（无值）")}</div>
      ${attachmentExtra}
      ${source.versionLabel ? `<span class="source-version">${esc(source.versionLabel)}</span>` : ""}
    </div>`;
}

function conflictCardHTML(c, ignoredCard = false) {
  const meta = dispositionOf(c.key);
  const kind = KIND_META[c.kind] || { label: c.kind };
  const sevLabel = c.severity === "warning" ? "警告" : "严重";
  const confirmed = meta.confirmation;
  const ignoreRec = meta.ignoreRec;
  const isIgnored = ignoredCard || meta.ignoredActive;
  const actions = [];
  actions.push(`<button type="button" class="btn btn-secondary btn-mini" data-act="locate" data-key="${esc(c.key)}" data-testid="card-locate">定位来源字段</button>`);
  if (confirmed) {
    actions.push(`<button type="button" class="btn btn-ghost btn-mini" data-act="unconfirm" data-key="${esc(c.key)}" data-testid="card-unconfirm">取消人工确认</button>`);
  } else {
    actions.push(`<button type="button" class="btn btn-success btn-mini" data-act="confirm" data-key="${esc(c.key)}" data-testid="card-confirm">人工确认</button>`);
  }
  if (isIgnored) {
    actions.push(`<button type="button" class="btn btn-secondary btn-mini" data-act="restore" data-key="${esc(c.key)}" data-testid="card-restore">恢复冲突</button>`);
  } else {
    actions.push(`<button type="button" class="btn btn-ghost btn-mini" data-act="ignore" data-key="${esc(c.key)}" data-testid="card-ignore">忽略并记录理由</button>`);
  }
  const confirmLine = confirmed
    ? `<div class="confirm-line" data-testid="confirm-line">人工确认于 ${esc(fmtTime(confirmed.at))}${confirmed.note ? ` · 备注：${esc(confirmed.note)}` : ""}</div>`
    : "";
  const ignoreBox = isIgnored && ignoreRec
    ? `<div class="ignore-reason" data-testid="ignore-reason">忽略理由（${esc(fmtTime(ignoreRec.at))}）：${esc(ignoreRec.reason)}</div>`
    : "";
  return `
    <article class="conflict-card severity-${esc(c.severity || "error")} ${isIgnored ? "card-status-ignored" : ""}"
      data-key="${esc(c.key)}" data-kind="${esc(c.kind)}" data-hidden="${c.hidden ? "true" : "false"}" data-testid="conflict-card">
      <div class="card-head">
        <span class="kind-badge">${esc(kind.label)}</span>
        <span class="sev-badge ${c.severity === "warning" ? "sev-warning" : "sev-error"}">${sevLabel}</span>
        ${c.hidden ? `<span class="hidden-badge" data-testid="hidden-badge">隐藏分区</span>` : ""}
        <span class="card-title">${esc(c.title || c.ruleTitle)}</span>
        <span class="card-key">${esc(c.key)}</span>
      </div>
      <p class="card-message" data-testid="conflict-message">${esc(c.message)}</p>
      <div class="sources-title" data-testid="sources-title">双方来源
        <span class="sources-hint">冲突两侧分别来自字段 / 检测规则 / 附件登记库</span>
      </div>
      <div class="sources" data-testid="conflict-sources">${(c.sources || []).map(sourceCardHTML).join("")}</div>
      <div class="card-footer">${actions.join("")}${confirmLine}${ignoreBox}</div>
    </article>`;
}

function findConflictByKey(key) {
  const candidates = [currentResult(), state.conclusion?.result];
  for (const job of state.jobs) {
    if (job.result) candidates.push(job.result);
    if (job.lateResult) candidates.push(job.lateResult);
  }
  for (const r of candidates) {
    const found = (r?.conflicts || []).find((c) => c.key === key);
    if (found) return { conflict: found, result: r };
  }
  return { conflict: null, result: null };
}

function onConflictAction(ev) {
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  const key = btn.dataset.key;
  const act = btn.dataset.act;
  if (act === "locate") locateFieldForConflict(key);
  if (act === "confirm") confirmConflict(key);
  if (act === "unconfirm") unconfirmConflict(key);
  if (act === "ignore") openReasonModal(key);
  if (act === "restore") restoreConflict(key);
}

async function confirmConflict(key) {
  try {
    const data = await api("/api/conflicts/confirm", { method: "POST", body: { key } });
    state.userState = data.state;
    toast(`已对冲突 ${key} 记录人工确认；其他冲突的确认不受影响`, "ok");
    renderOverview();
    renderIgnored();
    updateBadges();
  } catch (err) {
    toast(`人工确认失败：${err.message}`, "error");
  }
}

async function unconfirmConflict(key) {
  try {
    const data = await api("/api/conflicts/unconfirm", { method: "POST", body: { key } });
    state.userState = data.state;
    toast("已取消该条人工确认", "info");
    renderOverview();
    updateBadges();
  } catch (err) {
    toast(`取消确认失败：${err.message}`, "error");
  }
}

async function restoreConflict(key) {
  try {
    const data = await api("/api/conflicts/restore", { method: "POST", body: { key } });
    state.userState = data.state;
    toast(`冲突 ${key} 已恢复，重新进入总览`, "ok");
    renderOverview();
    renderIgnored();
    updateBadges();
  } catch (err) {
    toast(`恢复失败：${err.message}`, "error");
  }
}

function openReasonModal(key) {
  state.pendingIgnoreKey = key;
  const { conflict } = findConflictByKey(key);
  $("#reasonModalContext").textContent = conflict
    ? `将忽略：${conflict.title}（${key}）。理由会与该冲突绑定记录，之后可在「已忽略 · 可恢复」中恢复。`
    : `将忽略冲突：${key}。理由会与该冲突绑定记录，之后可恢复。`;
  const input = $("#reasonInput");
  input.value = "";
  $("#reasonError").textContent = "";
  $("#reasonModal").hidden = false;
  setTimeout(() => input.focus(), 30);
}

function closeReasonModal() {
  $("#reasonModal").hidden = true;
  state.pendingIgnoreKey = null;
}

async function submitReason() {
  const key = state.pendingIgnoreKey;
  const reason = $("#reasonInput").value.trim();
  const errEl = $("#reasonError");
  if (!key) { closeReasonModal(); return; }
  if (!reason) {
    errEl.textContent = "忽略冲突必须填写理由";
    $("#reasonInput").focus();
    return;
  }
  const { conflict } = findConflictByKey(key);
  try {
    const data = await api("/api/conflicts/ignore", {
      method: "POST",
      body: { key, reason, kind: conflict?.kind || "", title: conflict?.title || "" },
    });
    state.userState = data.state;
    closeReasonModal();
    toast("已记录忽略理由；冲突移入「已忽略 · 可恢复」，可随时恢复", "ok", 4600);
    renderOverview();
    renderIgnored();
    updateBadges();
  } catch (err) {
    errEl.textContent = err.message;
  }
}

// 定位冲突卡片（总览）：用于历史中“重新定位取消对象”。
function locateConflictCard(key) {
  switchTab("overview");
  state.locatedKey = key;
  renderOverview();
  if (!document.querySelector(`.conflict-card[data-key="${cssEscape(key)}"]`)) {
    toast(`未在当前总览找到 ${key}，已在检测历史中保留该对象`, "warn");
  } else {
    toast(`已重新定位冲突对象：${key}`, "ok");
  }
}

// 定位来源字段（字段工作区）：展开所在分区（含隐藏分区）并高亮字段行。
function locateFieldForConflict(key) {
  const { conflict } = findConflictByKey(key);
  const fieldId = conflict?.sources?.find((s) => s.fieldId)?.fieldId
    || conflict?.fieldIds?.[0]
    || "";
  switchTab("form");
  renderForm();
  if (!fieldId) {
    toast(`冲突 ${key} 没有可定位的字段`, "warn");
    return;
  }
  const row = $(`.field-row[data-field-id="${cssEscape(fieldId)}"]`);
  if (!row) {
    toast(`未找到字段 ${fieldId}`, "warn");
    return;
  }
  const section = row.closest(".form-section");
  if (section) section.classList.add("flash-field");
  row.classList.add("located");
  flashElement(row);
  setTimeout(() => {
    row.classList.remove("located");
    section?.classList.remove("flash-field");
  }, 1800);
  toast(`已定位来源字段：${fieldId}（${conflict?.sources?.[0]?.fieldLabel || ""}）`, "ok");
}

function fieldKindLabel(kind) {
  return { date: "日期", number: "数值", options: "选项", text: "文本", attachment: "附件引用" }[kind] || kind;
}

function renderForm() {
  const doc = state.doc;
  const host = $("#formSections");
  if (!doc) {
    $("#documentTitle").textContent = "工作区加载中…";
    host.innerHTML = "";
    return;
  }
  $("#documentTitle").textContent = doc.title || "字段工作区";
  host.innerHTML = (doc.sections || []).map(renderSectionHTML).join("");
}

function renderSectionHTML(sec) {
  const fields = (sec.fields || []).map(renderFieldHTML).join("");
  return `
    <section class="form-section ${sec.hidden ? "is-hidden-section" : ""}" data-section-id="${esc(sec.id)}" data-testid="form-section" ${sec.hidden ? 'data-hidden-section="true"' : ""}>
      <div class="section-head">
        <h3>${esc(sec.title)}</h3>
        ${sec.hidden ? `<span class="hidden-badge" data-testid="section-hidden-badge">隐藏分区（仍参与检测与总览）</span>` : ""}
        <span class="source-meta">${(sec.fields || []).length} 个字段</span>
      </div>
      <div class="section-fields">${fields}</div>
    </section>`;
}

function renderFieldHTML(f) {
  let control = "";
  if (f.kind === "date") {
    control = `<input type="date" data-field-input data-field-id="${esc(f.id)}" value="${esc(f.value || "")}" data-testid="field-input" />`;
  } else if (f.kind === "number") {
    control = `<div class="field-control">
      <input type="text" inputmode="decimal" data-field-input data-field-id="${esc(f.id)}" value="${esc(f.value || "")}" placeholder="数值" data-testid="field-input" />
      ${f.unit ? `<span class="field-unit">${esc(f.unit)}</span>` : ""}
    </div>`;
  } else if (f.kind === "options") {
    const opts = (f.options || []).map((o) =>
      `<option value="${esc(o.value)}"${o.value === f.value ? " selected" : ""}>${esc(o.label)}（${esc(o.value)}）</option>`).join("");
    const extra = f.value && !(f.options || []).some((o) => o.value === f.value)
      ? `<option value="${esc(f.value)}" selected>${esc(f.value)}（当前值）</option>` : "";
    control = `<select data-field-input data-field-id="${esc(f.id)}" data-testid="field-input">${opts}${extra}</select>`;
  } else if (f.kind === "attachment") {
    const atts = state.doc?.attachments || [];
    const options = atts.map((a) =>
      `<option value="${esc(a.id)}"${a.id === f.value ? " selected" : ""}>${esc(a.name)}（${esc(a.id)}）</option>`).join("");
    const missing = f.value && !atts.some((a) => a.id === f.value);
    const current = atts.find((a) => a.id === f.value);
    const meta = missing
      ? `<div class="field-attach-meta field-attach-bad" data-testid="field-attach-meta">引用 ${esc(f.value)} 在附件库中不存在</div>`
      : current
        ? `<div class="field-attach-meta" data-testid="field-attach-meta">当前附件：${esc(current.name)} · 允许 ${esc((f.accept || []).join("、") || "不限")}</div>`
        : `<div class="field-attach-meta">未引用附件 · 允许 ${esc((f.accept || []).join("、") || "不限")}</div>`;
    control = `<div class="field-control">
      <select data-field-input data-field-id="${esc(f.id)}" data-testid="field-input">
        <option value="">（未选择）</option>${options}
        ${missing ? `<option value="${esc(f.value)}" selected>${esc(f.value)}（附件库无记录）</option>` : ""}
      </select>
    </div>${meta}`;
  } else {
    control = `<input type="text" data-field-input data-field-id="${esc(f.id)}" value="${esc(f.value || "")}" placeholder="文本" data-testid="field-input" />`;
  }
  return `
    <div class="field-row" data-field-id="${esc(f.id)}" data-testid="field-row">
      <div class="field-label-line">
        <span class="field-label">${esc(f.label)}</span>
        <span class="field-version" data-version-badge data-testid="field-version">字段版本 v${f.version || 1}</span>
        <span class="field-kind-tag">${esc(fieldKindLabel(f.kind))}</span>
        <button type="button" class="btn btn-ghost btn-mini" data-field-act="bump-version" data-field-id="${esc(f.id)}" title="模拟字段版本变化：版本 +1 并触发受影响冲突重算" data-testid="bump-version">版本+1</button>
      </div>
      ${control}
    </div>`;
}

function findField(fieldId) {
  for (const sec of state.doc?.sections || []) {
    const f = (sec.fields || []).find((x) => x.id === fieldId);
    if (f) return { field: f, section: sec };
  }
  return null;
}

function onFieldInput(ev) {
  const input = ev.target.closest("[data-field-input]");
  if (!input || !state.doc) return;
  const found = findField(input.dataset.fieldId);
  if (!found) return;
  found.field.value = input.value;
  scheduleRecompute(350);
}

function onFieldChange(ev) {
  const input = ev.target.closest("[data-field-input]");
  if (!input || !state.doc) return;
  const found = findField(input.dataset.fieldId);
  if (!found) return;
  found.field.value = input.value;
  found.field.version = (found.field.version || 1) + 1;
  const badge = $(`.field-row[data-field-id="${cssEscape(found.field.id)}"] [data-version-badge]`);
  if (badge) badge.textContent = `字段版本 v${found.field.version}`;
  clearTimeout(recomputeTimer);
  recomputeFromDocument();
}

function onFormClick(ev) {
  const btn = ev.target.closest('button[data-field-act="bump-version"]');
  if (!btn) return;
  const found = findField(btn.dataset.fieldId);
  if (!found) return;
  found.field.version = (found.field.version || 1) + 1;
  const badge = $(`.field-row[data-field-id="${cssEscape(found.field.id)}"] [data-version-badge]`);
  if (badge) badge.textContent = `字段版本 v${found.field.version}`;
  toast(`字段「${found.field.label}」版本变化为 v${found.field.version}，受影响冲突已重算`, "info");
  clearTimeout(recomputeTimer);
  recomputeFromDocument();
}

const JOB_STATUS_TEXT = { running: "运行中", completed: "已完成", cancelled: "已取消" };

function renderHistory() {
  renderConclusionCard();
  const host = $("#jobList");
  if (!state.jobs.length) {
    host.innerHTML = `<div class="empty-list">暂无检测任务；点击顶部「开始跨字段矛盾检测」创建任务。</div>`;
    return;
  }
  host.innerHTML = state.jobs.map(jobCardHTML).join("");
}

function renderConclusionCard() {
  const card = $("#conclusionCard");
  const c = state.conclusion;
  if (!c?.result) {
    card.innerHTML = `<h2>最近确认结论</h2><p class="source-meta">尚未确认任何检测结论。</p>`;
    return;
  }
  const s = c.result.summary || {};
  card.innerHTML = `
    <h2>最近确认的跨字段矛盾检测结论</h2>
    <div class="job-meta">
      <span>结论来源任务：<strong>${esc(c.jobId)}</strong></span>
      <span>确认时间：${esc(fmtTime(c.confirmedAt))}</span>
      <span>指纹：${esc(c.result.fingerprint || "")}</span>
      <span>冲突 ${s.total ?? 0} 条（日期 ${s.byKind?.date ?? 0} / 数值 ${s.byKind?.number ?? 0} / 选项 ${s.byKind?.option ?? 0} / 附件 ${s.byKind?.attachment ?? 0}，隐藏 ${s.hidden ?? 0}）</span>
    </div>
    <div class="job-actions">
      <button type="button" class="btn btn-secondary btn-mini" data-conclusion-locate data-testid="conclusion-locate">在总览中定位结论</button>
    </div>`;
  const btn = card.querySelector("[data-conclusion-locate]");
  if (btn) btn.addEventListener("click", () => switchTab("overview"));
}

function jobCardHTML(job) {
  const status = job.status || "running";
  const s = job.summary || job.result?.summary || job.lateResult?.summary || {};
  const counts = `共 ${s.total ?? 0} 条 · 日期 ${s.byKind?.date ?? 0} / 数值 ${s.byKind?.number ?? 0} / 选项 ${s.byKind?.option ?? 0} / 附件 ${s.byKind?.attachment ?? 0} · 隐藏 ${s.hidden ?? 0}`;
  const actions = [];
  if (status === "running") {
    actions.push(`<button type="button" class="btn btn-danger btn-mini" data-job-act="cancel" data-job-id="${esc(job.id)}" data-testid="cancel-job">取消检测</button>`);
  }
  if (status === "completed") {
    if (job.confirmed) {
      actions.push(`<span class="confirm-line" style="width:auto">✓ 已确认为当前结论（${esc(fmtTime(job.confirmedAt))}）</span>`);
    } else {
      actions.push(`<button type="button" class="btn btn-success btn-mini" data-job-act="confirm" data-job-id="${esc(job.id)}" data-testid="confirm-job">确认为结论</button>`);
    }
    actions.push(`<button type="button" class="btn btn-secondary btn-mini" data-job-act="locate" data-job-id="${esc(job.id)}" data-testid="locate-job">定位本次冲突</button>`);
  }
  if (status === "cancelled") {
    actions.push(`<button type="button" class="btn btn-secondary btn-mini" data-job-act="relocate" data-job-id="${esc(job.id)}" data-testid="relocate-cancelled-job">重新定位取消对象</button>`);
    actions.push(`<button type="button" class="btn btn-ghost btn-mini" data-job-act="late" data-job-id="${esc(job.id)}" data-testid="view-late-result">查看过期数据</button>`);
  }
  const lateNote = status === "cancelled" && job.lateResult
    ? `<div class="ignore-reason">迟到结果（${job.lateResult.runId || ""}，${job.lateResult.summary?.total ?? 0} 条）已按过期数据归档，仅保留在本历史中，不影响总览结论。</div>`
    : "";
  return `
    <article class="job-card" data-job-id="${esc(job.id)}" data-job-status="${esc(status)}" data-testid="job-card">
      <div class="job-head">
        <span class="job-id">${esc(job.id)}</span>
        <span class="job-status ${esc(status)}" data-testid="job-status">${JOB_STATUS_TEXT[status] || status}</span>
        ${job.stale ? `<span class="stale-tag" data-testid="job-stale-tag">过期数据 · 仅入历史</span>` : ""}
        ${job.confirmed ? `<span class="kind-badge" style="--kind-color:var(--ok)">已确认结论</span>` : ""}
      </div>
      <div class="job-meta">
        ${job.caseId ? `<span>用例：${esc(job.caseId)}</span>` : ""}
        <span>延迟：${job.delayMs ?? 0}ms</span>
        <span>开始：${esc(fmtTime(job.startedAt))}</span>
        ${job.finishedAt ? `<span>结束：${esc(fmtTime(job.finishedAt))}</span>` : ""}
        <span>指纹：${esc((job.fingerprint || "").slice(0, 12))}</span>
      </div>
      <div class="job-meta"><span>${esc(counts)}</span></div>
      ${lateNote}
      <div class="job-actions">${actions.join("")}</div>
    </article>`;
}

async function onJobAction(ev) {
  const btn = ev.target.closest("button[data-job-act]");
  if (!btn) return;
  const id = btn.dataset.jobId;
  const act = btn.dataset.jobAct;
  if (act === "cancel") await cancelJob(id);
  if (act === "confirm") await confirmJob(id);
  if (act === "relocate") relocateCancelledJob(id);
  if (act === "locate") locateJobConflicts(id);
  if (act === "late") viewLateResult(id);
}

async function cancelJob(id) {
  try {
    await api(`/api/detect/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} });
    toast(`已请求取消任务 ${id}`, "warn");
    await refreshJobs();
    ensureJobPolling();
    setTimeout(pollJobs, 300);
  } catch (err) {
    toast(`取消失败：${err.message}`, "error");
    if (err.status === 409) await refreshJobs();
  }
}

async function confirmJob(id) {
  try {
    const data = await api(`/api/detect/jobs/${encodeURIComponent(id)}/confirm`, { method: "POST", body: {} });
    state.conclusion = data.conclusion;
    state.viewResult = data.conclusion.result;
    await refreshJobs();
    renderOverview();
    renderConclusionCard();
    updateBadges();
    toast(`任务 ${id} 已确认为跨字段矛盾检测的最新结论`, "ok", 4600);
    switchTab("overview");
  } catch (err) {
    toast(`确认结论失败：${err.message}`, "error");
  }
}

function jobTargetKey(job) {
  return job.scope?.locateKey
    || job.scope?.conflictKeys?.[0]
    || job.result?.conflicts?.[0]?.key
    || job.lateResult?.conflicts?.[0]?.key
    || "";
}

function relocateCancelledJob(id) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) { toast(`历史中找不到任务 ${id}`, "error"); return; }
  const key = jobTargetKey(job);
  if (!key) { toast(`取消任务 ${id} 没有可定位的冲突对象`, "warn"); return; }
  locateConflictCard(key);
}

function locateJobConflicts(id) {
  const job = state.jobs.find((j) => j.id === id);
  const key = job ? jobTargetKey(job) : "";
  if (key) locateConflictCard(key);
}

function viewLateResult(id) {
  const job = state.jobs.find((j) => j.id === id);
  if (job?.lateResult) {
    state.viewResult = job.lateResult;
    switchTab("overview");
    toast(`正在查看任务 ${id} 的过期迟到结果（仅历史归档，未改变确认结论）`, "warn", 5200);
  }
}

function renderIgnored() {
  const host = $("#ignoredList");
  const records = Object.values(state.userState.ignores || {})
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!records.length) {
    host.innerHTML = `<div class="empty-list">还没有忽略记录。忽略冲突时必须填写理由，记录会保存在这里并可恢复。</div>`;
    return;
  }
  host.innerHTML = records.map((rec) => {
    const restored = rec.restored;
    return `
      <article class="ignored-card" data-key="${esc(rec.key)}" data-testid="ignored-card" style="${restored ? "opacity:.62" : ""}">
        <div class="ignored-head">
          <span class="job-id">${esc(rec.key)}</span>
          ${restored ? `<span class="job-status completed">已恢复 ${esc(fmtTime(rec.restoredAt))}</span>`
            : `<span class="job-status cancelled">已忽略</span>`}
        </div>
        <div class="ignored-reason" data-testid="ignored-reason">理由：${esc(rec.reason)}</div>
        <div class="ignored-keys">记录时间：${esc(fmtTime(rec.at))}${rec.title ? ` · ${esc(rec.title)}` : ""}</div>
        <div class="job-actions" style="margin-top:10px">
          ${restored ? "" : `<button type="button" class="btn btn-secondary btn-mini" data-ignore-act="restore" data-key="${esc(rec.key)}" data-testid="ignored-restore">恢复冲突到总览</button>`}
          <button type="button" class="btn btn-ghost btn-mini" data-ignore-act="locate" data-key="${esc(rec.key)}">定位冲突</button>
        </div>
      </article>`;
  }).join("");
}

async function onIgnoredTabAction(ev) {
  const btn = ev.target.closest("button[data-ignore-act]");
  if (!btn) return;
  const key = btn.dataset.key;
  if (btn.dataset.ignoreAct === "restore") await restoreConflict(key);
  if (btn.dataset.ignoreAct === "locate") locateConflictCard(key);
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  refreshBootstrap();
});
