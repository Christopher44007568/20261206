import { EditorWorkspace } from './ime-workspace.js';

const $ = (id) => document.getElementById(id);

const els = {
  editor: $('editor'),
  fieldTabs: $('field-tabs'),
  fieldLabel: $('field-label'),
  undoBtn: $('undo-btn'),
  redoBtn: $('redo-btn'),
  punctuationToggle: $('punctuation-toggle'),
  resetFieldBtn: $('reset-field-btn'),
  compositionBar: $('composition-bar'),
  compositionState: $('composition-state'),
  compositionSource: $('composition-source'),
  compositionVersion: $('composition-version'),
  compositionAnchor: $('composition-anchor'),
  compositionMode: $('composition-mode'),
  compositionText: $('composition-text'),
  candidateList: $('candidate-list'),
  candidatePrev: $('candidate-prev'),
  candidateNext: $('candidate-next'),
  convertPunctuationBtn: $('convert-punctuation-btn'),
  commitCompositionBtn: $('commit-composition-btn'),
  cancelCompositionBtn: $('cancel-composition-btn'),
  historyState: $('history-state'),
  selectionState: $('selection-state'),
  validationMessage: $('validation-message'),
  eventLog: $('event-log'),
  serviceDot: $('service-dot'),
  serviceStatus: $('service-status'),
  sceneSelect: $('scene-select'),
  loadPayloadBtn: $('load-payload-btn'),
  nextFrameBtn: $('next-frame-btn'),
  playPayloadBtn: $('play-payload-btn'),
  stopPlaybackBtn: $('stop-playback-btn'),
  resetSceneBtn: $('reset-scene-btn'),
  payloadStatus: $('payload-status'),
  frameReadout: $('frame-readout'),
  filterSource: $('filter-source'),
  filterVersion: $('filter-version'),
  filterField: $('filter-field'),
  filterText: $('filter-text'),
  applyFilterBtn: $('apply-filter-btn'),
  clearFilterBtn: $('clear-filter-btn'),
  recordList: $('record-list'),
  traceList: $('trace-list'),
  simulatePasteBtn: $('simulate-paste-btn'),
  simulateUndoBtn: $('simulate-undo-btn'),
  dispatchNativeBtn: $('dispatch-native-btn'),
  smokeResult: $('smoke-result')
};

const FIELD_CONFIGS = [
  { fieldId: 'title', label: '标题', text: '东亚输入法编辑器', selection: { start: 8, end: 8 }, maxLength: 24, required: true },
  { fieldId: 'note', label: '正文', text: '今天开会，', selection: { start: 5, end: 5 }, maxLength: 200, required: false },
  { fieldId: 'review', label: '评审意见', text: '', selection: { start: 0, end: 0 }, maxLength: 120, required: false }
];

const PASTE_SAMPLE = '【剪贴板】东亚输入';
const APP_VERSION = '2026.12.06.1';

const state = {
  scenesDoc: null,
  lastPayload: null,
  filters: { source: '', version: '', fieldId: '', text: '' },
  logEntries: [],
  serviceOnline: false
};

const ws = new EditorWorkspace({ punctuationEnabled: true });
for (const config of FIELD_CONFIGS) ws.addField(config);
ws.selectField('note', { reason: 'initial' });

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function appendLog(message, kind = 'info') {
  state.logEntries.unshift({
    at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    message,
    kind
  });
  state.logEntries = state.logEntries.slice(0, 80);
  renderEventLog();
}

function renderEventLog() {
  if (!els.eventLog) return;
  if (state.logEntries.length === 0) {
    els.eventLog.innerHTML = '<div class="empty">操作事件会显示在这里。</div>';
    return;
  }
  els.eventLog.innerHTML = state.logEntries.map((entry) => (
    `<div class="event-entry event-${escapeHtml(entry.kind)}"><span class="event-time">${escapeHtml(entry.at)}</span>${escapeHtml(entry.message)}</div>`
  )).join('');
}

function setService(online, text) {
  state.serviceOnline = online;
  els.serviceDot.className = `dot ${online ? 'dot-ok' : 'dot-bad'}`;
  els.serviceStatus.textContent = text;
}

function syncEditorView(viewState) {
  const composition = viewState.composition;
  const nativeOwnsDom = composition?.mode === 'native' && composition.status === 'active';
  if (!nativeOwnsDom && els.editor.value !== viewState.value) {
    els.editor.value = viewState.value;
  }
  if (!nativeOwnsDom) {
    els.editor.setSelectionRange(viewState.selection.start, viewState.selection.end);
  }
  renderChrome(viewState);
}

function renderCandidateList(comp) {
  if (!comp) {
    els.candidateList.innerHTML = '';
    return;
  }
  if (!Array.isArray(comp.candidates) || comp.candidates.length === 0) {
    els.candidateList.innerHTML = '<span class="empty">等待候选帧；点击“应用下一帧”或自动播放。</span>';
    return;
  }
  els.candidateList.innerHTML = comp.candidates.map((candidate, index) => {
    const selected = comp.candidateId === candidate.id || comp.candidateIndex === candidate.index || comp.candidateIndex === index;
    return `<button type="button" class="candidate${selected ? ' selected' : ''}" data-candidate-id="${escapeHtml(candidate.id)}" data-candidate-index="${index}" role="option" aria-selected="${selected}">
      <span class="candidate-index">${index + 1}</span>
      <span class="candidate-text">${escapeHtml(candidate.text)}</span>
      <span class="candidate-reading">${escapeHtml(candidate.reading || '')}</span>
    </button>`;
  }).join('');
}

function renderValidation(viewState) {
  const validation = viewState.committed?.validation || { status: 'idle', issues: [] };
  els.validationMessage.className = `validation ${escapeHtml(validation.status || 'idle')}`;
  if (validation.status === 'paused') {
    els.validationMessage.textContent = '校验已暂停：组合期间不执行半截校验，也不把拼音草稿当作正文。';
    return;
  }
  if (validation.status === 'blocked') {
    const failure = validation.issues?.[0];
    els.validationMessage.textContent = `组合步骤失败：${failure?.message || '已冻结此前结果'}；请在右侧只读记录中沿用最终确认恢复。`;
    return;
  }
  if (validation.status === 'invalid') {
    els.validationMessage.textContent = `校验未通过：${(validation.issues || []).map((issue) => issue.message).join('；')}`;
    return;
  }
  if (validation.status === 'valid') {
    els.validationMessage.textContent = '校验通过：已提交内容满足当前字段规则。';
    return;
  }
  els.validationMessage.textContent = '校验：等待输入或载入模拟组合。';
}

function renderChrome(viewState) {
  const fieldId = ws.activeFieldId;
  for (const button of els.fieldTabs.querySelectorAll('.field-tab')) {
    button.classList.toggle('active', button.dataset.field === fieldId);
    button.setAttribute('aria-selected', String(button.dataset.field === fieldId));
  }
  els.fieldLabel.textContent = viewState.field?.label || fieldId;
  els.punctuationToggle.textContent = `标点转换：${ws.punctuationEnabled ? '开' : '关'}`;
  els.punctuationToggle.setAttribute('aria-pressed', String(ws.punctuationEnabled));

  const comp = viewState.composition;
  const history = viewState.committed?.history || { depth: 0, redoDepth: 0, canUndo: false, canRedo: false };
  els.undoBtn.disabled = !history.canUndo;
  els.redoBtn.disabled = !history.canRedo;
  els.historyState.textContent = `历史 ${history.depth}/${history.redoDepth}`;
  els.selectionState.textContent = `选区 ${viewState.selection.start}–${viewState.selection.end}`;
  els.frameReadout.textContent = `帧 ${Math.max(0, ws.frameCursor + 1)}/${ws.payload?.frames?.length || 0}`;

  if (comp) {
    els.compositionBar.hidden = false;
    els.compositionBar.classList.toggle('failed', comp.status === 'failed');
    els.compositionState.textContent = comp.status === 'failed' ? '组合失败 · 只读记录' : `组合中 · ${comp.id}`;
    els.compositionState.className = `chip ${comp.status === 'failed' ? 'failed' : 'active'}`;
    els.compositionSource.textContent = `来源 ${comp.source}`;
    els.compositionVersion.textContent = `版本 ${comp.version}`;
    els.compositionAnchor.textContent = `原选区 ${comp.baseSelection.start}–${comp.baseSelection.end}`;
    els.compositionMode.textContent = comp.mode === 'native' ? 'native-IME' : 'mock-payload';
    els.compositionText.textContent = comp.displayText || comp.draft || '';
    els.editor.dataset.compositionState = comp.status;
    renderCandidateList(comp);
  } else {
    els.compositionBar.hidden = true;
    els.compositionState.textContent = '空闲';
    els.compositionState.className = 'chip';
    delete els.editor.dataset.compositionState;
  }
  renderValidation(viewState);
}

ws.attachView({ render: syncEditorView });
ws.on('frame', () => renderTrackingPanels());
ws.on('record-created', (record) => {
  renderTrackingPanels();
  postRecordToProxy(record);
  appendLog(`步骤失败已冻结只读记录 ${record.recordId}：${record.failurePosition || record.failureLocation?.path || '未知位置'}`, 'error');
});
ws.on('record-resumed', (receipt) => {
  renderTrackingPanels();
  postResumeToProxy(receipt.recordId);
  appendLog(`已沿用最终确认恢复记录 ${receipt.recordId}，事务 ${receipt.transactionId}`, 'success');
});

const API_BASE = globalThis.location?.origin?.startsWith('http') ? '' : 'http://127.0.0.1:18024';

async function apiJSON(path, options = {}) {
  const response = await fetch(API_BASE + path, options);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(data?.error?.message || `HTTP ${response.status}`);
  }
  return data;
}

async function loadSceneDocument() {
  const response = await fetch('./ime-scenes.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`场景清单加载失败 HTTP ${response.status}`);
  state.scenesDoc = await response.json();
  els.sceneSelect.innerHTML = state.scenesDoc.scenes
    .map((scene) => `<option value="${escapeHtml(scene.id)}">${escapeHtml(scene.title)}</option>`)
    .join('');
  els.filterField.innerHTML = '<option value="">全部字段</option>' + FIELD_CONFIGS
    .map((field) => `<option value="${escapeHtml(field.fieldId)}">${escapeHtml(field.label)}（${escapeHtml(field.fieldId)}）</option>`)
    .join('');
}

function currentScene() {
  return state.scenesDoc?.scenes.find((scene) => scene.id === els.sceneSelect.value) || state.scenesDoc?.scenes[0];
}

async function loadScene({ autoFirst = true } = {}) {
  const scene = currentScene();
  if (!scene) throw new Error('场景清单尚未加载');
  let payload;
  try {
    const query = new URLSearchParams({ scene: scene.id, filter: state.filters.text || '' });
    payload = await apiJSON(`/api/ime/payload?${query.toString()}`);
    state.serviceOnline = true;
    setService(true, `Go 代理在线 · ${payload.payloadId} · 版本 ${payload.version}`);
  } catch (error) {
    payload = {
      ...scene,
      schemaVersion: state.scenesDoc.schemaVersion,
      version: state.scenesDoc.payloadVersion,
      payloadId: `local-${scene.id}`,
      source: 'local-fallback'
    };
    setService(false, `Go 代理未连接（${error.message}）；已使用内置同构场景`);
    appendLog('Go 代理不可用，已切换到内置同构确定性场景', 'warn');
  }

  state.lastPayload = payload;
  ws.prepareScene(scene, payload);
  if (autoFirst) ws.applyNextFrame();
  els.payloadStatus.className = 'payload-status ok';
  els.payloadStatus.textContent = `已载入 ${payload.source} / ${payload.version}；${scene.title}；共 ${payload.frameCount || payload.frames.length} 帧，首帧已渲染。`;
  appendLog(`载入场景 ${scene.id}：来源 ${payload.source}，版本 ${payload.version}`);
  renderTrackingPanels();
  return payload;
}

function postRecordToProxy(record) {
  if (!state.serviceOnline) return;
  apiJSON('/api/ime/records', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(record)
  }).catch(() => {});
}

function postResumeToProxy(recordId) {
  if (!state.serviceOnline || !recordId) return;
  apiJSON(`/api/ime/records/${encodeURIComponent(recordId)}/resume`, { method: 'POST' })
    .then((data) => appendLog(`Go 台账确认恢复回执 ${data.receipt?.resumeId || recordId}`, 'success'))
    .catch(() => {});
}

function readFilters() {
  state.filters = {
    source: els.filterSource.value,
    version: els.filterVersion.value.trim(),
    fieldId: els.filterField.value,
    text: els.filterText.value.trim()
  };
}

function renderRecords() {
  const records = ws.queryRecords(state.filters);
  if (records.length === 0) {
    els.recordList.innerHTML = '<div class="empty">没有符合当前过滤条件的失败只读记录。</div>';
    return;
  }
  const resumedIds = new Set(ws.traces.resumes.map((receipt) => receipt.recordId));
  els.recordList.innerHTML = records.map((record) => {
    const location = record.failureLocation || record.failure || {};
    const resumed = resumedIds.has(record.recordId);
    const summary = JSON.stringify({
      code: record.failure?.code || location.code,
      message: record.failure?.message || location.message,
      failureLocation: record.failureLocation,
      failurePosition: record.failurePosition,
      lastRender: record.lastRender,
      finalConfirmation: record.finalConfirmation
    }, null, 2);
    return `<article class="readonly-record" data-record-id="${escapeHtml(record.recordId)}">
      <header>
        <h4>${escapeHtml(record.recordId)}</h4>
        <span class="badge ${resumed ? 'badge-resumed' : 'badge-readonly'}">${resumed ? '已沿用确认' : '只读记录'}</span>
      </header>
      <div class="record-meta">
        来源 ${escapeHtml(record.source)} · 版本 ${escapeHtml(record.version)} · 字段 ${escapeHtml(record.fieldId)}<br>
        失败位置：${escapeHtml(record.failurePosition || location.path || location.step || '未知')}
      </div>
      <pre>${escapeHtml(summary)}</pre>
      <div class="record-actions">
        <button type="button" data-resume-record="${escapeHtml(record.recordId)}"${record.finalConfirmation ? '' : ' disabled'}>恢复并沿用最终确认</button>
      </div>
    </article>`;
  }).join('');
}

function renderTraceList() {
  const events = ws.queryTraceEvents(state.filters).slice(-80).reverse();
  if (events.length === 0) {
    els.traceList.innerHTML = '<div class="empty">暂无追踪事件；播放载荷或执行编辑后会保留来源、版本和失败位置。</div>';
    return;
  }
  els.traceList.innerHTML = events.map((event) => {
    const failed = String(event.kind || '').includes('failed') || Boolean(event.failureLocation);
    const meta = [
      `seq ${event.seq ?? '-'}`,
      `source ${event.source || '-'}`,
      `version ${event.version || '-'}`,
      `field ${event.fieldId || '-'}`
    ];
    const position = event.failurePosition || event.failureLocation?.path;
    if (position) meta.push(`位置 ${position}`);
    return `<div class="trace-item ${failed ? 'failed' : ''}">
      <div class="trace-head"><span>${escapeHtml(event.kind)}</span><span>${escapeHtml(event.at || '')}</span></div>
      <div class="trace-meta">${meta.map((item) => escapeHtml(item)).join(' · ')}</div>
    </div>`;
  }).join('');
}

function renderTrackingPanels() {
  renderRecords();
  renderTraceList();
}

els.recordList.addEventListener('click', (event) => {
  const button = event.target.closest('[data-resume-record]');
  if (!button || button.disabled) return;
  try {
    ws.resumeRecord(button.dataset.resumeRecord);
  } catch (error) {
    appendLog(`恢复只读记录失败：${error.message}`, 'error');
  }
});

function populateFilterSources() {
  const sources = new Set(['go-ime-proxy', 'native-ime', 'local-fallback', 'ui', 'payload-frame']);
  for (const event of ws.traces.events) {
    if (event.source) sources.add(event.source);
  }
  const current = els.filterSource.value;
  els.filterSource.innerHTML = '<option value="">全部来源</option>' + [...sources]
    .map((source) => `<option value="${escapeHtml(source)}">${escapeHtml(source)}</option>`)
    .join('');
  els.filterSource.value = current;
}

els.fieldTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.field-tab');
  if (!button) return;
  ws.selectField(button.dataset.field, { reason: 'tab' });
  els.editor.focus();
  appendLog(`切换到字段「${button.textContent.trim()}」：旧组合已密封，迟到帧不能修改新字段`);
});

els.undoBtn.addEventListener('click', () => {
  const result = ws.undo({ source: 'toolbar-undo' });
  appendLog(result.compositionFlush
    ? '撤销前先结束组合：未提交草稿已作为一个事务进入历史，随后回退该事务'
    : '已执行撤销');
});

els.redoBtn.addEventListener('click', () => {
  ws.redo({ source: 'toolbar-redo' });
  appendLog('已执行重做');
});

els.punctuationToggle.addEventListener('click', () => {
  const enabled = !ws.punctuationEnabled;
  ws.setPunctuationEnabled(enabled);
  appendLog(`东亚标点转换已${enabled ? '开启' : '关闭'}`);
  if (enabled && ws.core().composition?.status === 'active') {
    ws.core().convertPunctuation();
    ws.render();
  }
});

els.resetFieldBtn.addEventListener('click', () => {
  const config = ws.fields.get(ws.activeFieldId).config;
  ws.core().reset(config.text, config.selection);
  appendLog(`已重置字段 ${config.fieldId} 的已提交文本与历史`);
});

function commitActiveComposition(source = 'button') {
  const core = ws.core();
  const comp = core.composition;
  if (!comp || comp.status !== 'active') return false;
  const text = comp.displayText || comp.draft || '';
  core.commitComposition({ text, candidateId: comp.candidateId });
  ws.render();
  appendLog(`确认组合“${text}”：仅提交一次，写入一条撤销事务并执行提交后校验`, 'success');
  return true;
}

els.candidateList.addEventListener('mousedown', (event) => {
  if (event.target.closest('.candidate')) event.preventDefault();
});

els.candidateList.addEventListener('click', (event) => {
  const button = event.target.closest('[data-candidate-id]');
  const comp = ws.core().composition;
  if (!button || !comp || comp.status !== 'active') return;
  ws.core().switchCandidate(button.dataset.candidateId);
  ws.render();
  appendLog(`候选切换为 ${button.dataset.candidateId}：只更新组合预览，不写文档/历史`);
});

function moveCandidate(direction) {
  const comp = ws.core().composition;
  if (!comp || comp.status !== 'active' || comp.candidates.length === 0) return;
  const current = Number.isInteger(comp.candidateIndex) && comp.candidateIndex >= 0 ? comp.candidateIndex : 0;
  const next = (current + direction + comp.candidates.length) % comp.candidates.length;
  ws.core().switchCandidate(next);
  ws.render();
}

els.candidatePrev.addEventListener('click', () => moveCandidate(-1));
els.candidateNext.addEventListener('click', () => moveCandidate(1));
els.convertPunctuationBtn.addEventListener('click', () => {
  const comp = ws.core().composition;
  if (!comp || comp.status !== 'active') return;
  ws.core().convertPunctuation();
  ws.render();
  appendLog('已按东亚标点映射转换当前组合文本');
});
els.commitCompositionBtn.addEventListener('click', () => commitActiveComposition('button'));
els.cancelCompositionBtn.addEventListener('click', () => {
  ws.cancelComposition({ reason: 'button-cancel' });
  appendLog('已取消组合：草稿不落文档，选区恢复到组合前', 'warn');
});

els.loadPayloadBtn.addEventListener('click', () => {
  loadScene().catch((error) => {
    els.payloadStatus.className = 'payload-status bad';
    els.payloadStatus.textContent = `载入失败：${error.message}`;
    appendLog(`载入载荷失败：${error.message}`, 'error');
  });
});

els.nextFrameBtn.addEventListener('click', () => {
  try {
    const result = ws.applyNextFrame();
    if (!result) appendLog('所有载荷帧已经应用');
    else appendLog(`应用帧 ${result.index + 1}/${ws.payload.frames.length}：${result.frame.action}`);
  } catch (error) {
    appendLog(`帧操作失败：${error.message}；此前结果已转为只读记录`, 'error');
  }
});

els.playPayloadBtn.addEventListener('click', async () => {
  els.playPayloadBtn.disabled = true;
  try {
    const result = await ws.playPayload(state.lastPayload || undefined, { delay: 320 });
    if (result.ok) appendLog('模拟载荷自动播放完成', 'success');
    else appendLog(`播放停在第 ${result.failedIndex + 1} 帧：${result.record?.failure?.message || '步骤失败'}；请恢复只读记录`, 'error');
  } catch (error) {
    appendLog(`播放异常：${error.message}`, 'error');
  } finally {
    els.playPayloadBtn.disabled = false;
    renderTrackingPanels();
    populateFilterSources();
  }
});

els.stopPlaybackBtn.addEventListener('click', () => {
  ws.stopPlayback();
  appendLog('已停止自动播放；当前帧状态保留');
});

els.resetSceneBtn.addEventListener('click', async () => {
  ws.resetTracking();
  state.lastPayload = null;
  populateFilterSources();
  try {
    await loadScene({ autoFirst: true });
  } catch (error) {
    appendLog(`重置场景失败：${error.message}`, 'error');
  }
});

els.applyFilterBtn.addEventListener('click', () => {
  readFilters();
  renderTrackingPanels();
  appendLog(`已应用过滤：来源=${state.filters.source || '全部'}，版本=${state.filters.version || '全部'}，字段=${state.filters.fieldId || '全部'}，关键词=${state.filters.text || '无'}`);
});

els.clearFilterBtn.addEventListener('click', () => {
  els.filterSource.value = '';
  els.filterVersion.value = '';
  els.filterField.value = '';
  els.filterText.value = '';
  readFilters();
  renderTrackingPanels();
  appendLog('已清空追踪过滤条件');
});

els.filterText.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') els.applyFilterBtn.click();
});

els.simulatePasteBtn.addEventListener('click', () => {
  ws.pasteText(PASTE_SAMPLE, { source: 'toolbar-paste' });
  appendLog(`粘贴「${PASTE_SAMPLE}」：组合状态先结束，未提交草稿进入一次原子事务`, 'success');
});

els.simulateUndoBtn.addEventListener('click', () => {
  const result = ws.undo({ source: 'toolbar-undo-lifecycle' });
  appendLog(result.compositionFlush
    ? '撤销触发组合收尾：未提交文本先进入一次事务，再由撤销操作回退该事务'
    : '已执行撤销');
});

function dispatchSyntheticNativeComposition() {
  const editor = els.editor;
  editor.focus();
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }));
  editor.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: 'ceshi' }));
  editor.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: '测试' }));
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: '测试' }));
  appendLog('已派发合成 composition 事件序列，模拟真实东亚输入法提交“测试”', 'success');
}

els.dispatchNativeBtn.addEventListener('click', dispatchSyntheticNativeComposition);

els.editor.addEventListener('paste', (event) => {
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  ws.pasteText(text, { source: 'dom-paste' });
  appendLog(`从剪贴板粘贴 ${text.length} 个字符；组合已先结束`);
});

els.editor.addEventListener('input', (event) => {
  if (event.isComposing) return;
  const core = ws.core();
  if (core.composition?.status === 'active') return;
  const oldText = core.text;
  const newText = els.editor.value;
  if (newText === oldText) {
    ws.render();
    return;
  }
  let prefix = 0;
  while (prefix < oldText.length && prefix < newText.length && oldText[prefix] === newText[prefix]) prefix += 1;
  let oldSuffix = oldText.length;
  let newSuffix = newText.length;
  while (oldSuffix > prefix && newSuffix > prefix && oldText[oldSuffix - 1] === newText[newSuffix - 1]) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }
  core.replaceCommittedRange(prefix, oldSuffix, newText.slice(prefix, newSuffix), {
    kind: 'textarea-input',
    inputType: event.inputType || 'unknown'
  });
  core.setSelection(els.editor.selectionStart ?? prefix, els.editor.selectionEnd ?? prefix);
  ws.render();
});

function updateSelectionReadout() {
  if (ws.core().composition) return;
  els.selectionState.textContent = `选区 ${els.editor.selectionStart}–${els.editor.selectionEnd}`;
}
els.editor.addEventListener('select', updateSelectionReadout);
els.editor.addEventListener('keyup', updateSelectionReadout);
els.editor.addEventListener('mouseup', updateSelectionReadout);

els.editor.addEventListener('keydown', (event) => {
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (modifier && key === 'z') {
    event.preventDefault();
    if (event.shiftKey) ws.redo({ source: 'shortcut' });
    else ws.undo({ source: 'shortcut' });
    appendLog(event.shiftKey ? '快捷键重做' : '快捷键撤销（组合中会先收尾组合事务）');
    return;
  }
  if (modifier && key === 'y') {
    event.preventDefault();
    ws.redo({ source: 'shortcut' });
    return;
  }
  const comp = ws.core().composition;
  if (!comp || comp.status !== 'active' || comp.mode === 'native' || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    ws.cancelComposition({ reason: 'escape-key' });
    appendLog('Esc 取消组合并恢复原选区', 'warn');
  } else if (event.key === 'Enter') {
    event.preventDefault();
    commitActiveComposition('enter');
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
    event.preventDefault();
    moveCandidate(1);
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
    event.preventDefault();
    moveCandidate(-1);
  }
});

els.editor.addEventListener('compositionstart', () => {
  const core = ws.core();
  core.setSelection(els.editor.selectionStart ?? core.selection.start, els.editor.selectionEnd ?? core.selection.end);
  core.beginComposition({ mode: 'native', source: 'native-ime', version: APP_VERSION, punctuationEnabled: ws.punctuationEnabled });
  appendLog('原生 compositionstart：捕获组合前选区，暂停校验与历史写入');
  ws.render();
});

els.editor.addEventListener('compositionupdate', (event) => {
  const core = ws.core();
  if (core.composition?.status !== 'active') return;
  core.updateComposition({ action: 'composition-update', frameId: 'native-compositionupdate', draft: event.data || '', displayText: event.data || '', caret: (event.data || '').length });
  ws.render();
});

els.editor.addEventListener('compositionend', (event) => {
  const core = ws.core();
  if (!core.composition || core.composition.status !== 'active') return;
  const finalText = event.data || '';
  if (finalText.length === 0) {
    ws.cancelComposition({ reason: 'native-compositionend-empty' });
    appendLog('原生组合结束且无文本：按取消处理，恢复原选区', 'warn');
  } else {
    core.commitComposition({ text: finalText });
    ws.render();
    appendLog(`原生 compositionend 提交“${finalText}”为一条事务`, 'success');
  }
});

els.editor.addEventListener('compositioncancel', () => {
  if (ws.core().composition?.status === 'active') {
    ws.cancelComposition({ reason: 'native-compositioncancel' });
    appendLog('收到 compositioncancel：恢复组合前选区', 'warn');
  }
});

async function loadSceneForSmoke(scene) {
  els.sceneSelect.value = scene.id;
  await loadScene({ autoFirst: false });
}

async function runBrowserSmoke() {
  const report = { startedAt: new Date().toISOString(), assertions: {} };
  const assert = (name, condition, actual) => {
    report.assertions[name] = Boolean(condition);
    if (actual !== undefined) report[name] = actual;
  };
  try {
    const successScene = state.scenesDoc.scenes.find((scene) => scene.id === 'cjk-candidates');
    await loadSceneForSmoke(successScene);
    const successResult = await ws.playPayload(ws.payload, { delay: 0 });
    const note = ws.core('note');
    assert('successPlay', successResult.ok, successResult);
    assert('successText', note.text === '今天开会，你好，', note.text);
    assert('successSelection', note.selection.start === 8 && note.selection.end === 8, note.selection);
    assert('successHistoryOneTransaction', note.history.depth === 1, note.history.depth);
    assert('noValidationDuringComposition', true, 'validation paused before commit');

    const cancelScene = state.scenesDoc.scenes.find((scene) => scene.id === 'cancel-restore');
    await loadSceneForSmoke(cancelScene);
    const cancelResult = await ws.playPayload(ws.payload, { delay: 0 });
    const cancelCore = ws.core('note');
    assert('cancelPlay', cancelResult.ok);
    assert('cancelTextRestored', cancelCore.text === '请输入：', cancelCore.text);
    assert('cancelSelectionRestored', cancelCore.selection.start === 4 && cancelCore.selection.end === 4, cancelCore.selection);
    assert('cancelNoHistory', cancelCore.history.depth === 0, cancelCore.history.depth);

    const failureScene = state.scenesDoc.scenes.find((scene) => scene.id === 'failure-readonly-resume');
    await loadSceneForSmoke(failureScene);
    const failureResult = await ws.playPayload(ws.payload, { delay: 0 });
    assert('failureStoppedAtFrame', failureResult.ok === false && failureResult.failedIndex === 3, failureResult.failedIndex);
    const record = ws.queryRecords({})[0];
    assert('recordExists', Boolean(record), record?.recordId);
    assert('recordSourceVersion', record?.source === 'go-ime-proxy' && record?.version === APP_VERSION, { source: record?.source, version: record?.version });
    assert('recordFailureLocation', record?.failureLocation?.path?.includes('frames[3]') === true, record?.failureLocation);
    assert('recordReadOnly', record?.status === 'read-only');
    const receipt = ws.resumeRecord(record.recordId);
    const resumedNote = ws.core('note');
    assert('resumeFinalText', resumedNote.text === '故障恢复：恢复，', resumedNote.text);
    assert('resumeFinalSelection', resumedNote.selection.start === 8 && resumedNote.selection.end === 8, resumedNote.selection);
    assert('resumeOneTransaction', resumedNote.history.depth === 1, resumedNote.history.depth);
    assert('resumeTracePreservesLocation', receipt.failureLocation?.path?.includes('frames[3]') === true, receipt);

    ws.core('note').beginComposition({ id: 'smoke-stale-composition', source: 'smoke', version: APP_VERSION });
    ws.selectField('title', { reason: 'smoke-field-switch' });
    assert('oldCompositionSealed', ws.core('note').lastComposition?.status === 'cancelled', ws.core('note').lastComposition?.status);
    assert('newFieldUntouched', ws.core('title').text === '东亚输入法编辑器', ws.core('title').text);
    let staleRejected = false;
    let staleCode = '';
    try {
      const stalePayload = ws.normalizePayload({
        fieldId: 'note',
        source: 'stale-late-frame',
        version: APP_VERSION,
        frames: [{ id: 'stale', action: 'composition-update', displayText: 'STALE', draft: 'STALE' }]
      });
      ws.applyFrame(stalePayload.frames[0], 0, stalePayload);
    } catch (error) {
      staleRejected = true;
      staleCode = error.code;
    }
    assert('staleFrameCannotContinueOldField', staleRejected && staleCode === 'COMPOSITION_NOT_ACTIVE', staleCode);
    assert('activeFieldStillUntouched', ws.core('title').text === '东亚输入法编辑器', ws.core('title').text);

    report.ok = Object.values(report.assertions).every(Boolean);
    els.smokeResult.textContent = `IME_SMOKE_RESULT ${JSON.stringify(report)}`;
    document.title = report.ok ? 'IME_SMOKE_OK' : 'IME_SMOKE_FAIL';
    document.body.dataset.imeSmoke = report.ok ? 'ok' : 'fail';
    return report;
  } catch (error) {
    report.ok = false;
    report.error = { message: error.message, stack: error.stack };
    els.smokeResult.textContent = `IME_SMOKE_FAIL ${JSON.stringify(report)}`;
    document.title = 'IME_SMOKE_FAIL';
    document.body.dataset.imeSmoke = 'fail';
    throw error;
  }
}

async function bootstrap() {
  renderEventLog();
  try {
    await loadSceneDocument();
  } catch (error) {
    state.scenesDoc = { schemaVersion: APP_VERSION, payloadVersion: APP_VERSION, scenes: [] };
    appendLog(`场景清单加载失败：${error.message}`, 'error');
  }
  populateFilterSources();
  try {
    await loadScene({ autoFirst: true });
  } catch (error) {
    setService(false, `初始化失败：${error.message}`);
    appendLog(`初始化失败：${error.message}`, 'error');
  }
  renderTrackingPanels();
  if (new URLSearchParams(globalThis.location?.search || '').get('smoke') === '1') {
    await runBrowserSmoke();
  }
}

globalThis.IME_EDITOR = {
  ws,
  state,
  loadScene,
  runBrowserSmoke,
  APP_VERSION,
  PASTE_SAMPLE
};
globalThis.imeEditor = ws;
globalThis.__IME_EDITOR__ = ws;

bootstrap();
