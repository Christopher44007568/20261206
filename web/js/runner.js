// 表单运行器：渲染步骤与字段，调用 Go 编排引擎求值，
// 把显隐/必填/计算值/跳转裁决应用到界面。
window.Runner = (() => {
  let evalTimer = null;

  function renderStepper() {
    const box = document.getElementById('stepper');
    if (!box || !Store.schema) return;
    box.innerHTML = '';
    const steps = Store.orderedSteps();
    const currentIdx = steps.findIndex((s) => s.id === Store.currentStep);
    steps.forEach((s, i) => {
      const item = UI.el('div', {
        class: 'step-item' + (s.id === Store.currentStep ? ' active' : i < currentIdx ? ' done' : ''),
        'data-testid': 'step-item-' + s.id,
        role: 'button', tabindex: '0',
        onclick: () => goToStep(s.id),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') goToStep(s.id); },
      });
      item.appendChild(UI.el('span', { class: 'step-num', text: String(i + 1) }));
      const txt = UI.el('div');
      txt.appendChild(UI.el('div', { class: 'step-title-txt', text: s.title }));
      const fieldCount = Store.fieldsOfStep(s.id).length;
      txt.appendChild(UI.el('div', { class: 'step-sub', text: fieldCount + ' 个字段' }));
      item.appendChild(txt);
      box.appendChild(item);
    });
  }

  function renderField(f) {
    const wrap = UI.el('div', { class: 'field', 'data-field-id': f.id, id: 'wrap-' + f.id });
    const label = UI.el('label', { class: 'field-label', for: 'field-' + f.id });
    label.appendChild(document.createTextNode(f.label));
    if (f.computed) label.appendChild(UI.el('span', { class: 'badge badge-computed', text: '计算值' }));
    if (f.source) label.appendChild(UI.el('span', { class: 'badge badge-remote', text: '远端数据' }));
    if (f.hidden) label.appendChild(UI.el('span', { class: 'badge badge-cond', text: '条件控制' }));
    const star = UI.el('span', { class: 'req-star', id: 'star-' + f.id, text: '*', hidden: f.required ? false : true });
    label.appendChild(star);
    wrap.appendChild(label);

    let control;
    const common = { class: 'input', id: 'field-' + f.id, 'data-field': f.id };
    if (f.type === 'select') {
      control = UI.el('select', common);
      control.appendChild(UI.el('option', { value: '', text: '请选择…' }));
      if (!f.source) {
        for (const op of f.options || []) {
          control.appendChild(UI.el('option', { value: op.value, text: op.label }));
        }
      }
      control.addEventListener('change', onInput);
    } else {
      control = UI.el('input', {
        ...common,
        type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text',
        step: f.type === 'number' ? 'any' : undefined,
        placeholder: f.placeholder || '',
      });
      control.addEventListener('input', onInput);
    }
    if (f.computed) control.setAttribute('readonly', 'readonly');
    wrap.appendChild(control);

    if (f.unit) wrap.appendChild(UI.el('div', { class: 'field-status-line', text: '单位：' + f.unit }));
    wrap.appendChild(UI.el('div', { class: 'field-error', id: 'error-' + f.id, 'data-testid': 'field-error-' + f.id }));
    wrap.appendChild(UI.el('div', { class: 'field-status-line', id: 'status-' + f.id }));
    return wrap;
  }

  function renderForm() {
    const form = document.getElementById('dynamic-form');
    if (!form) return;
    form.innerHTML = '';
    const step = Store.step(Store.currentStep);
    document.getElementById('step-title').textContent = step ? step.title : '';
    const desc = document.getElementById('step-desc');
    if (desc) desc.textContent = step ? '步骤 ' + (Store.orderedSteps().findIndex((s) => s.id === step.id) + 1) + ' / ' + Store.orderedSteps().length : '';
    for (const f of Store.fieldsOfStep(Store.currentStep)) {
      form.appendChild(renderField(f));
    }
    syncInputsFromStore();
    StageLoader.renderSlot();
    const banner = document.getElementById('jump-banner');
    if (banner) banner.hidden = true;
  }

  function onInput(e) {
    const id = e.target.getAttribute('data-field');
    Store.setValue(id, e.target.value);
    if (id === StageLoader.FIELD_ID) StageLoader.renderSlot();
    scheduleEvaluate();
  }

  function syncInputsFromStore() {
    for (const f of Store.schema?.fields || []) {
      const control = document.getElementById('field-' + f.id);
      if (!control) continue;
      if (document.activeElement === control) continue;
      const v = Store.values[f.id];
      control.value = v === undefined || v === null ? '' : String(v);
    }
  }

  function scheduleEvaluate() {
    clearTimeout(evalTimer);
    evalTimer = setTimeout(() => evaluate(false), 120);
  }

  async function evaluate(immediate = false) {
    if (!Store.schema) return null;
    try {
      const data = await API.post('/api/evaluate', { values: Store.values, fromStep: Store.currentStep });
      Store.evaluation = data.evaluation;
      applyStates(data.evaluation);
      renderEvalSummary(data.evaluation);
      await StageLoader.syncFromForm();
      return data.evaluation;
    } catch (err) {
      UI.toast('编排求值失败：' + err.message, 'error');
      return null;
    }
  }

  function formatComputed(value, f) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') {
      return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
    }
    return String(value) + (f.unit && f.type === 'number' ? ' ' + f.unit : '');
  }

  function applyStates(ev) {
    for (const f of Store.schema.fields) {
      const st = ev.states[f.id];
      if (!st) continue;
      const wrap = document.getElementById('wrap-' + f.id);
      const control = document.getElementById('field-' + f.id);
      const errBox = document.getElementById('error-' + f.id);
      const statusLine = document.getElementById('status-' + f.id);
      const star = document.getElementById('star-' + f.id);
      if (wrap) wrap.hidden = !st.visible;
      if (star) star.hidden = !st.required;
      if (control) {
        if (f.computed) {
          control.value = formatComputed(st.value, f);
        } else if (f.source) {
          if (document.activeElement !== control) {
            const v = Store.values[f.id];
            control.value = v === undefined || v === null ? '' : String(v);
          }
        } else if (document.activeElement !== control) {
          const v = Store.values[f.id];
          control.value = v === undefined || v === null ? '' : String(v);
        }
      }
      if (errBox) errBox.textContent = ev.errors[f.id] || '';
      if (wrap) wrap.classList.toggle('invalid', Boolean(ev.errors[f.id]));
      if (statusLine) {
        if (f.computed) {
          statusLine.className = 'field-status-line ' + (st.state === 'ok' ? 'ok' : st.state === 'blocked' ? 'warn' : 'err');
          statusLine.textContent = st.state === 'ok' ? '由规则自动计算' : (st.message || '计算未产出');
        } else if (f.source) {
          statusLine.className = 'field-status-line';
          statusLine.textContent = st.visible ? '选项来自条件字段环节数据服务（代际栅栏保护草稿）' : '前置条件未满足，字段隐藏';
        } else if (st.message) {
          statusLine.className = 'field-status-line err';
          statusLine.textContent = st.message;
        } else {
          statusLine.textContent = '';
          statusLine.className = 'field-status-line';
        }
      }
    }
    const banner = document.getElementById('jump-banner');
    if (banner) {
      const j = ev.jump;
      if (j && j.jumped) {
        banner.hidden = false;
        banner.textContent = `⚡ 命中跳转规则 ${j.ruleId}：${j.note || ''} ｜ 下一步将跳转至「${Store.step(j.toStep)?.title || j.toStep}」`;
      } else {
        banner.hidden = true;
        banner.textContent = '';
      }
    }
  }

  function renderEvalSummary(ev) {
    const box = document.getElementById('eval-summary');
    if (!box) return;
    box.innerHTML = '';
    const states = Object.values(ev.states);
    const visibleCount = states.filter((s) => s.visible).length;
    const missing = Object.entries(ev.errors);
    box.appendChild(row('可见字段', `${visibleCount} / ${states.length}`));
    box.appendChild(row('校验状态', ev.valid ? '全部通过' : `${missing.length} 项未完成`, ev.valid ? 'ok' : 'danger'));
    if (missing.length) {
      box.appendChild(UI.el('div', { class: 'muted', text: missing.map(([id, msg]) => msg).join('；') }));
    }
    const computed = Store.schema.fields.filter((f) => f.computed);
    for (const f of computed) {
      const st = ev.states[f.id];
      box.appendChild(row('计算 · ' + f.label, st && st.value !== null && st.value !== undefined ? formatComputed(st.value, f) : '（前置缺失）', st?.state === 'blocked' ? 'warn' : 'purple'));
    }
    if (ev.jump?.jumped) {
      box.appendChild(row('跳转裁决', `${ev.jump.ruleId} → ${Store.step(ev.jump.toStep)?.title || ev.jump.toStep}`, 'purple'));
    } else {
      box.appendChild(row('跳转裁决', '当前步骤无命中跳转', 'muted'));
    }
  }

  function row(k, v, kind) {
    const r = UI.el('div', { class: 'eval-row' });
    r.appendChild(UI.el('span', { class: 'k', text: k }));
    r.appendChild(UI.el('span', { class: kind ? 'pill pill-' + kind : '', text: String(v) }));
    return r;
  }

  async function goToStep(id) {
    if (!Store.step(id)) return;
    Store.currentStep = id;
    renderStepper();
    renderForm();
    await evaluate(true);
    document.querySelector('.form-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function currentStepErrorIDs(ev) {
    const ids = new Set(Store.fieldsOfStep(Store.currentStep).map((f) => f.id));
    return Object.keys(ev.errors || {}).filter((id) => ids.has(id));
  }

  async function next() {
    const ev = await evaluate(true);
    if (!ev) return;
    const stepErrors = currentStepErrorIDs(ev);
    if (stepErrors.length) {
      UI.toast('当前步骤还有必填项未完成：' + stepErrors.map((id) => Store.field(id)?.label || id).join('、'), 'error');
      const first = document.getElementById('wrap-' + stepErrors[0]);
      first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (ev.jump?.jumped) {
      UI.toast(`按跳转规则 ${ev.jump.ruleId} 跳转`, 'ok');
      await goToStep(ev.jump.toStep);
      return;
    }
    const steps = Store.orderedSteps();
    const idx = steps.findIndex((s) => s.id === Store.currentStep);
    if (idx < steps.length - 1) await goToStep(steps[idx + 1].id);
    else UI.toast('已是最后一步，请点击“提交答案”');
  }

  async function prev() {
    const steps = Store.orderedSteps();
    const idx = steps.findIndex((s) => s.id === Store.currentStep);
    if (idx > 0) await goToStep(steps[idx - 1].id);
  }

  async function submit() {
    const ev = await evaluate(true);
    if (!ev) return;
    if (!ev.valid) {
      const firstId = Object.keys(ev.errors)[0];
      const f = Store.field(firstId);
      if (f && f.stepId !== Store.currentStep) {
        await goToStep(f.stepId);
      }
      UI.toast('存在未通过的必填校验，无法提交：' + (f?.label || firstId), 'error');
      return;
    }
    try {
      const data = await API.post('/api/answers/submit', { values: Store.values, stepId: Store.currentStep });
      UI.toast('答案已提交（记录 ' + data.record.id + '），历史答案持久保留', 'ok');
      window.History?.reload();
    } catch (err) {
      if (err.status === 422 && err.data?.evaluation) {
        applyStates(err.data.evaluation);
        renderEvalSummary(err.data.evaluation);
      }
      UI.toast('提交被服务端校验拒绝：' + err.message, 'error');
    }
  }

  function rerender() {
    renderStepper();
    renderForm();
    evaluate(true);
  }

  function bindActions() {
    document.getElementById('next-step')?.addEventListener('click', next);
    document.getElementById('prev-step')?.addEventListener('click', prev);
    document.getElementById('submit-form')?.addEventListener('click', submit);
  }

  return { renderStepper, renderForm, evaluate, rerender, goToStep, syncInputsFromStore, bindActions };
})();
