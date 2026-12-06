// 提交历史视图：历史答案 append-only；字段删除后仍按快照展示并标注。
window.History = (() => {
  async function reload() {
    const box = document.getElementById('history-list');
    if (!box) return;
    try {
      const data = await API.get('/api/answers');
      render(data.records || []);
    } catch (err) {
      box.innerHTML = `<div class="empty-state">历史加载失败：${UI.esc(err.message)}</div>`;
    }
  }

  function render(records) {
    const box = document.getElementById('history-list');
    box.innerHTML = '';
    if (!records.length) {
      box.appendChild(UI.el('div', { class: 'empty-state', 'data-testid': 'history-empty',
        text: '还没有已提交答案。在“表单编排”中填写并点击“提交答案”，提交记录会永久保留；之后即使删除字段，历史答案也不会被删除。' }));
      return;
    }
    for (const rec of [...records].reverse()) {
      const card = UI.el('div', { class: 'history-record', 'data-testid': 'history-record-' + rec.id });
      const meta = UI.el('div', { class: 'history-meta' });
      meta.appendChild(UI.el('span', { text: '记录 ' + rec.id }));
      meta.appendChild(UI.el('span', { text: new Date(rec.submittedAt).toLocaleString('zh-CN') + (rec.stepId ? ' ｜ 提交步骤 ' + rec.stepId : '') }));
      card.appendChild(meta);
      const grid = UI.el('div', { class: 'answer-grid' });
      const entries = Object.entries(rec.answers || {});
      for (const [id, av] of entries) {
        const cell = UI.el('div', { class: 'answer-cell' + (av.fieldDeleted ? ' deleted' : ''), 'data-testid': 'answer-' + id });
        const labelLine = UI.el('div', { class: 'a-label' });
        labelLine.appendChild(document.createTextNode(av.fieldLabel || id));
        if (av.fieldDeleted) {
          labelLine.appendChild(UI.el('span', { class: 'history-keep-tag', 'data-testid': 'deleted-field-tag-' + id, text: '字段已删除 · 历史保留' }));
        }
        cell.appendChild(labelLine);
        const display = av.label ? `${av.value}（${av.label}）` : (typeof av.value === 'object' ? JSON.stringify(av.value) : String(av.value ?? ''));
        cell.appendChild(UI.el('div', { class: 'a-value', text: display }));
        grid.appendChild(cell);
      }
      card.appendChild(grid);
      box.appendChild(card);
    }
  }

  function bind() {
    document.getElementById('refresh-history')?.addEventListener('click', reload);
  }

  return { reload, render, bind };
})();
