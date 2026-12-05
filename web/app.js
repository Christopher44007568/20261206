(function () {
  'use strict';
  const { $, escapeHtml: esc, toast, setButtonLoading } = window.AppUI;

  let schema = null;
  let state = null;
  let reworkState = null;
  const surfaceControllers = {
    main: { key: 'disposition', inputId: 'main-value', statusId: 'main-status', buttonId: 'btn-main-submit', controller: null },
    note: { key: 'evidence', inputId: 'note-value', statusId: 'note-status', buttonId: 'btn-note-submit', controller: null },
  };
  let raceBasisBefore = '';

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    bindStaticEvents();
    bindFormEvents();
    bindModalEvents();
    bindPanelEvents();
    bindReworkSurfaceEvents();
    await refreshAll();
    try {
      const health = await Api.health();
      const pill = $('#health-status');
      pill.className = 'pill pill-ok';
      pill.textContent = `Go API 已连接 · ${health.feature}`;
    } catch (error) {
      $('#health-status').className = 'pill pill-bad';
      $('#health-status').textContent = 'Go API 连接失败';
      toast(`无法连接 Go API：${error.message}`, 'error', 7000);
    }
  }

  async function refreshAll() {
    await Promise.all([loadForm(), loadSnapshots(), loadRework()]);
  }

  async function loadForm() {
    const data = await Api.loadForm();
    schema = data.schema;
    state = data.state;
    $('#form-title').textContent = schema.title;
    $('#form-meta').textContent = `formId=${schema.formId} · objectId=${state.objectId} · revision=${state.revision || 0}`;
    FormView.renderAll(schema, state);
    const summary = $('#validation-summary');
    summary.hidden = true;
  }

  async function loadSnapshots() {
    const data = await Api.listSnapshots();
    PanelView.renderSnapshots(data.snapshots || []);
  }

  async function loadRework() {
    const data = await Api.reworkState();
    reworkState = data.state;
    PanelView.renderRework(reworkState);
  }

  function bindStaticEvents() {
    $('#btn-reload').addEventListener('click', async (event) => {
      setButtonLoading(event.currentTarget, true, '重新载入…');
      try { await refreshAll(); toast('已重新载入 Go 服务状态', 'success'); }
      catch (error) { toast(error.message, 'error'); }
      finally { setButtonLoading(event.currentTarget, false); }
    });
    $('#btn-validate').addEventListener('click', validateCurrentForm);
    $('#btn-reset-open').addEventListener('click', openResetModal);
    $('#btn-snapshot-refresh').addEventListener('click', loadSnapshots);
    $('#btn-sim-once').addEventListener('click', loadSimOnce);
    $('#btn-sim-concurrent').addEventListener('click', loadSimConcurrent);
    $('#btn-rework-refresh').addEventListener('click', () => loadRework().catch(showError));
  }

  function bindFormEvents() {
    const form = $('#dynamic-form');
    form.addEventListener('input', (event) => {
      const target = event.target;
      if (target.dataset.field) {
        state.values[target.dataset.field] = target.value;
        return;
      }
      if (target.dataset.rowField) {
        const row = findRow(target.dataset.group, target.dataset.row);
        if (row) row.values[target.dataset.rowField] = target.value;
      }
    });
    form.addEventListener('change', (event) => {
      const target = event.target;
      if (target.dataset.field && target.tagName === 'SELECT') {
        state.values[target.dataset.field] = target.value;
        const activeId = target.id;
        FormView.renderAll(schema, state);
        const refocus = document.getElementById(activeId);
        if (refocus) refocus.focus();
      }
      if (target.dataset.attFile) addFilesToRow(target.dataset.attFile, target.files);
    });
    form.addEventListener('click', handleFormClick);
  }

  function findGroup(groupId) {
    return state.groups.find((group) => group.id === groupId);
  }

  function findRow(groupId, rowId) {
    return findGroup(groupId)?.rows.find((row) => row.id === rowId);
  }

  function randomLocalId(prefix) {
    return `${prefix}-local-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  }

  function newBlankRow(groupDef) {
    const row = { id: randomLocalId('row'), values: {}, validation: {}, attachments: [] };
    for (const field of groupDef.fields) {
      row.values[field.id] = field.defaultValue || '';
      row.validation[field.id] = { status: 'untouched' };
    }
    return row;
  }

  function handleFormClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button || !$('#dynamic-form').contains(button)) return;
    const action = button.dataset.action;
    const groupId = button.dataset.group;
    const rowId = button.dataset.row;
    const groupDef = schema.groups.find((group) => group.id === groupId);

    if (action === 'add-row' && groupDef) {
      findGroup(groupId).rows.push(newBlankRow(groupDef));
      FormView.renderGroups(schema, state);
      toast('已新增重复行；稳定行 ID 会进入重置快照。');
    } else if (action === 'remove-row') {
      const group = findGroup(groupId);
      group.rows = group.rows.filter((row) => row.id !== rowId);
      FormView.renderGroups(schema, state);
    } else if (action === 'move-row-up' || action === 'move-row-down') {
      const group = findGroup(groupId);
      const index = group.rows.findIndex((row) => row.id === rowId);
      const targetIndex = action === 'move-row-up' ? index - 1 : index + 1;
      if (index >= 0 && targetIndex >= 0 && targetIndex < group.rows.length) {
        [group.rows[index], group.rows[targetIndex]] = [group.rows[targetIndex], group.rows[index]];
        FormView.renderGroups(schema, state);
      }
    } else if (action === 'add-attachment') {
      addManualAttachment(rowId, groupId);
    } else if (action === 'remove-attachment') {
      removeAttachment(button.dataset.att);
    }
  }

  function addManualAttachment(rowId, groupId) {
    const input = document.querySelector(`[data-att-name="${CSS.escape(rowId)}"]`);
    const name = input?.value.trim();
    if (!name) { toast('请先填写附件名称', 'error'); return; }
    const row = findRow(groupId, rowId);
    if (!row) return;
    row.attachments.push(makeAttachment(name, 0, 'application/octet-stream', { scope: 'groupRow', groupId, rowId }));
    if (input) input.value = '';
    FormView.renderGroups(schema, state);
    toast('已添加附件引用；重置清单和快照会包含它。');
  }

  function addFilesToRow(rowId, files) {
    const input = document.querySelector(`[data-att-file="${CSS.escape(rowId)}"]`);
    const row = state.groups.flatMap((group) => group.rows).find((row) => row.id === rowId);
    if (!row || !files?.length) return;
    for (const file of Array.from(files)) {
      row.attachments.push(makeAttachment(file.name, file.size, file.type || 'application/octet-stream', {
        scope: 'groupRow', groupId: state.groups.find((group) => group.rows.includes(row))?.id, rowId,
      }));
    }
    if (input) input.value = '';
    FormView.renderGroups(schema, state);
    toast(`已登记 ${files.length} 个本地附件引用（仅元数据）。`, 'success');
  }

  function removeAttachment(attachmentId) {
    for (const group of state.groups) {
      for (const row of group.rows) {
        const before = row.attachments.length;
        row.attachments = row.attachments.filter((att) => att.id !== attachmentId);
        if (row.attachments.length !== before) {
          FormView.renderGroups(schema, state);
          return;
        }
      }
    }
    state.attachments = state.attachments.filter((att) => att.id !== attachmentId);
    FormView.renderAll(schema, state);
  }

  function makeAttachment(name, size, mimeType, owner) {
    const id = randomLocalId('att');
    return {
      id, name, size, mimeType,
      reference: `mock-attachment://${owner.scope}/${owner.rowId || owner.fieldId || 'root'}/${encodeURIComponent(name)}`,
      scope: owner.scope, fieldId: owner.fieldId || '', groupId: owner.groupId || '', rowId: owner.rowId || '',
      addedAt: new Date().toISOString(),
    };
  }

  function showError(error) {
    toast(error?.message || String(error), 'error', 7000);
  }

  async function validateCurrentForm() {
    const button = $('#btn-validate');
    setButtonLoading(button, true, '校验中…');
    try {
      const data = await Api.validate(state);
      state.validation = data.validation || state.validation;
      applyIssuesToState(state, data.issues || []);
      FormView.renderAll(schema, state);
      FormView.renderValidationSummary(data.issues || []);
      toast(data.valid ? '表单校验通过' : `发现 ${data.issues.length} 个问题`, data.valid ? 'success' : 'error');
    } catch (error) {
      showError(error);
    } finally {
      setButtonLoading(button, false);
    }
  }

  function applyIssuesToState(target, issues) {
    for (const issue of issues) {
      if (issue.scope === 'field') {
        target.validation[issue.id] = { status: 'invalid', message: issue.message, touched: true };
      } else if (issue.scope === 'groupRow') {
        const row = findRow(issue.groupId, issue.rowId);
        if (row) row.validation[issue.fieldId] = { status: 'invalid', message: issue.message, touched: true };
      }
    }
  }

  function bindModalEvents() {
    const modal = $('#reset-modal');
    $('#btn-modal-close').addEventListener('click', closeResetModal);
    $('#btn-modal-cancel').addEventListener('click', closeResetModal);
    modal.addEventListener('click', (event) => { if (event.target === modal) closeResetModal(); });
    $('#confirm-inventory').addEventListener('change', (event) => {
      $('#btn-modal-confirm').disabled = !event.target.checked;
    });
    $('#btn-modal-confirm').addEventListener('click', confirmAndReset);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.hidden) closeResetModal();
    });
  }

  async function openResetModal() {
    const errorBox = $('#modal-error');
    errorBox.hidden = true;
    errorBox.textContent = '';
    $('#confirm-inventory').checked = false;
    $('#btn-modal-confirm').disabled = true;
    $('#inject-failure').checked = $('#live-fault').checked;
    try {
      const data = await Api.inventory(state);
      FormView.renderInventory(data.inventory);
      $('#reset-modal').hidden = false;
      document.body.style.overflow = 'hidden';
    } catch (error) {
      showError(`无法生成重置清单：${error.message}`);
    }
  }

  function closeResetModal() {
    $('#reset-modal').hidden = true;
    document.body.style.overflow = '';
  }

  async function confirmAndReset() {
    const button = $('#btn-modal-confirm');
    const errorBox = $('#modal-error');
    errorBox.hidden = true;
    const injectFailure = $('#inject-failure').checked || $('#live-fault').checked;
    setButtonLoading(button, true, '创建快照并重置…');
    try {
      const snapshotData = await Api.createSnapshot(state);
      const snapshot = snapshotData.snapshot;
      await loadSnapshots();
      const result = await Api.executeReset(snapshot.id, injectFailure);
      state = result.state;
      FormView.renderAll(schema, state);
      $('#validation-summary').hidden = true;
      closeResetModal();
      await loadSnapshots();
      toast(`重置成功，快照 ${snapshot.id} 可撤销；再次重置会生成新快照。`, 'success', 6500);
      document.getElementById('snapshot-list').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) {
      const restored = error.data?.state;
      if (restored) {
        state = restored;
        FormView.renderAll(schema, state);
        await loadSnapshots();
      }
      errorBox.hidden = false;
      errorBox.textContent = `${error.message}。已恢复重置前的可见值、隐藏字段、重复组顺序、附件引用与校验状态。`;
      toast('重置失败，原输入值已恢复', 'error', 7000);
    } finally {
      setButtonLoading(button, false);
      $('#confirm-inventory').checked = false;
      $('#btn-modal-confirm').disabled = true;
    }
  }

  function bindPanelEvents() {
    $('#snapshot-list').addEventListener('click', async (event) => {
      const button = event.target.closest('[data-action="undo-snapshot"]');
      if (!button) return;
      const snapshotId = button.dataset.id;
      setButtonLoading(button, true, '撤销中…');
      try {
        const data = await Api.undoReset(snapshotId);
        state = data.state;
        FormView.renderAll(schema, state);
        const summary = $('#validation-summary');
        summary.hidden = false;
        summary.className = 'validation-summary ok';
        summary.textContent = `已撤销快照 ${snapshotId}：字段顺序、输入值、附件引用和校验状态均已恢复。`;
        await loadSnapshots();
        toast('撤销完成，快照中的字段顺序与校验已恢复', 'success');
      } catch (error) {
        showError(error);
      } finally {
        setButtonLoading(button, false);
      }
    });
  }

  async function loadSimOnce() {
    const button = $('#btn-sim-once');
    setButtonLoading(button, true, '请求实例…');
    try {
      const data = await Api.simulatorInstance(`ui-once-${Date.now()}`);
      PanelView.renderSimInstance(data);
    } catch (error) { showError(error); }
    finally { setButtonLoading(button, false); }
  }

  async function loadSimConcurrent() {
    const button = $('#btn-sim-concurrent');
    setButtonLoading(button, true, '并发请求中…');
    const started = Date.now();
    try {
      const requests = Array.from({ length: 8 }, (_, index) =>
        Api.simulatorInstance(`ui-concurrent-${started}-${index}`).then((data) => data.instance));
      const instances = await Promise.all(requests);
      const ids = new Set(instances.map((item) => item.instanceId));
      const nonces = new Set(instances.map((item) => item.nonce));
      PanelView.renderSimBatch({
        requested: instances.length, instances,
        uniqueIds: ids.size, uniqueNonces: nonces.size,
        allDistinct: ids.size === instances.length && nonces.size === instances.length,
      });
      toast(ids.size === 8 ? '8 个并发请求返回 8 个不同 Go 实例' : '并发实例存在重复，请检查', ids.size === 8 ? 'success' : 'error');
    } catch (error) { showError(error); }
    finally { setButtonLoading(button, false); }
  }

  function bindReworkSurfaceEvents() {
    const reworkCard = document.querySelector('.rework-card');
    reworkCard.addEventListener('click', handleReworkClick);
    $('#btn-main-submit').addEventListener('click', () => submitSurface('main'));
    $('#btn-note-submit').addEventListener('click', () => submitSurface('note'));
    $('#btn-main-cancel').addEventListener('click', () => cancelSurface('main'));
    $('#btn-note-cancel').addEventListener('click', () => cancelSurface('note'));
    $('#btn-race-start').addEventListener('click', startRace);
    $('#btn-race-cancel').addEventListener('click', cancelRace);
  }

  async function handleReworkClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'restore-checkpoint') {
      const checkpointId = button.dataset.id;
      setButtonLoading(button, true, '返回检查点…');
      try {
        const data = await Api.restoreCheckpoint(checkpointId);
        reworkState = data.state;
        PanelView.renderRework(reworkState);
        toast(`旧结果已归档 ${data.archiveId}；保留已确认选择：${data.preservedConfirmedKeys.join('、') || '无'}`, 'success', 7000);
      } catch (error) { showError(error); }
      finally { setButtonLoading(button, false); }
    }
    if (button.dataset.action === 'confirm-selection') {
      const key = button.dataset.key;
      setButtonLoading(button, true, '确认中…');
      try {
        const data = await Api.confirmSelection(key);
        reworkState = data.state;
        PanelView.renderRework(reworkState);
        toast(`选择 ${key} 已确认并锁定，历史回退不能反向改写`, 'success');
      } catch (error) { showError(error); }
      finally { setButtonLoading(button, false); }
    }
  }

  function setSurfaceStatus(name, className, message) {
    const status = $(`#${surfaceControllers[name].statusId}`);
    status.className = `operation-status op-${className}`;
    status.textContent = message;
  }

  async function submitSurface(name) {
    const config = surfaceControllers[name];
    if (!reworkState) await loadRework();
    const input = $(`#${config.inputId}`);
    const button = $(`#${config.buttonId}`);
    if (config.controller) config.controller.abort();
    const controller = new AbortController();
    config.controller = controller;
    setSurfaceStatus(name, 'pending', '处理中（服务端延迟 1.2 秒），可点击取消…');
    setButtonLoading(button, true, '提交中…');
    if (name === 'main' && !raceBasisBefore) raceBasisBefore = reworkState.basis?.basisHash || '';
    const payload = {
      surfaceId: `surface-${name}`, key: config.key, value: input.value,
      baseVersion: reworkState.version, delayMs: 1200,
    };
    try {
      const data = await Api.reworkEdit(payload, controller.signal);
      reworkState = data.state;
      PanelView.renderRework(reworkState);
      const operation = data.operation;
      setSurfaceStatus(name, operation.status === 'committed' ? 'committed' : 'conflict',
        `${operation.status} · ${operation.id} · ${operation.message || ''}`);
      if (operation.status === 'committed') toast(`改动处 ${name} 已提交，对象版本 v${reworkState.version}`, 'success');
    } catch (error) {
      if (error.name === 'AbortError' || controller.signal.aborted) {
        setSurfaceStatus(name, 'canceled', '已取消处理；该对象的状态依据保留。');
        await loadRework().catch(() => {});
      } else if (error.data?.state) {
        reworkState = error.data.state;
        PanelView.renderRework(reworkState);
        setSurfaceStatus(name, 'conflict', error.data.operation?.message || error.message);
        toast(error.message, 'error', 6500);
      } else {
        setSurfaceStatus(name, 'rejected', error.message);
        showError(error);
      }
    } finally {
      setButtonLoading(button, false);
      config.controller = null;
    }
  }

  function cancelSurface(name) {
    const config = surfaceControllers[name];
    if (config.controller) config.controller.abort();
    setSurfaceStatus(name, 'canceled', '取消信号已发送，等待服务端终止处理…');
    setTimeout(() => loadRework().catch(() => {}), 350);
  }

  async function startRace() {
    raceBasisBefore = reworkState?.basis?.basisHash || '';
    $('#race-note').textContent = `发起前依据哈希 ${raceBasisBefore}；两处将基于 v${reworkState.version} 同时改动。`;
    await Promise.allSettled([submitSurface('main'), submitSurface('note')]);
    const main = $('#main-status').textContent;
    const note = $('#note-status').textContent;
    $('#race-note').textContent = `并发结束：A「${main}」；B「${note}」。版本冲突不会覆盖对象依据。`;
  }

  async function cancelRace() {
    $('#race-note').textContent = '正在取消两处处理并核对状态依据…';
    Object.values(surfaceControllers).forEach((config) => config.controller?.abort());
    try {
      const data = await Api.cancelPending();
      reworkState = data.state;
      PanelView.renderRework(reworkState);
    } catch (error) { showError(error); }
    await new Promise((resolve) => setTimeout(resolve, 450));
    await loadRework().catch(() => {});
    const afterHash = reworkState.basis?.basisHash || '';
    const same = raceBasisBefore && afterHash === raceBasisBefore;
    $('#race-note').textContent = `取消后依据哈希 ${afterHash}，发起前 ${raceBasisBefore}；${same ? '一致，状态依据未被改写' : '请查看审计轨迹'}（版本 v${reworkState.version}）。`;
    toast('两处处理已取消，表单重环节保留该对象的状态依据', 'success', 6500);
    raceBasisBefore = '';
  }
})();
