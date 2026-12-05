// 多步骤表单：渲染、精细失效、可恢复区、附件替换语义。
import { FORM, STEP_MAP } from './schema.js';
import { affectedSteps, depsSatisfied } from './graph.js';
import { getOptions, postValidate } from './api.js';

export function createWizard({ state, graph, persist, toast, refreshSide }) {
  let currentStep = FORM.steps[0].id;
  const optionsCache = {};   // region -> string[]（跨步骤依赖选项缓存）
  const optionsFailed = {};  // region -> 失败原因（展示手动重试入口）
  const optionsLoading = {}; // region -> 是否加载中
  let pendingPick = null;  // 附件选择会话，用于识别“取消替换”

  const navEl = document.getElementById('step-nav');
  const panelEl = document.getElementById('step-panel');

  function statusOf(stepId) {
    return state.status[stepId] || 'editing';
  }

  function validateStep(stepId) {
    const step = STEP_MAP[stepId];
    const errs = {};
    for (const f of step.fields || []) {
      if (f.required && !state.values[stepId]?.[f.id]) errs[f.id] = '必填项为空';
    }
    for (const a of step.attachments || []) {
      if (a.required && !state.attachments[stepId]?.[a.id]?.name) errs[a.id] = '缺少附件';
    }
    for (const c of step.conclusions || []) {
      if (c.required && !state.conclusions[stepId]?.[c.id]) errs[c.id] = '未选择结论';
    }
    return errs;
  }

  function refreshStatus(stepId) {
    if (statusOf(stepId) === 'invalidated') return;
    state.status[stepId] = Object.keys(validateStep(stepId)).length === 0 ? 'valid' : 'editing';
  }

  // 精细失效：仅让依赖图中真实受影响的步骤失效，已填内容进入可恢复区。
  function propagate(sourceKey) {
    for (const target of affectedSteps(graph, sourceKey)) {
      if (statusOf(target) === 'invalidated') continue;
      const snapshot = {
        values: state.values[target] || {},
        attachments: state.attachments[target] || {},
        conclusions: state.conclusions[target] || {},
        invalidatedBy: sourceKey,
        at: new Date().toISOString(),
      };
      const hasContent = Object.keys(snapshot.values).length
        || Object.keys(snapshot.attachments).length
        || Object.keys(snapshot.conclusions).length;
      if (hasContent) state.recovery[target] = snapshot;
      delete state.values[target];
      delete state.attachments[target];
      delete state.conclusions[target];
      state.status[target] = 'invalidated';
      toast(`步骤「${STEP_MAP[target].title}」因 ${sourceKey} 变更而失效，内容已进入可恢复区`);
    }
  }

  function setField(stepId, fieldId, value) {
    state.values[stepId] = { ...state.values[stepId], [fieldId]: value };
    propagate(`field:${stepId}.${fieldId}`);
    refreshStatus(stepId);
    persist();
    renderNav();
    refreshSide();
  }

  function setConclusion(stepId, conclId, value) {
    state.conclusions[stepId] = { ...state.conclusions[stepId], [conclId]: value };
    propagate(`conclusion:${stepId}.${conclId}`);
    refreshStatus(stepId);
    persist();
    renderAll();
    refreshSide();
  }

  function setAttachmentNote(stepId, attachId, note) {
    const slot = state.attachments[stepId]?.[attachId];
    if (!slot) return;
    slot.note = note;
    persist();
  }

  // 用户真正选择了新文件：替换附件并传播失效；备注保留在附件槽位上。
  function applyAttachment(stepId, attachId, file) {
    const prev = state.attachments[stepId]?.[attachId];
    state.attachments[stepId] = {
      ...state.attachments[stepId],
      [attachId]: { name: file.name, size: file.size, note: prev?.note || '' },
    };
    propagate(`attachment:${stepId}.${attachId}`);
    refreshStatus(stepId);
    persist();
    renderAll();
    refreshSide();
    toast(`附件已替换为 ${file.name}，备注已保留`);
  }

  // 取消替换：文件对话框未选出文件，保留旧附件与备注，不触发任何失效。
  function cancelAttachment(stepId, attachId) {
    const slot = state.attachments[stepId]?.[attachId];
    toast(slot?.name
      ? `已取消替换，保留原附件「${slot.name}」及其备注`
      : '已取消选择，未做任何修改');
  }

  function pickAttachment(stepId, attachId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.style.display = 'none';
    document.body.appendChild(input);
    pendingPick = { stepId, attachId, resolved: false, input };
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (pendingPick) pendingPick.resolved = true;
      if (file) applyAttachment(stepId, attachId, file);
      else cancelAttachment(stepId, attachId);
      cleanupPick();
    });
    // 取消对话框不会触发 change：窗口重新聚焦后检测。
    window.addEventListener('focus', detectCancel);
    input.click();
  }

  function detectCancel() {
    setTimeout(() => {
      if (pendingPick && !pendingPick.resolved) {
        cancelAttachment(pendingPick.stepId, pendingPick.attachId);
        cleanupPick();
      }
    }, 400);
  }

  function cleanupPick() {
    window.removeEventListener('focus', detectCancel);
    pendingPick?.input?.remove();
    pendingPick = null;
  }

  // 恢复条件满足后，从可恢复区还原内容并重新校验（客户端 + 服务端复核）。
  async function restoreStep(stepId) {
    const snap = state.recovery[stepId];
    if (!snap) return;
    if (!depsSatisfied(graph, stepId, state)) {
      toast('恢复条件未满足：请先补齐该步骤依赖的前置项');
      return;
    }
    state.values[stepId] = { ...snap.values };
    state.attachments[stepId] = { ...snap.attachments };
    state.conclusions[stepId] = { ...snap.conclusions };
    state.status[stepId] = 'editing';
    delete state.recovery[stepId];

    const errs = validateStep(stepId);
    let serverErrs = {};
    try {
      const res = await postValidate(stepId, state.values[stepId] || {});
      serverErrs = res.errors || {};
    } catch (err) {
      toast(`服务端复核失败：${err.message}（已按本地校验结果暂存）`);
    }
    const merged = { ...errs, ...serverErrs };
    state.status[stepId] = Object.keys(merged).length === 0 ? 'valid' : 'editing';
    persist();
    renderAll();
    refreshSide();
    toast(Object.keys(merged).length === 0
      ? `步骤「${STEP_MAP[stepId].title}」已恢复并通过重新校验`
      : `已恢复，但重新校验未通过：${Object.values(merged).join('；')}`);
  }

  async function loadCityOptions(region) {
    if (!region || optionsCache[region] || optionsLoading[region]) return;
    optionsLoading[region] = true;
    try {
      const data = await getOptions(region, {
        retries: 3,
        onRetry: (n, reason) => toast(`城市选项加载失败（第${n}次）：${reason}，正在重试…`),
      });
      optionsCache[region] = data.options;
      delete optionsFailed[region];
    } catch (err) {
      optionsFailed[region] = err.message;
      toast(`城市选项加载失败：${err.message}`);
    } finally {
      optionsLoading[region] = false;
    }
    if (currentStep === 'step2') renderAll();
  }

  function fieldRow(step, f) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const label = document.createElement('label');
    label.textContent = f.label + (f.required ? ' *' : '');
    label.htmlFor = `f-${step.id}-${f.id}`;
    wrap.appendChild(label);
    const value = state.values[step.id]?.[f.id] || '';
    let input;
    if (f.type === 'select') {
      input = document.createElement('select');
      input.append(new Option('（请选择）', ''));
      for (const o of f.options) input.append(new Option(o, o));
      input.value = value;
      input.addEventListener('change', () => { setField(step.id, f.id, input.value); renderAll(); });
    } else if (f.type === 'dependent-select') {
      input = document.createElement('select');
      const region = state.values.step1?.region;
      const opts = optionsCache[region];
      input.append(new Option(region ? '（请选择）' : '请先完成前置：步骤1.所属区域', ''));
      for (const o of opts || []) input.append(new Option(o, o));
      if (value && opts && !opts.includes(value)) {
        input.append(new Option(`${value}（待重新校验）`, value));
      }
      input.value = value;
      if (region && !opts && !optionsFailed[region]) {
        input.disabled = true;
        loadCityOptions(region);
      }
      input.addEventListener('change', () => { setField(step.id, f.id, input.value); renderAll(); });
      if (region && optionsFailed[region]) {
        const e = document.createElement('div');
        e.className = 'err';
        e.textContent = `选项加载失败：${optionsFailed[region]} `;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'ghost';
        retry.textContent = '重试';
        retry.addEventListener('click', () => {
          delete optionsFailed[region];
          loadCityOptions(region);
        });
        e.appendChild(retry);
        wrap.appendChild(e);
      }
    } else {
      input = document.createElement('input');
      input.type = 'text';
      input.value = value;
      // 文本输入只更新状态与导航徽标，避免重渲染丢失焦点。
      input.addEventListener('input', () => setField(step.id, f.id, input.value));
    }
    input.id = `f-${step.id}-${f.id}`;
    wrap.appendChild(input);
    const errs = validateStep(step.id);
    if (errs[f.id] && statusOf(step.id) !== 'invalidated') {
      const e = document.createElement('div');
      e.className = 'err';
      e.textContent = errs[f.id];
      wrap.appendChild(e);
    }
    return wrap;
  }

  function attachRow(step, a) {
    const wrap = document.createElement('div');
    wrap.className = 'attach';
    const slot = state.attachments[step.id]?.[a.id];
    const meta = document.createElement('div');
    meta.className = 'meta';
    const strong = document.createElement('strong');
    strong.textContent = a.label;
    meta.appendChild(strong);
    const tail = document.createElement('span');
    tail.textContent = slot?.name
      ? `：${slot.name}（${slot.size ?? 0} B）`
      : `：未上传${a.required ? ' *' : ''}`;
    if (!slot?.name) tail.className = 'none';
    meta.appendChild(tail);
    wrap.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost';
    btn.textContent = slot?.name ? '替换附件' : '选择附件';
    btn.addEventListener('click', () => pickAttachment(step.id, a.id));
    wrap.appendChild(btn);

    if (a.note) {
      const note = document.createElement('textarea');
      note.rows = 2;
      note.placeholder = '附件备注（取消替换时与旧附件一并保留）';
      note.value = slot?.note || '';
      note.addEventListener('input', () => setAttachmentNote(step.id, a.id, note.value));
      wrap.appendChild(note);
    }
    return wrap;
  }

  function conclusionRow(step, c) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const label = document.createElement('label');
    label.textContent = c.label + (c.required ? ' *' : '');
    wrap.appendChild(label);
    const sel = document.createElement('select');
    sel.append(new Option('（请选择）', ''));
    for (const o of c.options) sel.append(new Option(o, o));
    sel.value = state.conclusions[step.id]?.[c.id] || '';
    sel.addEventListener('change', () => setConclusion(step.id, c.id, sel.value));
    wrap.appendChild(sel);
    return wrap;
  }

  function renderNav() {
    navEl.innerHTML = '';
    for (const step of FORM.steps) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = step.id === currentStep ? 'active' : '';
      b.textContent = step.title;
      const badge = document.createElement('span');
      const st = statusOf(step.id);
      badge.className = `badge ${st}`;
      badge.textContent = { valid: '有效', editing: '填写中', invalidated: '已失效' }[st];
      b.appendChild(badge);
      if (state.recovery[step.id]) {
        const r = document.createElement('span');
        r.className = 'badge recoverable';
        r.textContent = '可恢复';
        b.appendChild(r);
      }
      b.addEventListener('click', () => { currentStep = step.id; renderAll(); });
      navEl.appendChild(b);
    }
  }

  function renderPanel() {
    panelEl.innerHTML = '';
    const step = STEP_MAP[currentStep];
    const st = statusOf(step.id);

    if (st === 'invalidated') {
      const banner = document.createElement('div');
      banner.className = 'banner invalidated';
      const by = state.recovery[step.id]?.invalidatedBy || '前置项';
      banner.textContent = `本步骤已因 ${by} 变更而失效，原内容已移入可恢复区；未关联步骤的输入、附件与备注均保留。`;
      panelEl.appendChild(banner);
    }
    if (state.recovery[step.id]) {
      const bar = document.createElement('div');
      bar.className = 'banner recover';
      const ok = depsSatisfied(graph, step.id, state);
      bar.textContent = ok ? '检测到可恢复内容，且前置条件已满足。' : '有可恢复内容，但前置条件尚未补齐。';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary';
      btn.textContent = '恢复并重新校验';
      btn.disabled = !ok;
      btn.addEventListener('click', () => restoreStep(step.id));
      bar.appendChild(btn);
      panelEl.appendChild(bar);
    }

    for (const f of step.fields || []) panelEl.appendChild(fieldRow(step, f));
    for (const a of step.attachments || []) panelEl.appendChild(attachRow(step, a));
    for (const c of step.conclusions || []) panelEl.appendChild(conclusionRow(step, c));
  }

  function renderAll() {
    renderNav();
    renderPanel();
  }

  // 预热：若区域已有值（例如从 localStorage 恢复草稿），补齐城市选项。
  if (state.values.step1?.region) loadCityOptions(state.values.step1.region);

  return { renderAll, renderNav, restoreStep };
}
