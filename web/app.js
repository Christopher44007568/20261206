'use strict';

// 表单批量填充预演台 · 原生 JS（无构建依赖）

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const CLASS_LABEL = {
  overwrite: '将覆盖', skip: '将跳过', conflict: '冲突', dependency: '依赖未决',
};
const KIND_LABEL = {
  reset: '重置', preview: '预演', apply: '应用', cancel: '取消',
  stash: '暂存', 'stash-restore': '恢复暂存', 'stash-discard': '丢弃暂存',
  round: '轮次', delete: '删除', dependency: '依赖', fault: '故障',
};
// 页面首次打开的演示赋值：与种子数据组合可一次呈现四类结论。
const DEFAULT_DRAFT = {
  dept: '华东二区', followStatus: '已联系', owner: '李娜', priority: '高',
};

const state = {
  stage: null,
  fields: [],
  selected: new Set(),
  stashPlan: null,
  preview: null,
  rowUi: new Map(),
  completed: [],
  busy: false,
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function apiGet(path) {
  const res = await fetch(path);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message || `请求失败（${res.status}）`);
  }
  return data;
}

async function apiPost(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || (data && data.ok === false)) {
    throw new Error(data?.message || `请求失败（${res.status}）`);
  }
  return data;
}

let toastTimer = null;
function toast(message, type = 'info') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3600);
}

function setBusy(busy) {
  state.busy = busy;
  $('#previewBtn').disabled = busy;
  $('#applyBtn').disabled = busy;
  $('#nextRoundBtn').disabled = busy;
  $('#resetBtn').disabled = busy;
}

async function refreshStage() {
  const stage = await apiGet('/api/stage');
  state.stage = stage;
  if (state.fields.length === 0) {
    state.fields = stage.fields.map((f) => ({
      ...f,
      enabled: Object.prototype.hasOwnProperty.call(DEFAULT_DRAFT, f.key),
      value: DEFAULT_DRAFT[f.key] ?? '',
    }));
    renderFields();
  }
  if (state.selected.size === 0 && stage.records.length > 0) {
    stage.records.forEach((r) => state.selected.add(r.bizNo));
  }
  renderStage();
  renderRecords();
  renderFaults();
  renderActivity();
  refreshStashPlan();
}

function setHealth(ok) {
  const dot = $('#healthDot');
  dot.classList.toggle('ok', ok);
  dot.classList.toggle('bad', !ok);
  $('#healthText').textContent = ok ? 'Go 数据服务正常' : '服务不可用';
  $('#portTag').textContent = location.port ? `:${location.port}` : '';
}

function renderStage() {
  const s = state.stage;
  if (!s) return;
  $('#roundTag').textContent = `第 ${s.round} 轮`;
  const badge = $('#stageStatus');
  badge.textContent = s.statusName;
  badge.classList.toggle('pending', s.status === 'pending');
  $('#pendingReasons').innerHTML = (s.pendingReasons || [])
    .map((r) => `<li>${esc(r)}</li>`).join('');

  const bar = $('#stashBar');
  if (s.stash) {
    bar.hidden = false;
    $('#stashTitle').textContent = `${s.stash.stashId} · 已暂存当前选择（第 ${s.stash.fromRound} 轮）`;
    $('#stashDetail').textContent =
      `${s.stash.checkedBizNos.length} 条记录 · ${s.stash.fields.length} 个字段草稿 · ${s.stash.savedAt}`;
    const plan = state.stashPlan;
    if (plan) {
      $('#stashMatch').innerHTML =
        `<span class="hit">可匹配 ${plan.matchedBizNos.length} 条</span>` +
        (plan.missingBizNos.length
          ? ` · <span class="miss">未匹配 ${plan.missingBizNos.length} 条：${esc(plan.missingBizNos.join('、'))}</span>`
          : ' · 全部可恢复');
    } else {
      $('#stashMatch').textContent = '正在核对新一轮匹配…';
    }
  } else {
    bar.hidden = true;
    state.stashPlan = null;
  }
}

async function refreshStashPlan() {
  if (!state.stage?.stash) {
    state.stashPlan = null;
    return;
  }
  try {
    const data = await apiPost('/api/stage/restore-stash');
    state.stashPlan = data.plan;
    renderStage();
  } catch (err) {
    state.stashPlan = null;
  }
}

function renderFields() {
  const grid = $('#fieldsGrid');
  grid.innerHTML = state.fields.map((f) => {
    const control = f.type === 'select'
      ? `<select data-role="value" aria-label="${esc(f.label)}赋值" ${f.enabled ? '' : 'disabled'}>
           ${f.options.map((o) => `<option value="${esc(o)}" ${f.value === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}
           ${f.value && !f.options.includes(f.value) ? `<option value="${esc(f.value)}" selected>${esc(f.value)}</option>` : ''}
         </select>`
      : `<input type="text" data-role="value" aria-label="${esc(f.label)}赋值" placeholder="输入统一值，如：张三" value="${esc(f.value)}" ${f.enabled ? '' : 'disabled'}>`;
    return `<div class="field-row ${f.enabled ? 'active' : ''}" data-key="${esc(f.key)}">
      <div class="field-head">
        <label class="field-name">
          <input type="checkbox" data-role="enable" ${f.enabled ? 'checked' : ''}>
          ${esc(f.label)}
          ${f.protected ? '<span class="protect-tag" title="批量赋不同值会判定为冲突，需人工确认">受保护</span>' : ''}
        </label>
      </div>
      ${control}
    </div>`;
  }).join('');
}

function collectDraftFields() {
  return state.fields
    .filter((f) => f.enabled)
    .map((f) => ({ key: f.key, value: (f.value || '').trim() }));
}

function renderRecords() {
  const tbody = $('#recordTbody');
  const records = state.stage?.records || [];
  tbody.innerHTML = records.map((r) => {
    const checked = state.selected.has(r.bizNo);
    const chips = state.fields.map((f) => {
      const v = r.values?.[f.key] ?? '';
      return `<span class="vchip">${esc(f.label)} <b>${esc(v || '空')}</b></span>`;
    }).join('');
    const openDeps = (r.deps || []).filter((d) => !d.resolved);
    let depCell;
    if (openDeps.length > 0) {
      depCell = `<div class="dep-cell">
        ${openDeps.map((d) => `<span class="dep-pill open">${esc(d.label)}</span>
          <button class="link-btn" data-action="resolve-dep" data-biz="${esc(r.bizNo)}" data-dep="${esc(d.id)}">标记依赖已解决</button>`).join('')}
      </div>`;
    } else if ((r.deps || []).length > 0) {
      depCell = '<span class="dep-pill ok">依赖已解决</span>';
    } else {
      depCell = '<span class="hint">无</span>';
    }
    return `<tr data-biz-no="${esc(r.bizNo)}">
      <td class="col-check"><input type="checkbox" data-role="record-check" ${checked ? 'checked' : ''} aria-label="选择 ${esc(r.bizNo)}"></td>
      <td><span class="biz-no">${esc(r.bizNo)}</span></td>
      <td><span class="cust">${esc(r.customer)}<small>第 ${r.round} 轮${r.archived ? ' · 已归档' : ''} · v${r.version}</small></span></td>
      <td><div class="value-chips">${chips}</div></td>
      <td>${depCell}</td>
      <td class="col-op"><button class="link-btn danger" data-action="delete-object" data-biz="${esc(r.bizNo)}" data-cust="${esc(r.customer)}" data-testid="delete-object">删除原始对象</button></td>
    </tr>`;
  }).join('');

  const selectedCount = records.filter((r) => state.selected.has(r.bizNo)).length;
  $('#selectedCount').textContent = `已选 ${selectedCount} / ${records.length} 条`;
  const all = $('#selectAllRecords');
  all.checked = records.length > 0 && selectedCount === records.length;
  all.indeterminate = selectedCount > 0 && selectedCount < records.length;
}

function renderFaults() {
  const sel = $('#faultBizSelect');
  const current = sel.value;
  sel.innerHTML = (state.stage?.records || []).map((r) =>
    `<option value="${esc(r.bizNo)}">${esc(r.bizNo)} · ${esc(r.customer)}</option>`).join('');
  if (current && $$('option', sel).some((o) => o.value === current)) sel.value = current;

  const list = $('#faultList');
  const faults = state.stage?.faults || [];
  list.innerHTML = faults.length
    ? faults.map((f) => `<li>
        <span class="mode-tag">${f.mode === 'fail-once' ? '一次性故障' : '持续故障'}</span>
        <span class="biz-no">${esc(f.bizNo)}</span>
        <button class="btn btn-ghost-sm" data-action="clear-fault" data-biz="${esc(f.bizNo)}">清除</button>
      </li>`).join('')
    : '<li style="background:#f8fafc;border-color:var(--line);color:var(--ink-3)">未注入故障：正常写入</li>';
}

function renderActivity() {
  const list = $('#activityList');
  const items = (state.stage?.activity || []).slice().reverse();
  list.innerHTML = items.map((a) => `<li>
    <span class="at">${esc(a.at.slice(11))}</span>
    <span class="kind kind-${esc(a.kind)}">${esc(KIND_LABEL[a.kind] || a.kind)}</span>
    <span>${esc(a.message)}</span>
  </li>`).join('');
}

function reasonClass(code) {
  if (code === 'protected_conflict' || code === 'invalid_value') return 'r-conflict';
  if (code === 'dependency_unresolved' || code === 'placeholder_not_final') return 'r-dependency';
  if (code === 'will_overwrite') return 'r-overwrite';
  return '';
}

function ensureRowUi(row) {
  let ui = state.rowUi.get(row.rowId);
  if (!ui) {
    ui = { status: 'pending', force: false, include: !!row.defaultOn, result: null };
    state.rowUi.set(row.rowId, ui);
  }
  return ui;
}

function renderPreviewSummary() {
  const c = state.preview?.counts;
  $('#previewSummary').hidden = !c;
  if (!c) return;
  $('#cntOverwrite').textContent = c.overwrite;
  $('#cntSkip').textContent = c.skip;
  $('#cntConflict').textContent = c.conflict;
  $('#cntDependency').textContent = c.dependency;
}

function previewRowsVisible() {
  if (!state.preview) return [];
  return state.preview.rows.filter((r) => {
    const ui = ensureRowUi(r);
    return ui.status === 'pending' || ui.status === 'failed';
  });
}

function renderPreview() {
  renderPreviewSummary();
  const list = $('#previewList');
  const actions = $('#previewActions');
  if (!state.preview) {
    actions.hidden = true;
    list.innerHTML = '<p class="empty-hint">设置共同字段与目标记录后点击“生成预演”。清单按记录展示将覆盖、将跳过、冲突及具体原因。</p>';
    return;
  }
  actions.hidden = false;
  const visible = previewRowsVisible();
  if (visible.length === 0) {
    list.innerHTML = '<p class="empty-hint">预演清单中的记录均已处理完成，可在下方“完成项”查看；如需再次批量填充请重新生成预演。</p>';
  } else {
    list.innerHTML = visible.map((row) => renderPreviewRow(row)).join('');
  }

  const pendingItems = collectApplyItems();
  $('#applyCount').textContent = pendingItems.length ? `（${pendingItems.length} 条）` : '';
  $('#applyBtn').disabled = state.busy || pendingItems.length === 0;

  const failed = state.preview.rows.filter((r) => ensureRowUi(r).status === 'failed');
  const retryBtn = $('#retryAllBtn');
  retryBtn.hidden = failed.length === 0;
  $('#retryCount').textContent = failed.length ? `（${failed.length} 条）` : '';
  retryBtn.disabled = state.busy || failed.length === 0;

  const checkable = visible.filter((r) => ensureRowUi(r).status === 'pending' && r.class !== 'dependency');
  const allBox = $('#applySelectAll');
  const checkedCount = checkable.filter((r) => ensureRowUi(r).include).length;
  allBox.checked = checkable.length > 0 && checkedCount === checkable.length;
  allBox.indeterminate = checkedCount > 0 && checkedCount < checkable.length;
}

function renderPreviewRow(row) {
  const ui = ensureRowUi(row);
  const failed = ui.status === 'failed';
  const includeDisabled = row.class === 'dependency' || (row.class === 'conflict' && !ui.force) || failed;
  const badgeClass = failed ? 'failed' : row.class;
  const badgeText = failed ? '失败 · 待重试' : row.className + (row.class === 'conflict' && ui.force ? ' · 已确认' : '');

  const reasons = (row.reasons || []).map((r) =>
    `<li class="${reasonClass(r.code)}">${esc(r.message)}</li>`).join('');
  const changes = (row.changes || []).map((c) => {
    const cls = c.kind === 'overwrite' || c.kind === 'conflict-forced' ? 'ch-overwrite'
      : c.kind === 'conflict' || c.kind === 'invalid' ? 'ch-conflict' : 'ch-same';
    return `<span class="change-chip ${cls}">${esc(c.label)}：${esc(c.from || '空')}<span class="arrow">→</span>${esc(c.to)}</span>`;
  }).join('');

  let foot = '';
  if (failed && ui.result) {
    foot = `<div class="pv-reasons" style="margin-top:8px"><li class="r-failed">${esc(ui.result.message)}</li></div>
      <div class="pv-foot"><span class="pv-spacer"></span>
      <button class="btn btn-warn btn-row retry-btn" data-action="retry-row" data-row="${esc(row.rowId)}" data-testid="retry-row">单独重试</button></div>`;
  } else if (row.class === 'conflict') {
    foot = `<div class="pv-foot">
      <label class="force-confirm"><input type="checkbox" data-role="force" ${ui.force ? 'checked' : ''}>我已核对，确认覆盖受保护/冲突字段</label>
      <span class="pv-spacer"></span>
      <span class="hint">勾选后该行才可加入应用</span></div>`;
  } else if (row.class === 'dependency') {
    const openDep = (row.deps || []).find((d) => !d.resolved);
    foot = `<div class="pv-foot">
      <span class="hint">依赖未解决前该行不可应用，环节保持待处理；占位数据不会作为最终答案</span>
      ${openDep ? `<button class="btn btn-ghost-sm" data-action="resolve-dep" data-biz="${esc(row.bizNo)}" data-dep="${esc(openDep.id)}">解决依赖</button>` : ''}
    </div>`;
  }

  return `<article class="pv-row ${failed ? 'is-failed' : ''}" data-row-id="${esc(row.rowId)}" data-biz-no="${esc(row.bizNo)}" data-class="${esc(row.class)}">
    <div class="pv-top">
      <label class="pv-include"><input type="checkbox" data-role="include" ${ui.include ? 'checked' : ''} ${includeDisabled ? 'disabled' : ''} aria-label="包含 ${esc(row.bizNo)}"></label>
      <span class="pv-biz">${esc(row.bizNo)}</span>
      <span class="pv-cust">${esc(row.customer)}</span>
      <span class="pv-badge ${badgeClass}" data-testid="row-badge">${esc(badgeText)}</span>
    </div>
    <ul class="pv-reasons">${reasons}</ul>
    ${changes ? `<div class="pv-changes">${changes}</div>` : ''}
    ${foot}
  </article>`;
}

function collectApplyItems() {
  if (!state.preview) return [];
  const items = [];
  for (const row of state.preview.rows) {
    const ui = ensureRowUi(row);
    if (ui.status !== 'pending' || !ui.include) continue;
    if (row.class === 'dependency') continue;
    if (row.class === 'conflict' && !ui.force) continue;
    items.push({ rowId: row.rowId, bizNo: row.bizNo, force: !!ui.force });
  }
  return items;
}

function renderResults() {
  const panel = $('#resultPanel');
  const done = state.completed;
  const failedRows = state.preview
    ? state.preview.rows.filter((r) => ensureRowUi(r).status === 'failed')
    : [];
  $('#resultHint').textContent = done.length || failedRows.length
    ? `完成 ${done.length} · 失败 ${failedRows.length}` : '尚未应用';

  if (done.length === 0 && failedRows.length === 0) {
    panel.innerHTML = '<p class="empty-hint">应用后，成功 / 跳过的记录进入“完成项”；失败项保留在上方预演清单，可单条重试，成功后从清单移除。</p>';
    return;
  }
  const doneItems = done.slice().reverse().map((r) => {
    const kind = r.outcome === 'skipped' ? 'skip' : 'ok';
    const tag = r.outcome === 'skipped' ? '跳过' : '已写入';
    return `<div class="result-item ${kind}">
      <div class="ri-head">
        <span class="ri-biz">${esc(r.bizNo)}</span>
        <span class="pv-badge ${r.outcome === 'skipped' ? 'skipped' : 'applied'}">${tag}</span>
        <span class="ri-msg">${esc(r.message)}</span>
        <span class="ri-time">${esc(r.at.slice(11))}</span>
      </div>
    </div>`;
  }).join('');
  const failedItems = failedRows.map((row) => {
    const ui = ensureRowUi(row);
    return `<div class="result-item" style="border-color:#f0b4b4;background:#fffafa">
      <div class="ri-head">
        <span class="ri-biz">${esc(row.bizNo)}</span>
        <span class="pv-badge failed">失败</span>
        <span class="ri-msg">${esc(ui.result?.message || '应用失败')}</span>
        <button class="btn btn-warn btn-row" data-action="retry-row" data-row="${esc(row.rowId)}">重试</button>
      </div>
    </div>`;
  }).join('');
  panel.innerHTML = `<div class="result-groups">
    ${done.length ? `<div class="result-group-title">完成项（成功 / 跳过）<span class="n">${done.length}</span></div>${doneItems}` : ''}
    ${failedRows.length ? `<div class="result-group-title failed">失败项（保留在预演清单）<span class="n">${failedRows.length}</span></div>${failedItems}` : ''}
  </div>`;
}

function resetPreviewState() {
  state.preview = null;
  state.rowUi.clear();
  state.completed = [];
  renderPreview();
  renderResults();
}

async function onGeneratePreview() {
  const fields = collectDraftFields();
  if (fields.length === 0) {
    toast('请至少勾选一个共同字段', 'error');
    return;
  }
  const empty = fields.find((f) => !f.value);
  if (empty) {
    toast(`字段「${state.fields.find((f) => f.key === empty.key)?.label || empty.key}」的赋值不能为空`, 'error');
    return;
  }
  const bizNos = (state.stage?.records || [])
    .filter((r) => state.selected.has(r.bizNo))
    .map((r) => r.bizNo);
  if (bizNos.length === 0) {
    toast('请至少在记录表中勾选一条业务记录', 'error');
    return;
  }
  setBusy(true);
  try {
    const data = await apiPost('/api/preview', { bizNos, fields });
    state.preview = data.preview;
    state.rowUi.clear();
    state.completed = [];
    state.preview.rows.forEach(ensureRowUi);
    renderPreview();
    renderResults();
    const c = data.preview.counts;
    toast(`预演完成：覆盖 ${c.overwrite} · 跳过 ${c.skip} · 冲突 ${c.conflict} · 依赖未决 ${c.dependency}`);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

function handleBatchResponse(batch) {
  for (const res of batch.results || []) {
    const ui = state.rowUi.get(res.rowId);
    if (!ui) continue;
    ui.result = res;
    if (res.outcome === 'applied') {
      ui.status = 'applied';
      state.completed.push(res);
    } else if (res.outcome === 'skipped') {
      ui.status = 'skipped';
      state.completed.push(res);
    } else {
      ui.status = 'failed';
    }
  }
  if (batch.stage) {
    state.stage = batch.stage;
    renderStage();
    renderRecords();
    renderFaults();
    renderActivity();
  }
  renderPreview();
  renderResults();
  const s = batch.summary;
  if (s.failed > 0) {
    toast(`部分完成：成功 ${s.applied} · 跳过 ${s.skipped} · 失败 ${s.failed}；清单与成功项已保留，可重试失败部分`, 'error');
  } else {
    toast(`批量处理完成：成功 ${s.applied} · 跳过 ${s.skipped}`, 'success');
  }
}

async function onApplySelected() {
  const items = collectApplyItems();
  if (items.length === 0) {
    toast('没有可应用的行：请勾选预演行，冲突行需先确认覆盖', 'error');
    return;
  }
  setBusy(true);
  try {
    const data = await apiPost('/api/batch/apply', { previewId: state.preview.previewId, items });
    handleBatchResponse(data.batch);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function retryRows(rowIds) {
  if (!state.preview) return;
  const items = [];
  for (const row of state.preview.rows) {
    const ui = ensureRowUi(row);
    if (ui.status !== 'failed') continue;
    if (rowIds && !rowIds.includes(row.rowId)) continue;
    items.push({ rowId: row.rowId, bizNo: row.bizNo, force: !!ui.force });
  }
  if (items.length === 0) {
    toast('没有需要重试的失败项');
    return;
  }
  setBusy(true);
  try {
    const data = await apiPost('/api/batch/retry', { previewId: state.preview.previewId, items });
    handleBatchResponse(data.batch);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function onCancelBatch() {
  if (!state.preview) return;
  const doneCount = state.completed.length;
  if (doneCount > 0) {
    const ok = window.confirm(`已有 ${doneCount} 条记录应用成功并写入数据服务，取消不会回滚这些成功项；剩余预演与草稿将作废并恢复选择。确定取消本次批量操作？`);
    if (!ok) return;
  }
  try {
    const data = await apiPost('/api/batch/cancel', { previewId: state.preview.previewId });
    state.selected = new Set(data.cancel.restoredSelection || []);
    state.fields.forEach((f) => {
      f.enabled = Object.prototype.hasOwnProperty.call(DEFAULT_DRAFT, f.key);
      f.value = DEFAULT_DRAFT[f.key] ?? '';
    });
    renderFields();
    resetPreviewState();
    state.stage = data.cancel.stage;
    renderStage();
    renderRecords();
    renderFaults();
    renderActivity();
    refreshStashPlan();
    toast('已取消批量操作：预演清单作废，记录原值与选择已恢复', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function currentSelectionPayload() {
  return {
    checkedBizNos: (state.stage?.records || []).filter((r) => state.selected.has(r.bizNo)).map((r) => r.bizNo),
    fields: collectDraftFields(),
  };
}

async function onStash() {
  try {
    const data = await apiPost('/api/stage/stash', currentSelectionPayload());
    state.stage = data.stage;
    renderStage();
    renderActivity();
    refreshStashPlan();
    toast(`已暂存当前选择：${data.stash.checkedBizNos.length} 条记录、${data.stash.fields.length} 个字段草稿`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onNextRound() {
  setBusy(true);
  try {
    const data = await apiPost('/api/stage/next-round', { selection: currentSelectionPayload() });
    state.stage = data.stage;
    state.selected = new Set();
    state.stashPlan = null;
    resetPreviewState();
    renderStage();
    renderRecords();
    renderFaults();
    renderActivity();
    await refreshStashPlan();
    const m = data.match;
    toast(`第 ${data.stage.round} 轮已进入：按业务编号匹配 ${m.matched.length} 条、新增 ${m.inserted.length} 条；进入前已暂存当前选择`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function onRestoreStash() {
  try {
    const data = await apiPost('/api/stage/restore-stash', { commit: true });
    const plan = data.plan;
    state.stashPlan = plan;
    state.selected = new Set(plan.matchedBizNos);
    const draftMap = new Map((plan.stash.fields || []).map((f) => [f.key, f.value]));
    state.fields.forEach((f) => {
      f.enabled = draftMap.has(f.key);
      f.value = draftMap.get(f.key) ?? '';
    });
    renderFields();
    renderRecords();
    renderStage();
    toast(`已恢复暂存选择：匹配 ${plan.matchedBizNos.length} 条${plan.missingBizNos.length ? `；${plan.missingBizNos.length} 条未匹配（对象已删除或不在新一轮）` : ''}`,
      plan.missingBizNos.length ? 'error' : 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onDiscardStash() {
  const stage = await apiPost('/api/stage/discard-stash', {});
  state.stage = stage.stage;
  state.stashPlan = null;
  renderStage();
  renderActivity();
  toast('已丢弃暂存选择');
}

async function onDeleteObject(bizNo, cust) {
  if (!window.confirm(`确认在表单批环节删除原始对象 ${bizNo}《${cust || ''}》？\n删除后该对象移出本轮环节；当前选择保留，载入新一轮前会先暂存。`)) return;
  try {
    const data = await apiPost('/api/stage/delete-object', { bizNo });
    state.stage = data.stage;
    state.selected.delete(bizNo);
    renderStage();
    renderRecords();
    renderFaults();
    renderActivity();
    toast(`原始对象 ${bizNo} 已删除，当前选择已保留`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onResolveDependency(bizNo, depId) {
  try {
    const data = await apiPost('/api/stage/resolve-dependency', { bizNo, depId });
    state.stage = data.stage;
    renderStage();
    renderRecords();
    renderPreview();
    renderActivity();
    toast(`依赖 ${depId} 已解决，占位数据已替换为真实结论，环节状态重新计算`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onFault(mode) {
  const bizNo = $('#faultBizSelect').value;
  if (!bizNo) {
    toast('请先选择业务编号', 'error');
    return;
  }
  try {
    const data = await apiPost('/api/faults', { bizNo, mode });
    state.stage = data.stage;
    renderFaults();
    renderActivity();
    if (mode === 'fail-once') toast(`已对 ${bizNo} 注入一次写入故障：首次应用该记录会失败，重试即成功`, 'error');
    else if (mode === 'persistent') toast(`已对 ${bizNo} 注入持续故障，需清除后重试`, 'error');
    else toast(`已清除 ${bizNo} 的故障注入`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onReset() {
  if (!window.confirm('重置演示将恢复第一轮种子数据，并清空预演清单、暂存与故障注入。确定？')) return;
  try {
    const data = await apiPost('/api/reset', {});
    state.stage = data.stage;
    state.fields = state.stage.fields.map((f) => ({
      ...f,
      enabled: Object.prototype.hasOwnProperty.call(DEFAULT_DRAFT, f.key),
      value: DEFAULT_DRAFT[f.key] ?? '',
    }));
    state.selected = new Set(state.stage.records.map((r) => r.bizNo));
    state.stashPlan = null;
    resetPreviewState();
    renderFields();
    renderStage();
    renderRecords();
    renderFaults();
    renderActivity();
    toast('演示环境已重置', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function bindEvents() {
  $('#previewBtn').addEventListener('click', onGeneratePreview);
  $('#applyBtn').addEventListener('click', onApplySelected);
  $('#retryAllBtn').addEventListener('click', () => retryRows(null));
  $('#cancelBatchBtn').addEventListener('click', onCancelBatch);
  $('#stashBtn').addEventListener('click', onStash);
  $('#nextRoundBtn').addEventListener('click', onNextRound);
  $('#restoreStashBtn').addEventListener('click', onRestoreStash);
  $('#discardStashBtn').addEventListener('click', onDiscardStash);
  $('#resetBtn').addEventListener('click', onReset);
  $('#armOnceBtn').addEventListener('click', () => onFault('fail-once'));
  $('#armPersistentBtn').addEventListener('click', () => onFault('persistent'));
  $('#clearFaultBtn').addEventListener('click', () => onFault('clear'));
  $('#clearLogBtn').addEventListener('click', () => { $('#activityList').innerHTML = ''; });

  $('#selectAllRecords').addEventListener('change', (e) => {
    const checked = e.target.checked;
    (state.stage?.records || []).forEach((r) => {
      if (checked) state.selected.add(r.bizNo);
      else state.selected.delete(r.bizNo);
    });
    renderRecords();
  });

  $('#applySelectAll').addEventListener('change', (e) => {
    const checked = e.target.checked;
    for (const row of state.preview?.rows || []) {
      const ui = ensureRowUi(row);
      if (ui.status !== 'pending' || row.class === 'dependency') continue;
      if (row.class === 'conflict' && !ui.force) continue;
      ui.include = checked;
    }
    renderPreview();
  });

  $('#fieldsGrid').addEventListener('change', (e) => {
    const rowEl = e.target.closest('.field-row');
    if (!rowEl) return;
    const key = rowEl.dataset.key;
    const field = state.fields.find((f) => f.key === key);
    if (!field) return;
    if (e.target.dataset.role === 'enable') {
      field.enabled = e.target.checked;
      rowEl.classList.toggle('active', field.enabled);
      const valueControl = $('[data-role="value"]', rowEl);
      valueControl.disabled = !field.enabled;
      if (field.enabled && field.type === 'select' && !field.value) {
        field.value = field.options[0] || '';
        valueControl.value = field.value;
      }
    }
  });
  $('#fieldsGrid').addEventListener('input', (e) => {
    if (e.target.dataset.role !== 'value') return;
    const key = e.target.closest('.field-row').dataset.key;
    const field = state.fields.find((f) => f.key === key);
    if (field) field.value = e.target.value;
  });

  $('#recordTbody').addEventListener('change', (e) => {
    if (e.target.dataset.role !== 'record-check') return;
    const bizNo = e.target.closest('tr').dataset.bizNo;
    if (e.target.checked) state.selected.add(bizNo);
    else state.selected.delete(bizNo);
    renderRecords();
  });

  document.addEventListener('click', async (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'delete-object') {
      await onDeleteObject(actionEl.dataset.biz, actionEl.dataset.cust);
    } else if (action === 'resolve-dep') {
      await onResolveDependency(actionEl.dataset.biz, actionEl.dataset.dep);
    } else if (action === 'clear-fault') {
      await onFault('clear');
    } else if (action === 'retry-row') {
      await retryRows([actionEl.dataset.row]);
    }
  });

  $('#previewList').addEventListener('change', (e) => {
    const rowEl = e.target.closest('.pv-row');
    if (!rowEl || !state.preview) return;
    const rowId = rowEl.dataset.rowId;
    const row = state.preview.rows.find((r) => r.rowId === rowId);
    const ui = ensureRowUi(row);
    if (e.target.dataset.role === 'include') {
      ui.include = e.target.checked;
      renderPreview();
    } else if (e.target.dataset.role === 'force') {
      ui.force = e.target.checked;
      if (ui.force && row.class === 'conflict') ui.include = true;
      renderPreview();
    }
  });
}

async function boot() {
  bindEvents();
  try {
    const health = await apiGet('/api/health');
    setHealth(!!health.ok);
  } catch {
    setHealth(false);
  }
  try {
    await refreshStage();
  } catch (err) {
    toast('加载环节数据失败：' + err.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', boot);
