// 规则编排设计器：字段/规则清单、删除字段与修改条件的影响分析入口、
// 依赖图渲染（环边高亮）。所有变更都先经 Go 服务分析并弹出确认框。
window.GraphView = (() => {
  const NODE_W = 158;
  const NODE_H = 46;
  const COL_GAP = 210;
  const ROW_GAP = 82;

  function cycleRuleSet(cycles) {
    const set = new Set();
    for (const c of cycles || []) for (const rid of c.edgeRules || []) set.add(rid);
    return set;
  }

  function levels(graph) {
    const adj = new Map();
    for (const e of graph.edges) {
      if (!adj.has(e.from)) adj.set(e.from, []);
      adj.get(e.from).push(e.to);
    }
    const level = new Map();
    const visiting = new Set();
    function depth(n) {
      if (level.has(n)) return level.get(n);
      if (visiting.has(n)) return 0; // 环内兜底
      visiting.add(n);
      let d = 0;
      for (const to of adj.get(n) || []) d = Math.max(d, depth(to) + 1);
      visiting.delete(n);
      level.set(n, d);
      return d;
    }
    for (const n of graph.nodes) depth(n);
    return level;
  }

  function renderSVG(container, graph, cycles) {
    if (!container) return;
    container.innerHTML = '';
    if (!graph || !graph.nodes.length) {
      container.appendChild(UI.el('div', { class: 'empty-state', text: '暂无依赖节点' }));
      return;
    }
    const lvl = levels(graph);
    const cols = new Map();
    for (const n of graph.nodes) {
      const d = lvl.get(n) || 0;
      if (!cols.has(d)) cols.set(d, []);
      cols.get(d).push(n);
    }
    const pos = new Map();
    let maxRows = 1;
    for (const [d, nodes] of cols) {
      maxRows = Math.max(maxRows, nodes.length);
      nodes.forEach((n, i) => pos.set(n, { x: 24 + d * COL_GAP, y: 24 + i * ROW_GAP }));
    }
    const maxLevel = Math.max(...cols.keys());
    const width = 24 + (maxLevel + 1) * COL_GAP + 20;
    const height = 24 + maxRows * ROW_GAP + 10;
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', Math.min(width, 1100));
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const cycRules = cycleRuleSet(cycles);
    for (const e of graph.edges) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) continue;
      const x1 = a.x + NODE_W;
      const y1 = a.y + NODE_H / 2;
      const x2 = b.x;
      const y2 = b.y + NODE_H / 2;
      const mx = (x1 + x2) / 2;
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2 - 4} ${y2}`);
      path.setAttribute('class', 'graph-edge' + (cycRules.has(e.ruleId) ? ' cycle-edge' : ''));
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `${e.from} → ${e.to} [${e.kind}] ${e.ruleId}`;
      path.appendChild(title);
      svg.appendChild(path);
    }
    for (const n of graph.nodes) {
      const p = pos.get(n);
      const g = document.createElementNS(svgNS, 'g');
      g.setAttribute('class', 'graph-node');
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', p.x);
      rect.setAttribute('y', p.y);
      rect.setAttribute('width', NODE_W);
      rect.setAttribute('height', NODE_H);
      g.appendChild(rect);
      const text = document.createElementNS(svgNS, 'text');
      text.setAttribute('x', p.x + 10);
      text.setAttribute('y', p.y + 20);
      text.textContent = n.length > 18 ? n.slice(0, 17) + '…' : n;
      g.appendChild(text);
      const sub = document.createElementNS(svgNS, 'text');
      sub.setAttribute('x', p.x + 10);
      sub.setAttribute('y', p.y + 36);
      sub.setAttribute('fill', '#6b7688');
      sub.textContent = (Store.field(n)?.label || '').slice(0, 12);
      g.appendChild(sub);
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = n + '（' + (Store.field(n)?.label || '') + '）';
      g.appendChild(title);
      svg.appendChild(g);
    }
    container.appendChild(svg);
  }

  function renderChips(container, graph, cycles) {
    if (!container) return;
    container.innerHTML = '';
    const cycRules = cycleRuleSet(cycles);
    if (!graph?.edges?.length) {
      container.appendChild(UI.el('div', { class: 'muted', text: '无依赖边' }));
      return;
    }
    for (const e of graph.edges) {
      container.appendChild(UI.el('span', {
        class: 'edge-chip' + (cycRules.has(e.ruleId) ? ' cycle' : ''),
        text: `${e.from} → ${e.to} 〔${e.kind}·${e.ruleId}〕`,
      }));
    }
  }

  return { renderSVG, renderChips, refresh };

  async function refresh() {
    try {
      const data = await API.get('/api/graph');
      renderSVG(document.getElementById('graph-view'), data.graph, data.cycles);
      renderChips(document.getElementById('mini-graph'), data.graph, data.cycles);
    } catch (err) {
      const gv = document.getElementById('graph-view');
      if (gv) gv.innerHTML = `<div class="empty-state">图加载失败：${UI.esc(err.message)}</div>`;
    }
  }
})();

window.Designer = (() => {
  function proposeChange(change) {
    return API.post('/api/schema/propose', change).then(
      (data) => { App.showImpact(data.report); return data.report; },
      (err) => {
        if (err.status === 422 && err.data?.report) {
          App.showImpact(err.data.report);
          return err.data.report;
        }
        UI.toast('影响分析失败：' + err.message, 'error');
        throw err;
      },
    );
  }

  function renderOverview() {
    const box = document.getElementById('schema-overview');
    if (!box || !Store.schema) return;
    box.innerHTML = '';
    for (const step of Store.orderedSteps()) {
      const group = UI.el('div', { class: 'schema-group', 'data-testid': 'schema-group-' + step.id });
      group.appendChild(UI.el('div', { class: 'schema-group-title', text: step.title + '（' + step.id + '）' }));
      for (const f of Store.fieldsOfStep(step.id)) {
        const row = UI.el('div', { class: 'field-row', 'data-testid': 'field-row-' + f.id });
        row.appendChild(UI.el('span', { class: 'fid', text: f.id }));
        row.appendChild(UI.el('span', { class: 'flabel', text: f.label }));
        if (f.computed) row.appendChild(UI.el('span', { class: 'badge badge-computed', text: '计算' }));
        if (f.source) row.appendChild(UI.el('span', { class: 'badge badge-remote', text: '远端' }));
        if (f.hidden) row.appendChild(UI.el('span', { class: 'badge badge-cond', text: '默认隐藏' }));
        row.appendChild(UI.el('span', { class: 'spacer' }));
        const del = UI.el('button', {
          class: 'btn btn-sm btn-danger-ghost',
          'data-testid': 'delete-field-' + f.id,
          text: '删除字段',
          onclick: () => confirmDeleteField(f),
        });
        row.appendChild(del);
        group.appendChild(row);
      }
      box.appendChild(group);
    }

    box.appendChild(UI.el('div', { class: 'schema-group-title', text: '编排规则（' + Store.schema.rules.length + '）' }));
    for (const r of Store.schema.rules) {
      box.appendChild(renderRuleRow(r));
    }
  }

  function renderRuleRow(r) {
    const row = UI.el('div', { class: 'rule-row', 'data-testid': 'rule-row-' + r.id });
    const head = UI.el('div', { class: 'rule-head' });
    head.appendChild(UI.el('span', { class: 'kind-tag kind-' + r.kind, text: UI.KIND_LABEL[r.kind] || r.kind }));
    head.appendChild(UI.el('span', { class: 'rid', text: r.id }));
    const targetDesc = r.kind === 'jump'
      ? `${r.fromStep} ⇒ ${r.toStep}`
      : '目标：' + (Store.field(r.target)?.label || r.target);
    head.appendChild(UI.el('span', { class: 'muted', text: targetDesc }));
    head.appendChild(UI.el('span', { class: 'spacer' }));
    row.appendChild(head);
    const expr = r.kind === 'compute' ? r.formula : r.when;
    if (expr) row.appendChild(UI.el('div', { class: 'rule-expr', 'data-testid': 'rule-expr-' + r.id, text: expr }));
    if (r.note) row.appendChild(UI.el('div', { class: 'muted', text: r.note }));

    const actions = UI.el('div', { class: 'rule-actions' });
    const editBtn = UI.el('button', {
      class: 'btn btn-sm btn-secondary', 'data-testid': 'edit-rule-' + r.id,
      text: r.kind === 'compute' ? '修改公式' : '修改条件',
      onclick: () => showInlineEditor(row, r),
    });
    const delBtn = UI.el('button', {
      class: 'btn btn-sm btn-danger-ghost', 'data-testid': 'delete-rule-' + r.id,
      text: '删除规则',
      onclick: () => proposeChange({ type: 'delete_rule', ruleId: r.id }),
    });
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    row.appendChild(actions);
    return row;
  }

  function showInlineEditor(row, r) {
    const existing = row.querySelector('.inline-edit');
    if (existing) { existing.remove(); return; }
    const isCompute = r.kind === 'compute';
    const editor = UI.el('div', { class: 'inline-edit', 'data-testid': 'inline-edit-' + r.id });
    const input = UI.el('input', {
      class: 'input',
      'data-testid': 'inline-expr-' + r.id,
      value: isCompute ? r.formula : (r.when || ''),
      placeholder: isCompute ? '计算公式，如 amount * tax_rate / 100' : '条件表达式，如 form_type == "team"',
    });
    const save = UI.el('button', {
      class: 'btn btn-sm btn-primary', 'data-testid': 'inline-save-' + r.id, text: '提交影响分析',
      onclick: async () => {
        const value = input.value.trim();
        if (!value) { UI.toast('表达式不能为空', 'error'); return; }
        const patch = isCompute ? { formula: value } : { when: value };
        await proposeChange({ type: 'update_rule', ruleId: r.id, patch });
      },
    });
    const cancel = UI.el('button', {
      class: 'btn btn-sm btn-ghost', text: '取消',
      onclick: () => editor.remove(),
    });
    editor.appendChild(input);
    editor.appendChild(save);
    editor.appendChild(cancel);
    row.appendChild(editor);
    input.focus();
  }

  function confirmDeleteField(f) {
    // 直接进入“影响清单 + 循环校验”弹窗：用户在弹窗中确认后才真正落盘。
    proposeChange({ type: 'delete_field', fieldId: f.id, reason: '界面删除字段' });
  }

  function populateRuleForm() {
    const targetSel = document.getElementById('new-rule-target');
    const fromSel = document.getElementById('new-rule-from');
    const toSel = document.getElementById('new-rule-to');
    if (targetSel) {
      targetSel.innerHTML = '';
      for (const f of Store.schema?.fields || []) {
        targetSel.appendChild(UI.el('option', { value: f.id, text: `${f.label}（${f.id}）` }));
      }
    }
    const fillSteps = (sel, withEmpty) => {
      if (!sel) return;
      sel.innerHTML = '';
      if (withEmpty) sel.appendChild(UI.el('option', { value: '', text: '请选择步骤' }));
      for (const s of Store.orderedSteps()) sel.appendChild(UI.el('option', { value: s.id, text: `${s.title}（${s.id}）` }));
    };
    fillSteps(fromSel, false);
    fillSteps(toSel, false);
    toggleRuleFormKind();
  }

  function toggleRuleFormKind() {
    const kind = document.getElementById('new-rule-kind')?.value;
    const isJump = kind === 'jump';
    const isCompute = kind === 'compute';
    document.getElementById('target-label')?.toggleAttribute('hidden', isJump);
    document.getElementById('from-step-label')?.toggleAttribute('hidden', !isJump);
    document.getElementById('to-step-label')?.toggleAttribute('hidden', !isJump);
    document.getElementById('when-label')?.toggleAttribute('hidden', isCompute);
    document.getElementById('formula-label')?.toggleAttribute('hidden', !isCompute);
  }

  function bindRuleForm() {
    document.getElementById('new-rule-kind')?.addEventListener('change', toggleRuleFormKind);
    document.getElementById('add-rule-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const kind = document.getElementById('new-rule-kind').value;
      const note = document.getElementById('new-rule-note').value.trim();
      const id = 'R-UI-' + Date.now().toString(36).toUpperCase();
      const rule = { id, kind, enabled: true, note };
      if (kind === 'jump') {
        rule.fromStep = document.getElementById('new-rule-from').value;
        rule.toStep = document.getElementById('new-rule-to').value;
        rule.when = document.getElementById('new-rule-when').value.trim();
        if (!rule.fromStep || !rule.toStep || !rule.when) { UI.toast('跳转规则需要来源/目标步骤与条件', 'error'); return; }
      } else if (kind === 'compute') {
        rule.target = document.getElementById('new-rule-target').value;
        rule.formula = document.getElementById('new-rule-formula').value.trim();
        if (!rule.target || !rule.formula) { UI.toast('计算规则需要目标字段与公式', 'error'); return; }
      } else {
        rule.target = document.getElementById('new-rule-target').value;
        rule.when = document.getElementById('new-rule-when').value.trim();
        if (!rule.target || !rule.when) { UI.toast('规则需要目标字段与条件表达式', 'error'); return; }
      }
      await proposeChange({ type: 'add_rule', rule });
    });

    document.getElementById('cycle-demo-btn')?.addEventListener('click', () => {
      proposeChange({
        type: 'add_rule',
        rule: {
          id: 'R-CYCLE-DEMO', kind: 'compute', target: 'form_type', enabled: true,
          formula: 'approval_level', note: '演示：让 form_type 的计算依赖 approval_level，闭合 amount→approval_level→form_type→amount',
        },
      });
    });
  }

  function renderAll() {
    renderOverview();
    populateRuleForm();
    GraphView.refresh();
  }

  return { renderAll, proposeChange, bindRuleForm };
})();
