// 条件字段环节客户端栅栏：与 Go internal/stage.Coordinator 同一语义。
// 关键纪律：只接收选项数据，绝不把远端结果写入 Store.values 草稿；
// 旧代际/跨作用域结果标记 stale 丢弃；缺前置/无数据按明确状态渲染。
window.StageLoader = (() => {
  const FIELD_ID = 'cond_item';
  const state = {
    gen: 0,
    latestGen: 0,
    scopeKey: '',
    options: [],
    status: 'idle',
    message: '',
    events: [],
    seq: 0,
    lastSignature: '',
  };

  function addEvent(kind, payload) {
    state.seq += 1;
    state.events.push({ seq: state.seq, kind, at: new Date().toISOString(), ...payload });
    if (state.events.length > 120) state.events.shift();
    renderLog();
  }

  function renderLog() {
    const box = document.getElementById('stage-event-log');
    if (!box) return;
    box.innerHTML = '';
    const kinds = { request: '请求', applied: '已应用', stale: '已丢弃', result: '结果', status: '状态' };
    for (const ev of [...state.events].reverse()) {
      const li = UI.el('li', { 'data-testid': 'stage-event-item', 'data-kind': ev.kind });
      li.appendChild(UI.el('span', { class: 'ev-seq', text: '#' + ev.seq }));
      li.appendChild(UI.el('span', { class: 'ev-kind kind-' + (ev.kind === 'result' ? 'status' : ev.kind), text: kinds[ev.kind] || ev.kind }));
      const msg = [
        ev.generation ? `gen=${ev.generation}` : '',
        ev.scopeKey ? `scope=${ev.scopeKey}` : '',
        ev.status ? `status=${ev.status}` : '',
        ev.message || '',
      ].filter(Boolean).join(' ｜ ');
      li.appendChild(UI.el('span', { class: 'ev-msg', text: msg }));
      box.appendChild(li);
    }
  }

  function statusPill() {
    const pill = document.getElementById('stage-status');
    if (!pill) return;
    pill.textContent = UI.STATUS_LABEL[state.status] || state.status;
    pill.className = 'pill ' + ({
      ok: 'pill-ok',
      missing_prerequisite: 'pill-warn',
      no_data: 'pill-warn',
      stale: 'pill-danger',
      error: 'pill-danger',
      loading: 'pill-purple',
      waiting: 'pill-warn',
      idle: 'pill-muted',
    }[state.status] || 'pill-muted');
    pill.setAttribute('data-testid', 'stage-status');
    const msg = document.getElementById('stage-message');
    if (msg) msg.textContent = state.message || '';
  }

  function fillSelect(select, options, currentValue, placeholder) {
    if (!select) return;
    const prev = select.value;
    select.innerHTML = '';
    select.appendChild(UI.el('option', { value: '', text: placeholder || '请选择…' }));
    for (const it of options) {
      select.appendChild(UI.el('option', { value: it.value, text: `${it.value} · ${it.label}` }));
    }
    const wanted = currentValue ?? prev;
    if (wanted && Array.from(select.options).some((o) => o.value === wanted)) {
      select.value = wanted;
    } else if (wanted) {
      // 草稿值不在新选项中：保留草稿显示为额外项，绝不静默清空。
      select.appendChild(UI.el('option', { value: wanted, text: `草稿保留：${wanted}（不在当前选项）` }));
      select.value = wanted;
    }
  }

  function renderSlot() {
    statusPill();
    const draft = Store.values[FIELD_ID] ?? '';
    fillSelect(document.getElementById('field-' + FIELD_ID), state.options, draft, '远端选项加载中…');
    fillSelect(document.getElementById('stage-draft-select'), state.options, draft, '选择远端条目（写入草稿）');

    const draftBox = document.getElementById('stage-draft-value');
    if (draftBox) {
      const matched = state.options.find((o) => o.value === draft);
      draftBox.textContent = draft
        ? `草稿值：${draft}${matched ? '（' + matched.label + '）' : '（不在当前选项，仍原样保留）'}`
        : '草稿：（空 —— 未选择任何条目，系统不会伪造默认值）';
      draftBox.setAttribute('data-testid', 'stage-draft-value');
    }
    const chips = document.getElementById('stage-options');
    if (chips) {
      chips.innerHTML = '';
      if (state.status === 'ok' || state.status === 'no_data') {
        for (const it of state.options) {
          chips.appendChild(UI.el('span', {
            class: 'option-chip' + (it.value === draft ? ' selected' : ''),
            text: `${it.value} ${it.label}`,
          }));
        }
        if (state.status === 'no_data' && state.options.length === 0) {
          chips.appendChild(UI.el('span', { class: 'muted', text: '空结果（status=no_data）' }));
        }
      }
    }
  }

  async function fetchWithFence(params) {
    const gen = ++state.gen;
    state.latestGen = gen;
    const scopeKey = `${params.objectId || ''}|${params.filter || ''}`;
    state.scopeKey = scopeKey;
    state.status = 'loading';
    state.message = `请求已发出：对象=${params.objectId || '（空）'}，筛选=“${params.filter || ''}”，gen=${gen}`;
    renderSlot();
    addEvent('request', {
      requestId: `req-${gen}`, generation: gen, scopeKey,
      message: `delay=${params.delayMs || 0}ms prereq=${JSON.stringify(params.prereq || {})}`,
    });

    let res;
    try {
      res = await API.post('/api/cond-field-stage/fetch', {
        stageId: 'cond-field-stage',
        fieldId: FIELD_ID,
        requestId: `req-${gen}`,
        generation: gen,
        objectId: params.objectId || '',
        filter: params.filter || '',
        prereq: params.prereq || {},
        delayMs: params.delayMs || 0,
      });
    } catch (err) {
      state.status = 'error';
      state.message = '数据服务请求失败: ' + err.message;
      addEvent('status', { generation: gen, scopeKey, status: 'error', message: err.message });
      renderSlot();
      return null;
    }

    // 栅栏裁决：迟到 / 跨作用域结果一律丢弃。
    if (res.generation < state.latestGen || res.scopeKey !== state.scopeKey) {
      addEvent('stale', {
        requestId: res.requestId, generation: res.generation, scopeKey: res.scopeKey,
        status: res.status,
        message: `迟到结果被栅栏丢弃（当前 gen=${state.latestGen}，当前 scope=${state.scopeKey}），未触碰草稿`,
      });
      renderSlot();
      return { applied: false, result: res };
    }

    state.status = res.status;
    state.message = res.message || '';
    state.options = res.status === 'ok' || res.status === 'no_data' ? (res.data || []) : [];
    addEvent('applied', {
      requestId: res.requestId, generation: res.generation, scopeKey: res.scopeKey,
      status: res.status, message: res.message || '',
    });
    renderSlot();
    return { applied: true, result: res };
  }

  function paramsFromForm() {
    const field = Store.field(FIELD_ID);
    const src = field?.source || {};
    const prereq = {};
    for (const key of src.prereq || ['region']) {
      prereq[key] = Store.values[key] == null ? '' : String(Store.values[key]);
    }
    return {
      objectId: String(Store.values[src.objectField || 'stage_object'] ?? ''),
      filter: String(Store.values[src.filterField || 'stage_filter'] ?? ''),
      prereq,
    };
  }

  // 表单值变化后的自动同步：签名不变则不重复请求。
  function syncFromForm({ force = false, delayMs = 0 } = {}) {
    const params = paramsFromForm();
    const signature = JSON.stringify(params);
    if (!force && signature === state.lastSignature) return Promise.resolve(null);
    state.lastSignature = signature;
    const missingPrereq = Object.values(params.prereq || {}).some((v) => !String(v == null ? '' : v).trim());
    if (!params.objectId && !missingPrereq) {
      // 对象作用域尚未选择：不发请求、不伪造选项，仅进入等待态。
      state.status = 'waiting';
      state.message = '请先在“条件字段环节”选择业务对象（替换对象）；前置区域缺失时数据服务会返回 missing_prerequisite。';
      state.options = [];
      renderSlot();
      return Promise.resolve(null);
    }
    return fetchWithFence({ ...params, delayMs });
  }

  function bindLab() {
    const objectSel = document.getElementById('race-object');
    const regionSel = document.getElementById('race-region');
    const filterInput = document.getElementById('race-filter');
    const delayInput = document.getElementById('race-delay');

    const objField = Store.field('stage_object');
    if (objectSel && objField) {
      objectSel.appendChild(UI.el('option', { value: '', text: '请选择业务对象（替换对象）' }));
      for (const op of objField.options || []) {
        objectSel.appendChild(UI.el('option', { value: op.value, text: op.label }));
      }
    }
    const regionField = Store.field('region');
    if (regionSel && regionField) {
      regionSel.appendChild(UI.el('option', { value: '', text: '未选择（前置缺失）' }));
      for (const op of regionField.options || []) {
        regionSel.appendChild(UI.el('option', { value: op.value, text: op.label }));
      }
    }
    const syncControlsFromStore = () => {
      if (objectSel) objectSel.value = String(Store.values.stage_object || '');
      if (regionSel) regionSel.value = String(Store.values.region || '');
      if (filterInput) filterInput.value = String(Store.values.stage_filter || '');
      fillSelect(document.getElementById('stage-draft-select'), state.options, Store.values[FIELD_ID] ?? '', '选择远端条目（写入草稿）');
    };
    syncControlsFromStore();

    const readControls = () => ({
      objectId: objectSel?.value || '',
      filter: filterInput?.value || '',
      prereq: { region: regionSel?.value || '' },
      delayMs: Number(delayInput?.value || 0),
    });

    document.getElementById('race-fetch')?.addEventListener('click', async () => {
      const p = readControls();
      Store.setValue('stage_object', p.objectId);
      Store.setValue('stage_filter', p.filter);
      Store.setValue('region', p.prereq.region);
      await Runner.evaluate(true);
      await fetchWithFence(p);
    });

    document.getElementById('race-clear-log')?.addEventListener('click', () => {
      state.events = [];
      state.seq = 0;
      renderLog();
    });

    document.getElementById('race-demo')?.addEventListener('click', () => runScriptedRace(syncControlsFromStore));

    document.getElementById('race-trace-btn')?.addEventListener('click', async () => {
      const pre = document.getElementById('race-trace');
      if (pre) pre.textContent = '拉取中…';
      try {
        const data = await API.get('/api/cond-field-stage/race-trace');
        if (pre) pre.textContent = JSON.stringify(data.trace, null, 2);
        UI.toast('Go 服务端竞态轨迹已拉取', 'ok');
      } catch (err) {
        if (pre) pre.textContent = '拉取失败: ' + err.message;
      }
    });

    document.getElementById('stage-draft-select')?.addEventListener('change', (e) => {
      Store.setValue(FIELD_ID, e.target.value);
      renderSlot();
      Runner.evaluate(true);
    });

    return { syncControlsFromStore };
  }

  // 一键脚本：旧对象慢请求 → 替换对象/筛选 → 新对象快请求 → 旧结果迟到被丢弃。
  async function runScriptedRace(syncControls) {
    UI.toast('开始脚本化竞态：先发出旧作用域慢请求…');
    Store.setValue('region', 'east');
    Store.setValue('stage_object', 'obj_a');
    Store.setValue('stage_filter', '包');
    Store.setValue(FIELD_ID, 'A-01'); // 模拟条件字段环节尚未提交的旧草稿
    syncControls?.();
    Runner.syncInputsFromStore?.();
    Runner.evaluate(true);

    const oldParams = { objectId: 'obj_a', filter: '包', prereq: { region: 'east' }, delayMs: 260 };
    const oldPromise = fetchWithFence(oldParams);

    await new Promise((r) => setTimeout(r, 60));
    Store.setValue('stage_object', 'obj_b');
    Store.setValue('stage_filter', '设备');
    syncControls?.();
    Runner.syncInputsFromStore?.();
    Runner.evaluate(true);

    const newParams = { objectId: 'obj_b', filter: '设备', prereq: { region: 'east' }, delayMs: 70 };
    await fetchWithFence(newParams);
    await oldPromise;
    const draftKept = Store.values[FIELD_ID] === 'A-01';
    UI.toast(draftKept ? '竞态结束：旧结果已丢弃，草稿 A-01 保留' : '警告：草稿被改写！', draftKept ? 'ok' : 'error');
  }

  return {
    FIELD_ID,
    state,
    bindLab,
    renderSlot,
    syncFromForm,
    fetchWithFence,
    runScriptedRace,
  };
})();
