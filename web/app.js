/* 批量编辑事务控制 · 原生 JS 前端（无构建、无第三方依赖）。
 * 两个视图（记录表格 / 事务流程）共享同一份服务端事务状态；
 * 所有暂存修改都通过 /api/stage/sync-views 或 /drafts 提交，
 * 每条暂存都携带 owner_type=record 与 owner_id（所属对象）。 */
'use strict';

const FIELD_LABELS = {
  status: '记录状态', priority: '优先级', owner: '负责人', channel: '渠道', note: '备注',
};
const OPTION_LABELS = {
  status: { active: '进行中', suspended: '已暂停', closed: '已关闭' },
  channel: { online: '线上', offline: '线下', partner: '合作方' },
};
const PHASE_LABELS = {
  selecting: '选择目标 / 暂存修改',
  awaiting_fix: '部分失败 · 修正失败项',
  ready: '校验通过 · 待提交',
  committing: '提交中',
  commit_failed: '提交失败 · 已回滚',
  committed: '已提交',
  cancelled: '已取消 · 已恢复',
};

const state = {
  stage: null,
  scenarios: [],
  scenarioKey: 'standard',
  task: null,
  vm: null,
  selected: new Set(),
  onlyFailed: false,
  busy: false,
  lastIdemKey: null,
  lastCommit: null,
  commitError: null,
  restoreInfo: null,
};

class ApiError extends Error {
  constructor(code, message, data, status) {
    super(message);
    this.code = code;
    this.data = data || null;
    this.status = status || 0;
  }
}

async function api(method, path, body, headers) {
  const opts = { method, headers: Object.assign({ Accept: 'application/json' }, headers || {}) };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (cause) {
    throw new ApiError('network_error', '无法连接 Go 联调后端：' + cause.message, null, 0);
  }
  const text = await res.text();
  let env = null;
  if (text) { try { env = JSON.parse(text); } catch (_) { env = null; } }
  if (!res.ok || (env && env.ok === false)) {
    throw new ApiError(
      (env && env.code) || 'http_error',
      (env && env.message) || ('请求失败（HTTP ' + res.status + '）'),
      env ? env.data : null,
      res.status,
    );
  }
  return env;
}

const apiGet = (path) => api('GET', path);
const apiPost = (path, body, headers) => api('POST', path, body || {}, headers);

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fieldDisplay(key, value) {
  if (OPTION_LABELS[key] && OPTION_LABELS[key][value]) return OPTION_LABELS[key][value];
  if (key === 'owner' && state.stage && state.stage.user_names && state.stage.user_names[value]) {
    return state.stage.user_names[value];
  }
  return value;
}

function toast(message, type) {
  const box = document.getElementById('toasts');
  const node = document.createElement('div');
  node.className = 'toast ' + (type || '');
  node.textContent = message;
  box.appendChild(node);
  setTimeout(() => { node.style.opacity = '0'; node.style.transition = 'opacity .3s'; }, 3600);
  setTimeout(() => node.remove(), 4100);
}

function openModal(title, bodyHTML, actions) {
  const backdrop = document.getElementById('modalBackdrop');
  const box = document.getElementById('modalBox');
  box.innerHTML = '<h3>' + esc(title) + '</h3><div class="modal-body">' + bodyHTML + '</div>'
    + '<div class="modal-actions" id="modalActions"></div>';
  const actionsBox = document.getElementById('modalActions');
  (actions || [{ label: '知道了', kind: 'primary' }]).forEach((act) => {
    const btn = document.createElement('button');
    btn.className = 'btn ' + (act.kind || '');
    btn.textContent = act.label;
    btn.addEventListener('click', () => {
      backdrop.hidden = true;
      if (typeof act.onClick === 'function') act.onClick();
    });
    actionsBox.appendChild(btn);
  });
  backdrop.hidden = false;
}

function confirmModal(title, message) {
  return new Promise((resolve) => {
    openModal(title, '<p>' + esc(message) + '</p>', [
      { label: '取消', kind: '', onClick: () => resolve(false) },
      { label: '确认', kind: 'danger', onClick: () => resolve(true) },
    ]);
  });
}

function setHealth(ok, text) {
  const dot = document.getElementById('healthDot');
  dot.classList.toggle('ok', !!ok);
  dot.classList.toggle('bad', ok === false);
  document.getElementById('healthText').textContent = text || (ok ? '后端已连接' : '后端未连接');
}

function setBusy(busy) {
  state.busy = busy;
  document.querySelectorAll('[data-action]').forEach((btn) => {
    if (btn.dataset.always !== '1') btn.disabled = busy;
  });
}

function renderScenarioSelect() {
  const select = document.getElementById('scenarioSelect');
  select.innerHTML = state.scenarios.map((s) =>
    '<option value="' + esc(s.key) + '"' + (s.key === state.scenarioKey ? ' selected' : '') + '>'
    + esc(s.name) + '</option>').join('');
  select.title = (state.scenarios.find((s) => s.key === state.scenarioKey) || {}).description || '';
}

const SCRIPT_STEPS = [
  '<b>勾选目标并编辑：</b>表格中勾选记录、直接修改字段；每次暂存都记录所属对象（owner_id）。',
  '<b>生成校验并预演：</b>后端先校验全部目标，逐条输出字段级 原值→新值，此步不写库。',
  '<b>部分失败修正：</b>失败项进入修正清单，只改失败项后重新校验，任务号始终不变。',
  '<b>原子提交：</b>Go 后端在单个事务内写入全部目标；任一失败整批回滚，不留部分结果。',
  '<b>幂等与取消：</b>重复提交/相同幂等键只返回同一批次；取消恢复原选择与原记录值。',
  '<b>切换场景：</b>顶部可切换提交回滚、版本冲突、旧数据导入重放等联调场景。',
];

function renderScriptList() {
  document.getElementById('scriptList').innerHTML = SCRIPT_STEPS.map((s) => '<li>' + s + '</li>').join('');
}

async function refreshStage() {
  const env = await apiGet('/api/stage');
  state.stage = env.data;
  state.scenarioKey = state.stage.scenario;
  document.getElementById('contractBadge').textContent = state.stage.protocol || 'batch-tx/1.0';
  renderScenarioSelect();
}

async function loadViews() {
  if (!state.task) return null;
  const env = await apiGet('/api/stage/views?task_id=' + encodeURIComponent(state.task.TaskID || state.task.task_id));
  state.vm = env.data;
  state.task = env.data.task;
  return state.vm;
}

function taskID() {
  return state.task ? (state.task.TaskID || state.task.task_id) : null;
}

function bindStaticEvents() {
  document.getElementById('scenarioSelect').addEventListener('change', (e) => {
    withBusy(() => switchScenario(e.target.value));
  });
  document.getElementById('resetBtn').addEventListener('click', () => withBusy(resetEnvironment));
  document.getElementById('demoEditsBtn').addEventListener('click', () => withBusy(fillDemoEdits));
  document.getElementById('importLegacyBtn').addEventListener('click', () => withBusy(importLegacySample));
  document.getElementById('replayArchiveBtn').addEventListener('click', () => withBusy(replayArchive));
  document.querySelectorAll('.view-toggle button').forEach((btn) => {
    btn.addEventListener('click', () => setLayoutMode(btn.dataset.mode));
  });
  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') document.getElementById('modalBackdrop').hidden = true;
  });
}

function setLayoutMode(mode) {
  document.getElementById('layout').className = 'layout mode-' + mode;
  document.querySelectorAll('.view-toggle button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
}

async function init() {
  bindStaticEvents();
  renderScriptList();
  try {
    const [stageEnv, scEnv] = await Promise.all([apiGet('/api/stage'), apiGet('/api/scenarios')]);
    state.stage = stageEnv.data;
    state.scenarios = scEnv.data.scenarios || [];
    state.scenarioKey = state.stage.scenario;
    state.selected = new Set(state.stage.records.map((r) => r.biz_no));
    document.getElementById('contractBadge').textContent = state.stage.protocol || 'batch-tx/1.0';
    renderScenarioSelect();
    renderAll();
    setHealth(true, '后端已连接 · 场景：' + (state.scenarios.find((s) => s.key === state.scenarioKey)?.name || state.scenarioKey));
  } catch (err) {
    setHealth(false, '后端未连接');
    toast(err.message || '初始化失败', 'err');
    renderAll();
  }
}

document.addEventListener('DOMContentLoaded', init);

const FALLBACK_STEPS = [
  { key: 'select', label: '选择目标', state: 'pending', detail: '勾选记录并修改字段' },
  { key: 'validate', label: '逐项校验 · 预演', state: 'pending', detail: '先校验全部目标，不写库' },
  { key: 'fix', label: '部分失败 · 修正继续', state: 'pending', detail: '失败项保留在原事务' },
  { key: 'commit', label: '原子提交', state: 'pending', detail: '整批成败，唯一批次' },
  { key: 'cancel', label: '取消并恢复', state: 'pending', detail: '恢复原选择与原值' },
];

function currentSteps() {
  if (state.vm && state.vm.flow_view && state.vm.flow_view.steps) return state.vm.flow_view.steps;
  if (state.task && state.task.report) {
    // 极端情况下 vm 未加载时的兜底。
    return FALLBACK_STEPS.map((s) => {
      if (s.key === 'validate') return Object.assign({}, s, { state: state.task.report.all_valid ? 'done' : 'failed' });
      if (s.key === 'commit' && state.task.phase === 'committed') return Object.assign({}, s, { state: 'done' });
      if (s.key === 'cancel' && state.task.phase === 'cancelled') return Object.assign({}, s, { state: 'done' });
      return s;
    });
  }
  return FALLBACK_STEPS;
}

function renderStepper() {
  const steps = currentSteps();
  document.getElementById('stepper').innerHTML = steps.map((s, i) => {
    const icon = s.state === 'done' ? '✓' : (i + 1);
    return '<div class="step" data-state="' + esc(s.state) + '">'
      + '<span class="step-dot">' + icon + '</span>'
      + '<span class="step-body"><span class="step-title">' + esc(s.label) + '</span>'
      + '<span class="step-detail">' + esc(s.detail || '') + '</span></span></div>';
  }).join('');
}

function canCommitNow() {
  const t = state.task;
  const r = t && t.report;
  if (!t || !r || !r.all_valid || r.stale) return false;
  return t.phase === 'ready' || t.phase === 'commit_failed';
}

function taskActive() {
  const p = state.task && state.task.phase;
  return p && p !== 'committed' && p !== 'cancelled';
}

function renderToolbar() {
  const records = state.stage ? state.stage.records : [];
  const report = state.task && state.task.report;
  const invalid = report ? report.invalid_count : 0;
  const committed = state.task && state.task.phase === 'committed';
  const btn = (action, label, cls, disabled, extra) =>
    '<button type="button" class="btn ' + (cls || 'sm') + '" data-action="' + action + '"'
    + (disabled ? ' disabled' : '') + (extra ? ' ' + extra : '') + '>' + label + '</button>';
  const html =
    '<span class="selection-count">已选 <b>' + state.selected.size + '</b> / ' + records.length + ' 条目标</span>'
    + btn('select-all', '全选', 'sm')
    + btn('select-none', '清空', 'sm')
    + (invalid > 0 ? btn('filter-failed', (state.onlyFailed ? '显示全部项' : '仅看失败项 (' + invalid + ')'), 'sm ' + (state.onlyFailed ? 'primary' : '')) : '')
    + '<span class="spacer"></span>'
    + (committed ? btn('replay-duplicate', '重复提交演练（同幂等键）', 'sm', false, 'data-always="1"') : '')
    + btn('validate', '生成校验并预演', 'primary', state.busy)
    + btn('commit', '提交事务（原子）', 'success', state.busy || !canCommitNow())
    + btn('cancel', '取消事务并恢复', 'danger', state.busy || !taskActive());
  document.getElementById('tableToolbar').innerHTML = html;
}

function tableRowModelMap() {
  const map = new Map();
  if (state.vm && state.vm.table_view) {
    for (const row of state.vm.table_view.records) map.set(row.record.biz_no, row);
  }
  return map;
}

function validationOf(bizNo) {
  const r = state.task && state.task.report;
  if (!r) return null;
  return r.items.find((it) => it.biz_no === bizNo) || null;
}

function renderTable() {
  if (!state.stage) {
    document.getElementById('recordHead').innerHTML = '';
    document.getElementById('recordBody').innerHTML = '<tr><td colspan="8"><div class="empty-hint">后端加载中…</div></td></tr>';
    return;
  }
  const fields = state.stage.fields || [];
  const head = '<th style="width:36px"><input type="checkbox" id="selectAllBox" '
    + (state.selected.size === state.stage.records.length ? 'checked' : '') + ' aria-label="全选" /></th>'
    + '<th>记录</th>'
    + fields.map((f) => '<th>' + esc(f.label) + (f.required ? ' *' : '') + '</th>').join('')
    + '<th>校验 / 预演</th>';
  document.getElementById('recordHead').innerHTML = '<tr>' + head + '</tr>';

  const rowMap = tableRowModelMap();
  const committedItems = new Set();
  if (state.task && state.task.commit) {
    for (const it of state.task.commit.items) committedItems.add(it.biz_no);
  }

  const rows = state.stage.records.map((r) => {
    const biz = r.biz_no;
    const rowModel = rowMap.get(biz);
    const iv = validationOf(biz);
    const selected = state.selected.has(biz);
    const rowClasses = [];
    if (iv && !iv.valid) rowClasses.push('row-invalid');
    if (iv && iv.fixed_this_round) rowClasses.push('row-fixed');
    if (committedItems.has(biz)) rowClasses.push('row-committed');
    if (state.onlyFailed && iv && iv.valid) return '';

    const cells = fields.map((f) => {
      const draft = rowModel && rowModel.draft_changes ? rowModel.draft_changes[f.key] : undefined;
      const itemChanges = state.task && state.task.items && state.task.items[biz] ? state.task.items[biz].changes : {};
      const value = draft !== undefined ? draft : (itemChanges[f.key] !== undefined ? itemChanges[f.key] : (r.fields[f.key] || ''));
      const issues = iv ? iv.issues.filter((i) => i.field === f.key) : [];
      const invalidCls = issues.length ? ' invalid' : '';
      let editor;
      if (f.type === 'select') {
        editor = '<select data-biz="' + esc(biz) + '" data-field="' + esc(f.key) + '" class="' + invalidCls.trim() + '" aria-label="' + esc(f.label) + '">'
          + f.options.map((opt) => '<option value="' + esc(opt) + '"' + (opt === value ? ' selected' : '') + '>'
          + esc(fieldDisplay(f.key, opt)) + '</option>').join('') + '</select>';
      } else {
        const max = f.max_length ? ' maxlength="' + f.max_length + '"' : '';
        editor = '<input type="text" data-biz="' + esc(biz) + '" data-field="' + esc(f.key) + '"'
          + ' value="' + esc(value) + '"' + max + ' class="' + invalidCls.trim() + '" aria-label="' + esc(f.label) + '" />';
      }
      const errs = issues.map((i) => '<div class="cell-error">' + esc(i.message) + '</div>').join('');
      return '<td>' + editor + errs + '</td>';
    }).join('');

    let statusCell = '';
    if (iv) {
      const badge = iv.valid
        ? '<span class="badge ok">✓ 通过</span>'
        : '<span class="badge bad">✕ ' + iv.issues.length + ' 个问题</span>';
      const drift = iv.version_drift ? '<br><span class="badge warn">版本冲突 v' + iv.base_version + '→v' + iv.current_version + '</span>' : '';
      const chips = (iv.changes || []).map((c) =>
        '<span class="chip">' + esc(c.label) + ' <b>' + esc(c.from) + '</b> → <b>' + esc(c.to) + '</b></span>').join('');
      const draftChips = !iv.changes || iv.changes.length === 0 ? Object.keys((rowModel && rowModel.draft_changes) || {}).map((k) =>
        '<span class="chip">' + esc(FIELD_LABELS[k] || k) + ': <b>' + esc(fieldDisplay(k, (rowModel.draft_changes || {})[k])) + '</b></span>').join('') : '';
      statusCell = '<td>' + badge + drift + '<div class="change-chips">' + chips + draftChips + '</div></td>';
    } else {
      const hasDraft = rowModel && rowModel.has_draft;
      statusCell = '<td>' + (hasDraft ? '<span class="badge warn">已暂存</span>' : '<span class="badge wait">待校验</span>') + '</td>';
    }

    return '<tr class="' + rowClasses.join(' ') + '" data-biz="' + esc(biz) + '">'
      + '<td><input type="checkbox" data-act="toggle-select" data-biz="' + esc(biz) + '"' + (selected ? ' checked' : '') + ' aria-label="选择 ' + esc(r.name) + '" /></td>'
      + '<td><div class="rec-name">' + esc(r.name) + '</div><div class="rec-biz">' + esc(r.biz_no) + ' · v' + r.version + '</div></td>'
      + cells + statusCell + '</tr>';
  }).join('');
  document.getElementById('recordBody').innerHTML = rows;

  const note = document.getElementById('tableNote');
  note.textContent = '所有修改先暂存在当前事务（每条记录归属 owner_id）；点击「生成校验并预演」后服务端校验全部目标并预演，'
    + '校验阶段不写业务库。表格与右侧流程视图共享同一 task_id 状态。';
  const allBox = document.getElementById('selectAllBox');
  if (allBox) {
    allBox.addEventListener('change', (e) => toggleAllSelection(e.target.checked));
  }
}

function renderAll() {
  renderStepper();
  renderToolbar();
  renderTable();
  renderFixPanel();
  renderFlowPanel();
  renderSyncCard();
  renderContractCard();
}

function fieldDef(key) {
  return (state.stage && state.stage.fields ? state.stage.fields : []).find((f) => f.key === key) || null;
}

function effectiveValue(biz, key) {
  const rec = state.stage && state.stage.records ? state.stage.records.find((r) => r.biz_no === biz) : null;
  const item = state.task && state.task.items ? state.task.items[biz] : null;
  if (item && item.changes && item.changes[key] !== undefined) return item.changes[key];
  return rec ? (rec.fields[key] || '') : '';
}

function editorForFix(biz, key, value, invalid) {
  const def = fieldDef(key);
  const cls = 'fix-input' + (invalid ? ' invalid' : '');
  if (def && def.type === 'select') {
    return '<select class="' + cls + '" data-fix-field="' + esc(key) + '" data-biz="' + esc(biz) + '">'
      + def.options.map((opt) => '<option value="' + esc(opt) + '"' + (opt === value ? ' selected' : '') + '>'
      + esc(fieldDisplay(key, opt)) + '</option>').join('') + '</select>';
  }
  const max = def && def.max_length ? ' maxlength="' + def.max_length + '"' : '';
  return '<input type="text" class="' + cls + '" data-fix-field="' + esc(key) + '" data-biz="' + esc(biz)
    + '" value="' + esc(value) + '"' + max + ' />';
}

function renderFixPanel() {
  const card = document.getElementById('fixCard');
  const panel = document.getElementById('fixPanel');
  const report = state.task && state.task.report;
  const invalidItems = report ? report.items.filter((it) => !it.valid) : [];
  const conflicts = state.commitError && state.commitError.code === 'VERSION_CONFLICT'
    ? (state.commitError.data && state.commitError.data.conflicts) || [] : [];
  if (invalidItems.length === 0 && conflicts.length === 0) {
    card.hidden = true;
    panel.innerHTML = '';
    return;
  }
  card.hidden = false;
  const conflictBlocks = conflicts.map((c) =>
    '<div class="fix-item">'
    + '<div class="fix-item-head"><span class="fix-item-title">版本冲突 <span class="biz">' + esc(c.biz_no) + ' · ' + esc(c.name || '') + '</span></span>'
    + '<span class="badge bad">v' + c.base_version + ' → v' + c.current_version + '</span></div>'
    + '<div class="fix-issue">该目标已被其他视图改动，提交时乐观锁核对失败并已整体回滚。刷新基线版本后重新校验即可继续原事务。</div>'
    + '<div class="fix-actions"><button type="button" class="btn sm primary" data-action="rebase" data-biz="' + esc(c.biz_no) + '">刷新版本到 v' + c.current_version + '</button></div>'
    + '</div>').join('');

  const itemBlocks = invalidItems.map((iv) => {
    const fieldIssues = [];
    const seen = new Set();
    for (const issue of iv.issues) {
      if (issue.field === '_version' || issue.field === '_object' || seen.has(issue.field)) continue;
      seen.add(issue.field);
      fieldIssues.push(issue);
    }
    const versionIssue = iv.issues.find((i) => i.field === '_version');
    const fieldsHTML = fieldIssues.map((issue) => {
      const def = fieldDef(issue.field);
      const value = effectiveValue(iv.biz_no, issue.field);
      return '<div class="fix-field"><label>' + esc(issue.label || FIELD_LABELS[issue.field] || issue.field) + '</label>'
        + editorForFix(iv.biz_no, issue.field, value, true)
        + '<div class="fix-issue">' + esc(issue.message) + '</div></div>';
    }).join('');
    const versionBlock = versionIssue
      ? '<div class="fix-field"><label>记录版本</label><div class="fix-issue">' + esc(versionIssue.message) + '</div>'
        + '<div class="fix-actions"><button type="button" class="btn sm primary" data-action="rebase" data-biz="' + esc(iv.biz_no) + '">刷新版本</button></div></div>'
      : '';
    return '<div class="fix-item">'
      + '<div class="fix-item-head"><span class="fix-item-title">' + esc(iv.name || iv.biz_no)
      + '<span class="biz">' + esc(iv.biz_no) + '</span></span>'
      + '<span class="badge bad">' + iv.issues.length + ' 个问题</span></div>'
      + (fieldsHTML ? '<div class="fix-fields">' + fieldsHTML + '</div>' : '')
      + versionBlock
      + (!fieldsHTML && !versionBlock ? '<div class="fix-issue">' + esc(iv.issues.map((i) => i.message).join('；')) + '</div>' : '')
      + '</div>';
  }).join('');

  panel.innerHTML = conflictBlocks + itemBlocks
    + '<div class="fix-actions" style="margin-top:4px">'
    + '<button type="button" class="btn primary" data-action="revalidate">重新校验全部目标（同一任务号）</button>'
    + '<span class="table-note" style="border:0;padding:0">修正只针对失败项；通过项的预演结果在原事务中保留。</span></div>';
}

function renderFlowPanel() {
  const panel = document.getElementById('flowPanel');
  if (!state.task) {
    const sc = state.scenarios.find((s) => s.key === state.scenarioKey);
    panel.innerHTML = '<div class="panel-pad"><div class="empty-hint">还没有事务。<br/>勾选记录后点击「生成校验并预演」，'
      + '选择 → 校验 → 修正 → 提交将显示为同一流程。</div>'
      + (sc ? '<div class="result-banner info" style="margin-top:12px"><span>当前场景：<b>' + esc(sc.name) + '</b> — ' + esc(sc.description) + '</span></div>' : '')
      + '</div>';
    return;
  }
  const t = state.task;
  const fv = state.vm && state.vm.flow_view ? state.vm.flow_view : {};
  const phase = t.phase;
  const bannerClass = phase === 'committed' ? 'ok' : phase === 'cancelled' ? 'warn'
    : phase === 'commit_failed' ? 'err' : phase === 'awaiting_fix' ? 'warn' : 'info';
  let banner = '';
  if (state.lastCommit && state.lastCommit.batch) {
    const b = state.lastCommit.batch;
    banner = '<div class="result-banner ok"><span>✅ 事务已原子提交，唯一批次 <b>' + esc(b.batch_id)
      + '</b>（' + b.count + ' 条，任务号 ' + esc(b.task_id) + '）。重复提交只会返回该批次。</span></div>';
  }
  if (state.commitError) {
    banner = '<div class="result-banner err"><span>⚠️ ' + esc(state.commitError.message) + '</span></div>'
      + (phase === 'commit_failed' ? '<div class="fix-actions" style="margin:-4px 0 10px"><button type="button" class="btn sm primary" data-action="retry-commit">清除/忽略故障后重试提交（同一事务）</button></div>' : '');
  }
  if (phase === 'cancelled' && state.restoreInfo) {
    banner = '<div class="result-banner warn"><span>事务已取消：原选择 '
      + (state.restoreInfo.restored_selection || []).length + ' 条、原记录值快照已恢复，暂存已清空。</span></div>';
  } else if (phase === 'cancelled') {
    banner = '<div class="result-banner warn"><span>事务已取消，选择与记录值已恢复。</span></div>';
  }

  const report = t.report;
  const summary = '<div class="summary-grid">'
    + '<div class="summary-cell wait"><div class="num">' + (report ? report.total : t.selection.length) + '</div><div class="lbl">目标总数</div></div>'
    + '<div class="summary-cell ok"><div class="num">' + (report ? report.valid_count : '—') + '</div><div class="lbl">校验通过</div></div>'
    + '<div class="summary-cell bad"><div class="num">' + (report ? report.invalid_count : '—') + '</div><div class="lbl">失败待修正</div></div>'
    + '<div class="summary-cell ' + (phase === 'committed' ? 'ok' : 'wait') + '"><div class="num">' + (t.commit ? 1 : 0) + '</div><div class="lbl">已生成批次</div></div>'
    + '</div>';

  const events = fv.events || t.events || [];
  const timeline = '<ul class="timeline">' + events.slice().reverse().map((ev) => {
    const cls = ev.code === 'OK' ? 'evt-ok' : (ev.code === 'VALIDATION_FAILED' || ev.code === 'BATCH_COMMIT_ROLLED_BACK' || ev.code === 'VERSION_CONFLICT' ? 'evt-bad' : '');
    return '<li class="' + cls + '"><div><span class="evt-code">' + esc(ev.code || '') + '</span>'
      + '<span class="evt-at">' + esc((ev.at || '').replace('T', ' ').slice(0, 19)) + '</span></div>'
      + '<div class="evt-msg">' + esc(ev.message || '') + '</div></li>';
  }).join('') + '</ul>';

  panel.innerHTML = '<div class="panel-pad">'
    + '<div class="result-banner ' + bannerClass + '"><span>阶段：<b>' + esc(fv.phase_label || PHASE_LABELS[phase] || phase) + '</b>'
    + '　任务号 <b style="font-family:var(--mono)">' + esc(t.task_id) + '</b>'
    + (t.old_task_no ? '　旧任务号 <span style="font-family:var(--mono)">' + esc(t.old_task_no) + '</span>' : '') + '</span></div>'
    + banner + summary
    + '<h3 style="font-size:13px;margin:4px 0 8px">流程时间线（同一事务）</h3>' + timeline
    + '</div>';
}

function renderSyncCard() {
  const card = document.getElementById('syncCard');
  const stashes = state.vm ? state.vm.stashes : [];
  let body;
  if (!stashes.length) {
    body = '<div class="empty-hint">暂无暂存内容。在表格中修改字段后，会按「事务 + 所属对象」暂存，'
      + '并同步到流程视图；每条暂存都记录 owner_type 与 owner_id。</div>';
  } else {
    body = '<ul class="stash-list">' + stashes.map((s) => {
      const chips = Object.keys(s.changes || {}).map((k) =>
        '<span class="chip">' + esc(FIELD_LABELS[k] || k) + ': <b>' + esc(fieldDisplay(k, s.changes[k])) + '</b></span>').join('');
      return '<li class="stash-item"><div class="stash-owner">'
        + '<span class="owner-type">' + esc(s.owner_type || 'record') + '</span>'
        + '<span class="owner-tag">所属对象: ' + esc(s.owner_id || s.biz_no) + '</span>'
        + '<span style="color:var(--ink-faint);font-weight:400;font-size:11px">来源视图：' + esc(s.view) + '</span></div>'
        + '<div class="stash-changes">' + chips + '</div>'
        + '<div class="stash-meta">' + esc(s.stash_id) + ' · ' + esc((s.saved_at || '').replace('T', ' ').slice(0, 19)) + '</div></li>';
    }).join('') + '</ul>';
  }
  card.innerHTML = '<div class="card-head"><h2>两视图同步 · 暂存归属</h2>'
    + '<span class="code-pill">POST /api/stage/sync-views</span></div><div class="panel-pad">' + body + '</div>';
}

function renderContractCard() {
  const card = document.getElementById('contractCard');
  const t = state.task;
  const rows = [
    ['协议 / 版本', (state.stage ? state.stage.protocol : 'batch-tx/1.0') + ' · ' + (state.stage ? state.stage.schema_version : '1.0.0')],
    ['当前场景', state.scenarioKey],
    ['事务任务号', t ? t.task_id : '—'],
    ['旧任务号（溯源）', t && t.old_task_no ? t.old_task_no : '—'],
    ['事务阶段', t ? (PHASE_LABELS[t.phase] || t.phase) : '—'],
    ['批次号', t && t.commit ? t.commit.batch_id : '—'],
    ['最近幂等键', state.lastIdemKey || '—'],
  ];
  const kv = '<table class="contract-kv">' + rows.map(([k, v]) =>
    '<tr><td class="k">' + esc(k) + '</td><td class="v">' + esc(String(v)) + '</td></tr>').join('') + '</table>';
  const envelope = ['ok', 'code', 'message', 'protocol', 'schema_version', 'trace_id', 'task_id', 'batch_id', 'timestamp', 'data']
    .map((f) => '<span class="code-pill">' + f + '</span>').join('');
  card.innerHTML = '<div class="card-head"><h2>约定输出字段（Envelope）</h2></div>'
    + '<div class="panel-pad">' + kv + '<div style="margin-top:8px">' + envelope + '</div>'
    + '<p class="table-note" style="border:0;background:transparent;padding:8px 0 0">机器码示例：'
    + '<span class="code-pill ok">OK</span><span class="code-pill err">VALIDATION_FAILED</span>'
    + '<span class="code-pill err">BATCH_COMMIT_ROLLED_BACK</span><span class="code-pill err">VERSION_CONFLICT</span>'
    + '<span class="code-pill err">OWNER_REQUIRED</span><span class="code-pill err">UNSUPPORTED_SCHEMA_VERSION</span></p></div>';
}

async function withBusy(fn) {
  setBusy(true);
  try {
    await fn();
  } catch (err) {
    toast(err.message || '操作失败', 'err');
  } finally {
    setBusy(false);
    renderAll();
  }
}

function resetTaskState() {
  state.task = null;
  state.vm = null;
  state.onlyFailed = false;
  state.lastIdemKey = null;
  state.lastCommit = null;
  state.commitError = null;
  state.restoreInfo = null;
}

async function ensureActiveTask() {
  if (state.task && taskActive()) return state.task;
  const env = await apiPost('/api/batch/tasks', { selection: Array.from(state.selected) });
  state.task = env.data.task;
  resetTaskStateKeepTask();
  state.task = env.data.task;
  await loadViews();
  return state.task;
}

function resetTaskStateKeepTask() {
  state.vm = null;
  state.onlyFailed = false;
  state.lastIdemKey = null;
  state.lastCommit = null;
  state.commitError = null;
  state.restoreInfo = null;
}

async function toggleAllSelection(checked) {
  for (const r of state.stage.records) {
    if (checked) state.selected.add(r.biz_no); else state.selected.delete(r.biz_no);
  }
  if (state.task && taskActive()) {
    const env = await apiPost('/api/batch/tasks/' + taskID() + '/selection', { selection: Array.from(state.selected) });
    state.task = env.data.task;
    await loadViews();
  }
}

async function toggleRowSelection(biz, checked) {
  if (checked) state.selected.add(biz); else state.selected.delete(biz);
  if (state.task && taskActive()) {
    const env = await apiPost('/api/batch/tasks/' + taskID() + '/selection', { selection: Array.from(state.selected) });
    state.task = env.data.task;
    await loadViews();
  }
}

async function onFieldEdit(biz, field, value, view) {
  await ensureActiveTask();
  const env = await apiPost('/api/stage/sync-views', {
    task_id: taskID(), view: view || 'table',
    entries: [{ owner_id: biz, changes: Object.fromEntries([[field, value]]) }],
  });
  state.vm = env.data;
  state.task = env.data.task;
  state.selected = new Set(state.task.selection);
  state.commitError = null;
}

async function validateFlow() {
  await ensureActiveTask();
  const env = await apiPost('/api/batch/tasks/' + taskID() + '/validate', {});
  const res = env.data;
  state.task = res.task;
  await loadViews();
  state.commitError = null;
  state.onlyFailed = res.report.invalid_count > 0;
  if (res.report.all_valid) {
    toast('全部 ' + res.report.total + ' 条目标校验通过，预演已生成', 'ok');
  } else {
    toast('校验完成：通过 ' + res.report.valid_count + ' / 失败 ' + res.report.invalid_count + '，失败项已保留', 'warn');
    document.getElementById('fixCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

async function commitFlow(replaySame) {
  if (!state.task) throw new Error('请先生成校验预演');
  const key = replaySame && state.lastIdemKey
    ? state.lastIdemKey
    : 'ui-' + taskID() + '-' + Date.now();
  state.lastIdemKey = key;
  try {
    const env = await apiPost(
      '/api/batch/tasks/' + taskID() + '/commit',
      { idem_key: key },
      { 'Idempotency-Key': key },
    );
    const res = env.data;
    state.task = res.task;
    state.lastCommit = res;
    state.commitError = null;
    await refreshStage().catch(() => {});
    await loadViews();
    if (res.duplicate) toast('重复提交已拦截：返回原批次 ' + res.batch.batch_id + '，未生成第二批', 'ok');
    else if (res.idempotent_replayed) toast('幂等重放：返回首次批次 ' + res.batch.batch_id, 'ok');
    else toast('提交成功：唯一批次 ' + res.batch.batch_id + '（' + res.batch.count + ' 条）', 'ok');
  } catch (err) {
    state.commitError = { code: err.code, message: err.message, data: err.data };
    await refreshStage().catch(() => {});
    await loadViews().catch(() => {});
    if (err.code === 'VERSION_CONFLICT') toast('版本核对失败，整批已回滚；请刷新冲突项版本', 'err');
    else if (err.code === 'BATCH_COMMIT_ROLLED_BACK') toast('提交故障：事务已整体回滚，可在原任务上重试', 'err');
    else toast(err.message, 'err');
  }
}

async function rebaseBiz(biz) {
  await apiPost('/api/batch/tasks/' + taskID() + '/rebase', { biz_no: biz });
  toast(biz + ' 基线版本已刷新', 'ok');
  await validateFlow();
}

async function cancelFlow() {
  const id = taskID();
  if (!id) return;
  const ok = await confirmModal(
    '取消当前批量事务？',
    '将作废任务 ' + id + '，恢复事务开始时的原选择与全部记录值快照，并清空暂存内容。此操作不会产生批次。',
  );
  if (!ok) return;
  const env = await apiPost('/api/batch/tasks/' + id + '/cancel', {});
  state.restoreInfo = env.data;
  state.selected = new Set(env.data.restored_selection || []);
  state.commitError = null;
  state.lastCommit = null;
  await refreshStage();
  await loadViews();
  toast('事务已取消，原选择与原记录值已恢复', 'ok');
}

async function switchScenario(key) {
  const env = await apiPost('/api/scenario', { scenario: key });
  state.scenarioKey = key;
  state.stage = env.data;
  state.scenarios = env.data.scenarios || state.scenarios;
  resetTaskState();
  state.selected = new Set((env.data.records || []).map((r) => r.biz_no));
  renderScenarioSelect();
  setHealth(true, '后端已连接 · 场景：' + (env.data.scenario_name || key));
  toast('已切换场景「' + (env.data.scenario_name || key) + '」，环境与事务已重置', 'ok');
}

async function resetEnvironment() {
  const ok = await confirmModal('重置联调环境？', '将恢复当前场景的种子数据，并清空全部事务、暂存与批次历史。');
  if (!ok) return;
  const env = await apiPost('/api/reset', {});
  state.stage = env.data;
  resetTaskState();
  state.selected = new Set(env.data.records.map((r) => r.biz_no));
  renderScenarioSelect();
  toast('联调环境已重置', 'ok');
}

function applyImportResult(data, label) {
  state.task = data.task;
  state.vm = null;
  state.restoreInfo = null;
  state.commitError = null;
  state.lastCommit = null;
  state.lastIdemKey = null;
  state.onlyFailed = (data.report && data.report.invalid_count > 0);
  state.selected = new Set(data.task.selection || []);
  return loadViews().then(() => {
    const checks = data.version_checks || [];
    const matched = checks.filter((c) => c.version_matched).length;
    toast(label + '旧批次 ' + data.old_task_no + ' → 新任务号 ' + data.new_task_id
      + '；版本核对 ' + matched + '/' + checks.length + (data.report && !data.report.all_valid ? '；存在失败项' : ''),
      data.report && !data.report.all_valid ? 'warn' : 'ok');
    if (state.onlyFailed) document.getElementById('fixCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

async function fillDemoEdits() {
  const env = await apiGet('/api/sample/demo-edits');
  const sc = state.scenarios.find((s) => s.key === state.scenarioKey);
  const preset = sc ? sc.demo_preset : 'all-valid';
  const edits = preset === 'mixed' ? env.data.mixed : env.data.all_valid;
  await ensureActiveTask();
  const entries = Object.keys(edits).map((biz) => ({ owner_id: biz, changes: edits[biz] }));
  const syncEnv = await apiPost('/api/stage/sync-views', { task_id: taskID(), view: 'table', entries });
  state.vm = syncEnv.data;
  state.task = syncEnv.data.task;
  state.selected = new Set(state.task.selection);
  toast('已按「' + (preset === 'mixed' ? '部分失败' : '全部合法') + '」预置 ' + entries.length + ' 条修改', 'ok');
  await validateFlow();
}

async function importLegacySample() {
  const env = await apiGet('/api/sample/legacy?conflict=0');
  const imp = await apiPost('/api/batch/import', env.data);
  await applyImportResult(imp.data, '导入');
}

async function replayArchive() {
  const imp = await apiPost('/api/batch/replay', { old_task_no: 'BATCH-OLD-20250115-0007' });
  await applyImportResult(imp.data, '重放归档');
}

document.getElementById('tableToolbar').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  withBusy(async () => {
    if (action === 'select-all') await toggleAllSelection(true);
    else if (action === 'select-none') await toggleAllSelection(false);
    else if (action === 'filter-failed') { state.onlyFailed = !state.onlyFailed; }
    else if (action === 'validate') await validateFlow();
    else if (action === 'commit') await commitFlow(false);
    else if (action === 'cancel') await cancelFlow();
    else if (action === 'replay-duplicate') await commitFlow(true);
  });
});

document.getElementById('recordBody').addEventListener('change', (e) => {
  const cb = e.target.closest('input[data-act="toggle-select"]');
  if (cb) {
    const biz = cb.dataset.biz;
    const checked = cb.checked;
    withBusy(() => toggleRowSelection(biz, checked));
    return;
  }
  const editor = e.target.closest('[data-field]');
  if (editor && editor.dataset.biz) {
    const biz = editor.dataset.biz;
    const field = editor.dataset.field;
    const value = editor.value;
    withBusy(() => onFieldEdit(biz, field, value, 'table'));
  }
});

document.getElementById('fixCard').addEventListener('change', (e) => {
  const editor = e.target.closest('[data-fix-field]');
  if (editor && editor.dataset.biz) {
    withBusy(() => onFieldEdit(editor.dataset.biz, editor.dataset.fixField || editor.dataset.field, editor.value, 'flow'));
  }
});

document.getElementById('fixCard').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  withBusy(async () => {
    if (action === 'revalidate') await validateFlow();
    else if (action === 'rebase') await rebaseBiz(btn.dataset.biz);
  });
});

document.getElementById('flowCard').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="retry-commit"]');
  if (!btn || btn.disabled) return;
  withBusy(() => commitFlow(false));
});
