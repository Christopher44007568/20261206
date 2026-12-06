// 应用入口：标签页、健康状态、影响确认弹窗、提案确认/放弃与启动引导。
window.App = (() => {
  let currentReport = null;

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    if (name === 'designer') Designer.renderAll();
    if (name === 'history') History.reload();
    if (name === 'stage') StageLoader.renderSlot();
    if (name === 'runner') Runner.renderStepper();
  }

  function bindTabs() {
    document.querySelectorAll('.tab').forEach((t) => {
      t.addEventListener('click', () => switchTab(t.dataset.tab));
    });
  }

  function groupBlock(title, items, kind) {
    items = items || [];
    const group = UI.el('div', { class: 'impact-group', 'data-testid': 'impact-group-' + kind });
    const head = UI.el('div', { class: 'impact-group-head' });
    head.appendChild(UI.el('span', { class: 'kind-tag kind-' + kind, text: title }));
    head.appendChild(UI.el('span', { class: 'pill pill-muted', text: items.length + ' 条', 'data-testid': 'impact-count-' + kind }));
    group.appendChild(head);
    const body = UI.el('div', { class: 'impact-group-body', 'data-testid': 'impact-body-' + kind });
    if (!items.length) {
      body.appendChild(UI.el('div', { class: 'muted', text: '本次变更未直接/间接影响该类规则' }));
    }
    for (const ar of items) body.appendChild(renderImpactItem(ar));
    group.appendChild(body);
    return group;
  }

  function renderImpactItem(ar) {
    const item = UI.el('div', { class: 'impact-item', 'data-testid': 'impact-rule-' + ar.rule.id });
    const line = UI.el('div');
    line.appendChild(UI.el('span', { class: 'rid', text: ar.rule.id + ' ' }));
    line.appendChild(UI.el('span', {
      class: 'resolution resolution-' + ar.resolution,
      'data-testid': 'resolution-' + ar.rule.id,
      text: resolutionText(ar.resolution),
    }));
    const target = ar.rule.kind === 'jump'
      ? `${ar.rule.fromStep} → ${ar.rule.toStep}`
      : '目标 ' + (Store.field(ar.rule.target)?.label || ar.rule.target);
    line.appendChild(document.createTextNode(' ｜ ' + target));
    item.appendChild(line);
    const expr = ar.rule.kind === 'compute' ? ar.rule.formula : ar.rule.when;
    if (expr) item.appendChild(UI.el('div', { class: 'rule-expr', text: expr }));
    if (ar.before && ar.after && (ar.before.when !== ar.after.when || ar.before.formula !== ar.after.formula)) {
      const oldExpr = ar.before.kind === 'compute' ? ar.before.formula : ar.before.when;
      item.appendChild(UI.el('div', { class: 'why', html: '原值：<code>' + UI.esc(oldExpr || '（空）') + '</code>' }));
    }
    item.appendChild(UI.el('div', { class: 'why', 'data-testid': 'impact-reason-' + ar.rule.id, text: ar.reason }));
    return item;
  }

  function resolutionText(r) {
    return { modify: '修改', keep: '重新求值', remove_rule: '移除规则·解除引用', add: '新增', detach_source: '剥离引用' }[r] || r;
  }

  function showImpact(report) {
    currentReport = report;
    const modal = document.getElementById('impact-modal');
    const body = document.getElementById('impact-body');
    const note = document.getElementById('impact-draft-note');
    const confirmBtn = document.getElementById('confirm-change');
    const discardBtn = document.getElementById('discard-change');
    body.innerHTML = '';

    const changeLabel = {
      delete_field: '删除字段', update_rule: '修改条件/规则', add_rule: '新增规则',
      delete_rule: '删除规则', update_field: '修改字段',
    }[report.change?.type] || '编排变更';
    document.getElementById('impact-title').textContent = report.blocked
      ? '变更被阻止：存在循环依赖或非法引用'
      : '变更影响确认 · ' + changeLabel;
    if (note) note.textContent = report.draft?.note || '';

    if (report.blocked) {
      const reasons = UI.el('div', { class: 'block-reasons', 'data-testid': 'block-reasons' });
      for (const why of report.blockReasons || []) reasons.appendChild(UI.el('div', { text: '• ' + why }));
      body.appendChild(reasons);
      for (const cyc of report.cyclePaths || []) {
        const box = UI.el('div', { class: 'cycle-box', 'data-testid': 'cycle-path-box' });
        box.appendChild(UI.el('div', { style: 'font-weight:700;color:var(--danger);margin-bottom:6px', text: '闭合依赖路径（循环依赖）' }));
        box.appendChild(UI.el('div', { class: 'cycle-path-chain', 'data-testid': 'cycle-path', text: cyc.nodes.join(' → ') }));
        box.appendChild(UI.el('div', { class: 'cycle-rules', text: '路径上的规则/边：' + (cyc.edgeRules || []).join('  →  ') }));
        box.appendChild(UI.el('div', { class: 'muted', style: 'margin-top:6px', text: '请调整条件/公式打断该闭合路径后再提交；已提交 schema 与字段草稿均未改动。' }));
        body.appendChild(box);
      }
      if (!(report.cyclePaths || []).length) {
        body.appendChild(UI.el('div', { class: 'muted', text: '请根据上述原因修正后重试。' }));
      }
      confirmBtn.style.display = 'none';
      discardBtn.textContent = '关闭';
    } else {
      confirmBtn.style.display = '';
      confirmBtn.disabled = false;
      discardBtn.textContent = '放弃 · 恢复原状';

      const summary = UI.el('div', { class: 'impact-summary', 'data-testid': 'impact-summary' });
      for (const [key, label] of [['visibility', '显隐'], ['required', '必填'], ['compute', '计算值'], ['jump', '跳转']]) {
        summary.appendChild(UI.el('span', {
          class: 'pill pill-' + (key === 'jump' ? 'purple' : key === 'compute' ? 'purple' : key === 'required' ? 'danger' : 'ok'),
          text: `${label} ${report.summary[key] || 0}`,
          'data-testid': 'impact-summary-' + key,
        }));
      }
      summary.appendChild(UI.el('span', { class: 'pill pill-muted', text: '受影响规则合计 ' + report.summary.total }));
      body.appendChild(summary);

      for (const d of report.detachments || []) {
        body.appendChild(UI.el('div', { class: 'detach-box', 'data-testid': 'detachment-' + d.fieldId, text: '🔗 ' + d.detail }));
      }

      body.appendChild(groupBlock('条件显隐规则', report.affected.visibility, 'visibility'));
      body.appendChild(groupBlock('条件必填规则', report.affected.required, 'required'));
      body.appendChild(groupBlock('计算值规则', report.affected.compute, 'compute'));
      body.appendChild(groupBlock('步骤跳转规则', report.affected.jump, 'jump'));
    }
    modal.hidden = false;
  }

  function closeImpact() {
    document.getElementById('impact-modal').hidden = true;
    currentReport = null;
  }

  async function confirmProposal() {
    const report = currentReport;
    if (!report || report.blocked || !report.proposalId) return;
    const btn = document.getElementById('confirm-change');
    btn.disabled = true;
    try {
      const data = await API.post('/api/schema/confirm', { proposalId: report.proposalId, values: Store.values });
      closeImpact();
      applyConfirmedSchema(data.schema, data.evaluation);
      UI.toast('变更已确认应用；已用原有值重新执行显隐/必填/计算/跳转校验', 'ok');
    } catch (err) {
      btn.disabled = false;
      UI.toast('确认失败：' + err.message, 'error');
    }
  }

  async function discardProposal() {
    const report = currentReport;
    if (!report) { closeImpact(); return; }
    if (report.blocked || !report.proposalId) { closeImpact(); return; }
    const btn = document.getElementById('discard-change');
    btn.disabled = true;
    try {
      const data = await API.post('/api/schema/discard', { proposalId: report.proposalId });
      closeImpact();
      applyConfirmedSchema(data.schema, data.evaluation);
      UI.toast('已放弃暂存变更，恢复原条件并对原有值重新校验', 'ok');
    } catch (err) {
      btn.disabled = false;
      UI.toast('放弃失败：' + err.message, 'error');
    }
  }

  function applyConfirmedSchema(schema, evaluation) {
    Store.schema = schema;
    if (evaluation) Store.evaluation = evaluation;
    document.getElementById('schema-version').textContent = 'schema v' + schema.version;
    Runner.rerender();
    Designer.renderAll();
    History.reload();
    StageLoader.renderSlot();
  }

  async function resetAll() {
    try {
      await API.post('/api/reset');
      Store.clearPersisted();
      window.location.reload();
    } catch (err) {
      UI.toast('重置失败：' + err.message, 'error');
    }
  }

  async function checkHealth() {
    const pill = document.getElementById('health-pill');
    try {
      const data = await API.get('/api/health');
      pill.textContent = 'Go 数据服务在线 · ' + data.stage;
      pill.className = 'pill pill-ok';
      pill.setAttribute('data-testid', 'health-pill');
    } catch {
      pill.textContent = '服务离线';
      pill.className = 'pill pill-danger';
    }
  }

  async function boot() {
    bindTabs();
    Runner.bindActions();
    Designer.bindRuleForm();
    History.bind();
    document.getElementById('impact-close').addEventListener('click', discardProposal);
    document.getElementById('discard-change').addEventListener('click', discardProposal);
    document.getElementById('confirm-change').addEventListener('click', confirmProposal);
    document.getElementById('reset-btn').addEventListener('click', resetAll);
    document.getElementById('impact-modal').addEventListener('click', (e) => {
      if (e.target.id === 'impact-modal') discardProposal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('impact-modal').hidden) discardProposal();
    });

    checkHealth();
    try {
      const data = await API.get('/api/schema');
      Store.init(data.schema, data.initialValues);
      StageLoader.bindLab();
      document.getElementById('schema-version').textContent = 'schema v' + data.schema.version;
      Runner.renderStepper();
      Runner.renderForm();
      Designer.renderAll();
      History.reload();
      StageLoader.renderSlot();
      await Runner.evaluate(true);
    } catch (err) {
      UI.toast('初始化失败：' + err.message, 'error');
    }
  }

  document.addEventListener('DOMContentLoaded', boot);

  return { showImpact, closeImpact, applyConfirmedSchema };
})();
