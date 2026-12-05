// 多版本状态对齐器 UI 控制器（DOM 绑定 + 渲染）。
// 所有对齐/合并/回滚逻辑都在 ./aligner.js，本文件只负责取数、状态与视图。
import * as Aligner from "./aligner.js";
import { RULEBOOK as FALLBACK_RULEBOOK, FALLBACK_SAMPLES } from "./fixtures.js";

const $ = (id) => document.getElementById(id);

function resolveApiBase() {
  const forced = new URLSearchParams(location.search).get("api");
  if (forced) return forced.replace(/\/+$/, "");
  if (location.protocol === "file:") return "http://127.0.0.1:18461";
  return "";
}

const API_BASE = resolveApiBase();

const ui = {
  online: false,
  rulebook: FALLBACK_RULEBOOK,
  summaries: FALLBACK_SAMPLES.map((sample) => ({
    id: sample.id, title: sample.title, status: sample.status,
    description: sample.description, divergenceDemo: Boolean(sample.divergenceDemo),
  })),
  current: null,
  report: null,
  pathResult: null,
  comparison: null,
  decisions: { conflicts: {}, deletions: {} },
  customDrafts: {},
  mergeState: "plan",
  activeTab: "added",
  banner: { tone: "idle", html: "尚未执行合并：对齐结果仅为计划，不会修改当前工作区状态。" },
  store: new Aligner.AlignerStore({ schemaVersion: "v1", workspaceId: null, entities: [] }),
};

function esc(value) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

function fmt(value) {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

const CHOICE_LABELS = {
  old: "保留旧值",
  new: "采用新值",
  custom: "自定义",
  drop: "丢弃该字段",
  keep: "保留旧字段",
  "keep-raw": "保留原始值",
};

function choiceLabel(conflict, choice) {
  if (choice === "old" && conflict.category === "migrated-mismatch") return "采用旧侧迁移值";
  return CHOICE_LABELS[choice] ?? choice;
}

const CLASS_LABELS = {
  addition: "新增实体",
  deletion: "删除候选",
  shared: "新旧共有实体",
  conflict: "冲突",
  migratable: "可自动迁移",
  unchanged: "一致字段",
  absent: "该路径无此项",
};

async function fetchJSON(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status} for ${url}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function setService(state, text) {
  const badge = $("service-status");
  badge.dataset.state = state;
  $("service-status-text").textContent = text;
}

function setBanner(tone, html) {
  ui.banner = { tone, html };
  const banner = $("banner");
  banner.className = `banner banner-${tone}`;
  banner.innerHTML = html;
}

function populateSelect(summaries) {
  const select = $("sample-select");
  select.disabled = false;
  select.innerHTML = summaries
    .map((sample) => `<option value="${esc(sample.id)}">${esc(sample.title)}（${esc(sample.id)}）</option>`)
    .join("");
  if (summaries.length > 0) select.value = summaries[0].id;
}

async function refreshServiceAndSamples() {
  setService("connecting", "正在连接 Go mock server…");
  try {
    const health = await fetchJSON(`${API_BASE}/api/health`);
    const list = await fetchJSON(`${API_BASE}/api/samples`);
    ui.online = true;
    ui.summaries = list.samples;
    setService(
      "ok",
      `Go mock server 在线 · ${health.samples} 个固定样例 · 规则书 ${health.rulebookVersion}`,
    );
    populateSelect(list.samples);
    await loadSample(list.samples[0].id);
  } catch (error) {
    ui.online = false;
    setService("offline", `数据服务不可用（${error.message}），已切换为内置固定样例离线模式`);
    ui.rulebook = FALLBACK_RULEBOOK;
    ui.summaries = FALLBACK_SAMPLES.map((sample) => ({
      id: sample.id, title: sample.title, status: sample.status,
      description: sample.description, divergenceDemo: Boolean(sample.divergenceDemo),
    }));
    populateSelect(ui.summaries);
    await loadSample(FALLBACK_SAMPLES[0].id);
  }
}

async function loadSample(sampleId) {
  try {
    if (ui.online) {
      const detail = await fetchJSON(`${API_BASE}/api/samples/${encodeURIComponent(sampleId)}`);
      ui.current = detail.sample;
      ui.rulebook = detail.rulebook;
    } else {
      ui.current = FALLBACK_SAMPLES.find((sample) => sample.id === sampleId) ?? FALLBACK_SAMPLES[0];
      ui.rulebook = FALLBACK_RULEBOOK;
    }
    ui.decisions = { conflicts: {}, deletions: {} };
    ui.customDrafts = {};
    ui.mergeState = "plan";
    ui.store.loadState(ui.current.oldState, { sampleId: ui.current.id });
    const meta = ui.summaries.find((item) => item.id === ui.current.id);
    $("sample-status").textContent = `固定样例 · ${ui.current.status ?? "ready"}${ui.current.divergenceDemo ? " · 含导入/重放分歧" : ""}`;
    runAlignment();
    runComparison();
    renderAll();
    setBanner("idle", `已载入样例 <b>${esc(ui.current.title)}</b>：对齐计划已生成。冲突需要逐字段决策；删除候选默认保留；自动迁移仅执行规则书中的显式规则。`);
  } catch (error) {
    setBanner("error", `样例加载失败：${esc(error.message)}。当前界面与已载入状态不受影响，可重试。`);
  }
}

function runAlignment() {
  ui.report = Aligner.alignStates(ui.current.oldState, ui.current.newState, ui.rulebook, {
    sampleId: ui.current.id,
  });
}

function runComparison() {
  ui.pathResult = Aligner.compareSamplePaths(ui.current, ui.rulebook);
  ui.comparison = ui.pathResult.comparison;
}

function switchTab(tab) {
  ui.activeTab = tab;
  document.querySelectorAll(".tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.tab === tab);
  });
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.classList.toggle("is-hidden", panel.id !== `panel-${tab}`);
  });
}

function renderRulebook() {
  $("rulebook-version").textContent = `（${ui.rulebook.length} 条显式规则）`;
  $("rule-grid").innerHTML = ui.rulebook.map((rule) => {
    const mapText = rule.transform === "map" && rule.map
      ? `<div class="rule-flow">映射：${esc(Object.entries(rule.map).map(([k, v]) => `${k}→${v}`).join("，"))}</div>`
      : "";
    return `<div class="rule-card">
      <div class="rule-id">${esc(rule.id)}</div>
      <div class="rule-flow">${esc(rule.field)} <span class="arrow">—${esc(rule.transform)}→</span> ${esc(rule.targetField)}</div>
      ${mapText}
      <div class="rule-desc">${esc(rule.description ?? "")}</div>
    </div>`;
  }).join("");
}

function renderStateSummary() {
  const state = ui.store.state;
  const schemaClass = state.schemaVersion === "v2" ? "schema-v2" : "schema-v1";
  $("state-summary").innerHTML = `
    <div class="state-stat"><div class="num"><span class="schema-badge ${schemaClass}">${esc(state.schemaVersion ?? "?")}</span></div><div class="label">当前结构版本</div></div>
    <div class="state-stat"><div class="num">${state.entities.length}</div><div class="label">当前实体数（稳定 ID）</div></div>
    <div class="state-stat"><div class="num">${ui.store.conflictRecords.length}</div><div class="label">累计冲突记录（回滚保留）</div></div>
    <div class="state-stat"><div class="num">${ui.store.auditLog.length}</div><div class="label">审计事件</div></div>`;
  $("state-meta").innerHTML = `
    <div>工作区：<code>${esc(state.workspaceId ?? "—")}</code></div>
    <div>${ui.store.canRollback
      ? '<span class="warn-text">● 合并前旧结构快照已保留，可回滚</span>'
      : "○ 尚无已提交合并，无需回滚"}</div>`;
}

function updateCountsAndButtons() {
  const report = ui.report;
  $("count-added").textContent = report?.counts.additions ?? 0;
  $("count-deleted").textContent = report?.counts.deletions ?? 0;
  $("count-conflicts").textContent = report?.counts.conflicts ?? 0;
  $("count-migratable").textContent = report?.counts.migratable ?? 0;
  $("count-cmp").textContent = ui.comparison ? (ui.comparison.consistent ? "一致" : `${ui.comparison.rows.length} 差异`) : "–";
  $("count-records").textContent = ui.store.conflictRecords.length;
  $("btn-apply").disabled = !report || ui.mergeState === "applied";
  $("btn-apply").textContent = ui.mergeState === "applied" ? "✓ 合并已应用" : "应用合并";
  $("btn-rollback").disabled = !ui.store.canRollback;
}

function fieldKv(entity, options = {}) {
  const entries = Object.entries(entity).filter(([key]) => key !== "id" && key !== "kind");
  if (entries.length === 0) return '<div class="empty">（无字段）</div>';
  return `<div class="kv">${entries.map(([key, value]) => `
    <div class="kv-cell">
      <span class="k">${esc(key)}</span>
      <span class="v ${options.valueClass?.(key, value) ?? ""}">${esc(fmt(value))}</span>
    </div>`).join("")}</div>`;
}

function renderAdded() {
  const panel = $("panel-added");
  const items = ui.report.additions;
  if (items.length === 0) {
    panel.innerHTML = `<h2>新增实体</h2><p class="panel-desc">仅存在于新状态、按稳定 ID 判定为新增的实体。</p>
      <div class="empty">没有新增实体</div>`;
    return;
  }
  panel.innerHTML = `<h2>新增实体（${items.length}）</h2>
    <p class="panel-desc">新状态中出现、旧状态没有的稳定实体 ID；合并时整体采用新结构。</p>
    <div class="item-list">${items.map((item) => `
      <article class="item item-add">
        <div class="item-head">
          <span class="entity-id">${esc(item.entityId)}</span>
          <span class="chip chip-add">新增</span>
          ${item.kind ? `<span class="chip chip-scope">${esc(item.kind)}</span>` : ""}
        </div>
        ${fieldKv(item.entity)}
      </article>`).join("")}</div>`;
}

function renderDeleted() {
  const panel = $("panel-deleted");
  const items = ui.report.deletions;
  if (items.length === 0) {
    panel.innerHTML = `<h2>删除候选</h2><p class="panel-desc">旧状态存在、新状态缺失的稳定实体；默认保留，只有显式选择“接受删除”才会移出合并结果。</p>
      <div class="empty">没有删除候选</div>`;
    return;
  }
  panel.innerHTML = `<h2>删除候选（${items.length}）</h2>
    <p class="panel-desc">按稳定 ID 比对，这些实体只在旧状态中出现。安全默认是<b>保留</b>；接受删除后，应用合并时才会移除。</p>
    <div class="item-list">${items.map((item) => {
      const current = ui.decisions.deletions[item.entityId] ?? "keep";
      return `
      <article class="item item-del">
        <div class="item-head">
          <span class="entity-id">${esc(item.entityId)}</span>
          <span class="chip chip-del">删除候选</span>
          ${item.kind ? `<span class="chip chip-scope">${esc(item.kind)}</span>` : ""}
          <div class="spacer"></div>
          <label class="del-decision">处理方式
            <select data-del-eid="${esc(item.entityId)}">
              <option value="keep"${current === "keep" ? " selected" : ""}>保留（默认，仍按规则迁移）</option>
              <option value="delete"${current === "delete" ? " selected" : ""}>接受删除（移出合并状态）</option>
            </select>
          </label>
        </div>
        ${fieldKv(item.entity)}
      </article>`;
    }).join("")}</div>`;
}

function conflictValueCells(conflict) {
  if (conflict.category === "migrated-mismatch") {
    return `<div class="kv">
      <div class="kv-cell"><span class="k">旧值（v1 原始）</span><span class="v val-old">${esc(fmt(conflict.oldValue))}</span></div>
      <div class="kv-cell"><span class="k">规则迁移后</span><span class="v val-mig">${esc(fmt(conflict.migratedOldValue))}</span></div>
      <div class="kv-cell"><span class="k">新状态值（v2）</span><span class="v val-new">${esc(fmt(conflict.newValue))}</span></div>
    </div>`;
  }
  if (conflict.category === "rule-failed") {
    return `<div class="kv">
      <div class="kv-cell"><span class="k">旧值（规则无法处理）</span><span class="v val-old">${esc(fmt(conflict.oldValue))}</span></div>
      ${conflict.newValue !== null && conflict.newValue !== undefined
        ? `<div class="kv-cell"><span class="k">新状态值</span><span class="v val-new">${esc(fmt(conflict.newValue))}</span></div>` : ""}
    </div>`;
  }
  return `<div class="kv">
    <div class="kv-cell"><span class="k">旧状态值</span><span class="v val-old">${esc(fmt(conflict.oldValue))}</span></div>
    <div class="kv-cell"><span class="k">新状态值</span><span class="v val-new">${esc(fmt(conflict.newValue))}</span></div>
  </div>`;
}

function renderConflicts() {
  const panel = $("panel-conflicts");
  const items = ui.report.conflicts;
  if (items.length === 0) {
    panel.innerHTML = `<h2>冲突（0）</h2><p class="panel-desc">无法由显式规则自动裁决的字段分歧。</p>
      <div class="empty">没有冲突：所有共有字段要么完全一致，要么可按显式规则确定性迁移</div>`;
    return;
  }
  panel.innerHTML = `<h2>冲突（${items.length}）</h2>
    <p class="panel-desc">每个冲突都必须显式决策后才能应用合并；未决策时应用会被拦截，当前状态不受影响。</p>
    <div class="item-list">${items.map((conflict) => {
      const decision = ui.decisions.conflicts[conflict.id];
      const selected = decision?.choice ?? "";
      const draft = ui.customDrafts[conflict.id] ?? (decision?.customValue !== undefined ? fmt(decision.customValue) : "");
      return `
      <article class="item item-conflict" data-cid="${esc(conflict.id)}">
        <div class="item-head">
          <span class="entity-id">${esc(conflict.entityId)} · ${esc(conflict.field)}</span>
          <span class="chip chip-conflict">${esc(Aligner.CONFLICT_CATEGORY_LABELS[conflict.category] ?? conflict.category)}</span>
          ${conflict.ruleId ? `<span class="chip chip-rule">${esc(conflict.ruleId)}</span>` : '<span class="chip chip-rule">无规则</span>'}
          ${conflict.entityScope === "old-only" ? '<span class="chip chip-scope">删除候选实体</span>' : ""}
        </div>
        <p class="reason">${esc(conflict.reason)}</p>
        ${conflictValueCells(conflict)}
        <div class="decision-row">
          <span class="dec-label">你的决策：</span>
          <div class="seg" role="group" aria-label="冲突决策">
            ${conflict.options.map((choice) => `
              <button type="button" data-choice="${esc(choice)}" data-cid="${esc(conflict.id)}"
                class="${selected === choice ? "is-selected" : ""}">${esc(choiceLabel(conflict, choice))}</button>`).join("")}
          </div>
          ${selected === "custom"
            ? `<input class="custom-input" data-custom-for="${esc(conflict.id)}" placeholder="输入自定义值（JSON 可解析数字/数组）" value="${esc(draft)}" />`
            : ""}
          <span class="decision-state ${selected ? "" : "pending"}">${selected ? `已选择：${esc(choiceLabel(conflict, selected))}` : "待决策"}</span>
        </div>
      </article>`;
    }).join("")}</div>`;
}

function renderMigratable() {
  const panel = $("panel-migratable");
  const items = ui.report.migratable;
  if (items.length === 0) {
    panel.innerHTML = `<h2>可自动迁移字段（0）</h2><p class="panel-desc">命中显式规则且可确定性变换的字段。</p>
      <div class="empty">没有需要自动迁移的字段</div>`;
    return;
  }
  const byEntity = new Map();
  for (const migration of items) {
    if (!byEntity.has(migration.entityId)) byEntity.set(migration.entityId, []);
    byEntity.get(migration.entityId).push(migration);
  }
  panel.innerHTML = `<h2>可自动迁移字段（${items.length}）</h2>
    <p class="panel-desc">仅依据规则书的显式规则执行；“迁移后 = 新值”的字段在应用合并时自动采用规范结构，旧字段名被替换。</p>
    <div class="item-list">${[...byEntity.entries()].map(([entityId, migrations]) => `
      <article class="item item-mig">
        <div class="item-head">
          <span class="entity-id">${esc(entityId)}</span>
          <span class="chip chip-mig">${migrations.length} 个字段</span>
          ${migrations[0].entityScope === "old-only" ? '<span class="chip chip-scope">旧独有实体（选择保留时迁移）</span>' : '<span class="chip chip-scope">新旧共有</span>'}
        </div>
        <div style="overflow-x:auto">
        <table class="log-table">
          <thead><tr><th>字段映射</th><th>规则</th><th>旧值</th><th>迁移值</th><th>与新状态</th></tr></thead>
          <tbody>${migrations.map((m) => `
            <tr>
              <td class="mono">${esc(m.sourceField)} <span class="arrow">→</span> ${esc(m.targetField)}</td>
              <td><span class="chip chip-rule">${esc(m.ruleId)}</span><div class="muted">${esc(m.transform)}</div></td>
              <td class="val-old mono">${esc(fmt(m.oldValue))}</td>
              <td class="val-mig mono"><b>${esc(fmt(m.migratedValue))}</b></td>
              <td>${m.agrees === true ? '<span class="chip chip-add">一致 ✓</span>'
                : m.agrees === false ? '<span class="chip chip-mig">新侧无此字段，带入</span>'
                : '<span class="muted">旧独有</span>'}</td>
            </tr>`).join("")}
          </tbody>
        </table>
        </div>
      </article>`).join("")}</div>`;
}

function renderAll() {
  renderStateSummary();
  renderRulebook();
  renderAdded();
  renderDeleted();
  renderConflicts();
  renderMigratable();
  renderCompare();
  renderRecords();
  updateCountsAndButtons();
}

function pathSummary(report) {
  return `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px">
    <span class="chip chip-add">新增 ${report.counts.additions}</span>
    <span class="chip chip-del">删除 ${report.counts.deletions}</span>
    <span class="chip chip-conflict">冲突 ${report.counts.conflicts}</span>
    <span class="chip chip-mig">迁移 ${report.counts.migratable}</span>
  </div>
  <div class="muted" style="font-size:12px">
    ${report.additions.map((i) => `新增 <code>${esc(i.entityId)}</code>`).join("<br>")}
    ${report.deletions.map((i) => `删除候选 <code>${esc(i.entityId)}</code>`).join("<br>")}
    ${report.conflicts.map((c) => `冲突 <code>${esc(c.id)}</code>`).join("<br>")}
    ${report.migratable.filter((m, idx, arr) => arr.findIndex((x) => x.entityId === m.entityId) === idx).map((m) => `迁移实体 <code>${esc(m.entityId)}</code>`).join("<br>")}
  </div>`;
}

function diffSideCard(side, kind) {
  if (side.classification === "absent") return `<div class="diff-card ${kind}"><span class="side-tag">${kind === "import" ? "导入路径" : "重放路径"}</span>${esc(CLASS_LABELS.absent)}</div>`;
  const label = CLASS_LABELS[side.classification] ?? side.classification;
  let detail = "";
  if (side.classification === "conflict") {
    detail = `<div>${esc(Aligner.CONFLICT_CATEGORY_LABELS[side.category] ?? side.category)}</div>
      <div class="mono" style="margin-top:3px">迁移/旧值：${esc(fmt(side.migratedOldValue ?? side.oldValue))}</div>
      <div class="mono">新值：${esc(fmt(side.newValue))}</div>`;
  } else if (side.classification === "migratable") {
    detail = `<div class="mono" style="margin-top:3px">迁移值：${esc(fmt(side.migratedValue))} ${side.agrees ? "（与新值一致 ✓）" : ""}</div>`;
  } else if (side.classification === "addition") {
    detail = `<div class="mono" style="margin-top:3px">实体 ${esc(side.entity?.id ?? "")} 整体来自新状态</div>`;
  } else if (side.classification === "deletion") {
    detail = `<div class="mono" style="margin-top:3px">实体 ${esc(side.entity?.id ?? "")} 仅旧状态存在</div>`;
  } else if (side.classification === "shared") {
    detail = `<div class="mono" style="margin-top:3px">实体在该路径重建的旧状态中存在，已逐字段对齐</div>`;
  }
  return `<div class="diff-card ${kind}"><span class="side-tag">${kind === "import" ? "导入路径结果" : "重放路径结果"} · ${esc(label)}</span>${detail}</div>`;
}

function renderCompare() {
  const panel = $("panel-compare");
  if (!ui.pathResult) {
    panel.innerHTML = `<h2>导入 vs 重放并列对比</h2><div class="empty">点击“导入 vs 重放并列对比”生成两条重建路径的结果对比。</div>`;
    return;
  }
  const { importReport, replayReport, comparison } = ui.pathResult;
  const verdict = comparison.consistent
    ? `<div class="cmp-verdict same">✓ 两处结果一致：导入包与重放日志重建出的旧状态对同一新状态的对齐结论完全相同（${importReport.counts.migratable} 个迁移字段、${importReport.counts.conflicts} 个冲突）。</div>`
    : `<div class="cmp-verdict diff">⚠ 两处结果不一致：发现 ${comparison.rows.length} 个实体/字段结论分歧，下方并列展示两侧结果与可解释原因。</div>`;
  const rowsHtml = comparison.rows.map((row) => `
    <article class="diff-row">
      <div class="diff-key">${esc(row.key)}${row.level === "entity" ? "（实体级）" : "（字段级）"}</div>
      <div class="diff-side">${diffSideCard(row.import, "import")}${diffSideCard(row.replay, "replay")}</div>
      <ul class="reason-list">${row.reasons.map((reason) => `
        <li><span class="reason-code">${esc(reason.code)}</span>${esc(reason.text)}</li>`).join("")}</ul>
    </article>`).join("");
  panel.innerHTML = `<h2>导入 / 重放多版本旧数据 · 并列对比</h2>
    <p class="panel-desc">同一份对齐模块旧数据分别经“导入 export 包”和“重放事件日志”重建，再对齐同一新状态；结论不一致时在此并列展示原因。</p>
    ${verdict}
    ${rowsHtml}
    <div class="compare-grid">
      <div class="compare-col import"><h3>导入路径（${esc(ui.current.importBundle?.exporterVersion ?? "?")} 导出包）</h3><div class="col-body">${pathSummary(importReport)}</div></div>
      <div class="compare-col replay"><h3>重放路径（${ui.current.replayLog?.length ?? 0} 个事件）</h3><div class="col-body">${pathSummary(replayReport)}</div></div>
    </div>`;
}

function renderRecords() {
  const panel = $("panel-records");
  const records = [...ui.store.conflictRecords].reverse();
  if (records.length === 0) {
    panel.innerHTML = `<h2>冲突记录</h2>
      <p class="log-note">冲突解决记录只追加保存；执行“回滚到旧结构”会恢复合并前状态，但不会清除这里的记录。</p>
      <div class="log-empty">暂无冲突记录——应用一次包含冲突决策的合并后，记录会出现在这里。</div>`;
    return;
  }
  panel.innerHTML = `<h2>冲突记录（${records.length}）</h2>
    <p class="log-note">只追加审计链：每次成功合并为每个已决策冲突写入一条记录；回滚只恢复旧结构并标记记录，不删除记录。</p>
    <div style="overflow-x:auto"><table class="log-table">
      <thead><tr><th>记录</th><th>时间(UTC)</th><th>合并</th><th>实体 / 字段</th><th>类别</th><th>决策 / 最终值</th><th>状态</th></tr></thead>
      <tbody>${records.map((r) => `
        <tr class="${r.rolledBack ? "rolled" : ""}">
          <td class="mono">${esc(r.recordId)}</td>
          <td class="mono">${esc(r.at)}</td>
          <td class="mono">${esc(r.mergeId)}<br><span class="muted">${esc(r.sampleId ?? "")}</span></td>
          <td class="mono">${esc(r.entityId)}<br>${esc(r.field)}</td>
          <td>${esc(Aligner.CONFLICT_CATEGORY_LABELS[r.category] ?? r.category)}</td>
          <td>${esc(r.resolution)}<br><span class="mono">${esc(fmt(r.resolvedValue))}</span></td>
          <td>${r.rolledBack ? '<span class="chip chip-del">随回滚恢复旧结构</span>' : '<span class="chip chip-add">已提交</span>'}</td>
        </tr>`).join("")}
      </tbody></table></div>`;
}

function collectDecisions() {
  const decisions = { conflicts: {}, deletions: { ...ui.decisions.deletions } };
  for (const [cid, decision] of Object.entries(ui.decisions.conflicts)) {
    if (decision.choice === "custom") {
      const draft = ui.customDrafts[cid];
      decisions.conflicts[cid] = {
        choice: "custom",
        customValue: draft !== undefined ? Aligner.parseCustomInput(draft) : decision.customValue,
      };
    } else {
      decisions.conflicts[cid] = { choice: decision.choice };
    }
  }
  return decisions;
}

function onApply() {
  if (!ui.report || ui.mergeState === "applied") return;
  const decisions = collectDecisions();
  const injectFailure = $("inject-failure").checked;
  const result = ui.store.apply({
    sampleId: ui.current.id,
    oldState: ui.current.oldState,
    newState: ui.current.newState,
    report: ui.report,
    decisions,
    injectCommitFailure: injectFailure,
  });
  if (result.ok) {
    ui.mergeState = "applied";
    setBanner("ok",
      `合并已提交（<b>${esc(result.mergeId)}</b>）：当前工作区已切换为完整 v2 结构，共 <b>${result.counts.entities}</b> 个稳定实体；解决冲突 ${result.counts.conflictsResolved} 项，接受删除 ${result.counts.deletionsAccepted} 个，自动迁移字段按显式规则落实。冲突记录已追加；如需撤销可“回滚到旧结构”，冲突记录会保留。`);
  } else {
    ui.mergeState = "plan";
    const detail = result.code === "unresolved-conflicts"
      ? `未决策冲突：${(result.details.missing ?? []).map(esc).join("、")}。`
      : `失败阶段 ${result.phase} / 错误码 ${result.code}。`;
    setBanner("error",
      `合并失败，<b>当前状态保持可操作，未停留在半迁移结构</b>。${detail}${esc(result.message)}`);
  }
  renderStateSummary();
  renderRecords();
  renderConflicts();
  updateCountsAndButtons();
}

function onRollback() {
  const result = ui.store.rollback();
  if (!result.ok) {
    setBanner("warn", `回滚未执行：${esc(result.message)}`);
    return;
  }
  ui.mergeState = "plan";
  setBanner("warn",
    `已回滚到合并前的 <b>${esc(result.restoredSchema)}</b> 旧结构：当前状态恢复为迁移前快照，可继续编辑或重新应用；<b>${result.conflictRecordsPreserved}</b> 条冲突记录完整保留在“冲突记录”页签。`);
  renderAll();
}

function bindEvents() {
  $("sample-select").addEventListener("change", (event) => {
    loadSample(event.target.value);
  });
  $("btn-reload").addEventListener("click", () => refreshServiceAndSamples());
  $("btn-align").addEventListener("click", () => {
    runAlignment();
    ui.mergeState = "plan";
    renderAll();
    setBanner("idle", "已按当前样例与规则书重新计算对齐计划；决策已重置为待决策状态。");
  });
  $("btn-compare").addEventListener("click", () => {
    runComparison();
    renderCompare();
    updateCountsAndButtons();
    switchTab("compare");
  });
  $("btn-apply").addEventListener("click", onApply);
  $("btn-rollback").addEventListener("click", onRollback);
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  });

  $("panel-conflicts").addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-choice]");
    if (!button) return;
    const cid = button.dataset.cid;
    const choice = button.dataset.choice;
    ui.decisions.conflicts[cid] = { choice };
    if (choice === "custom" && ui.customDrafts[cid] === undefined) ui.customDrafts[cid] = "";
    ui.mergeState = "plan";
    renderConflicts();
    updateCountsAndButtons();
  });
  $("panel-conflicts").addEventListener("input", (event) => {
    const input = event.target.closest?.("[data-custom-for]");
    if (!input) return;
    ui.customDrafts[input.dataset.customFor] = input.value;
    const cid = input.dataset.customFor;
    ui.decisions.conflicts[cid] = { choice: "custom", customValue: Aligner.parseCustomInput(input.value) };
    ui.mergeState = "plan";
    updateCountsAndButtons();
  });
  $("panel-deleted").addEventListener("change", (event) => {
    const select = event.target.closest?.("[data-del-eid]");
    if (!select) return;
    ui.decisions.deletions[select.dataset.delEid] = select.value;
    ui.mergeState = "plan";
    updateCountsAndButtons();
  });
}

function init() {
  bindEvents();
  renderRulebook();
  switchTab("added");
  refreshServiceAndSamples();
}

if (typeof document !== "undefined" && typeof document.getElementById === "function") {
  init();
}

export { init as startAlignerApp, ui };
