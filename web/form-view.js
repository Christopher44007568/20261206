(function () {
  'use strict';
  const { escapeHtml: esc, display } = window.AppUI;

  function validationOf(map, id) {
    return map?.[id] || { status: 'untouched' };
  }

  function isVisible(field, values) {
    if (field.type === 'hidden') return false;
    if (!field.visibleWhen) return true;
    return values[field.visibleWhen.fieldId] === field.visibleWhen.value;
  }

  function inputHtml(field, value) {
    const id = `field-${field.id}`;
    const attrs = `id="${id}" data-field="${esc(field.id)}" class="input" placeholder="${esc(field.placeholder || '')}"`;
    if (field.type === 'select') {
      const options = (field.options || []).map((opt) =>
        `<option value="${esc(opt.value)}"${opt.value === value ? ' selected' : ''}>${esc(opt.label)}</option>`).join('');
      return `<select ${attrs}>${options}</select>`;
    }
    if (field.type === 'textarea') {
      return `<textarea ${attrs} rows="3">${esc(value)}</textarea>`;
    }
    const type = ['email', 'number', 'date', 'text'].includes(field.type) ? field.type : 'text';
    const step = field.type === 'number' ? ' step="0.01" min="0"' : '';
    return `<input type="${type}"${step} ${attrs} value="${esc(value)}" />`;
  }

  function renderTopFields(schema, state) {
    const visible = [];
    const hiddenInputs = [];
    for (const field of schema.fields) {
      const value = state.values[field.id] ?? '';
      if (field.type === 'hidden') {
        hiddenInputs.push(`<input type="hidden" data-field="${esc(field.id)}" value="${esc(value)}" />`);
        continue;
      }
      if (!isVisible(field, state.values)) continue;
      const validation = validationOf(state.validation, field.id);
      const invalid = validation.status === 'invalid';
      const full = field.type === 'textarea' ? ' full' : '';
      visible.push(`
        <div class="field${full}${invalid ? ' invalid' : ''}" data-field-wrap="${esc(field.id)}">
          <label for="field-${esc(field.id)}">${esc(field.label)}${field.required ? '<span class="req">*</span>' : ''}</label>
          ${inputHtml(field, value)}
          ${invalid ? `<div class="field-error">${esc(validation.message || '字段校验未通过')}</div>` : ''}
          ${field.help ? `<div class="field-meta">${esc(field.help)}</div>` : ''}
        </div>`);
    }
    document.getElementById('form-fields').innerHTML = hiddenInputs.join('') + visible.join('');
    renderHiddenLedger(schema, state);
  }

  function renderHiddenLedger(schema, state) {
    const root = document.getElementById('hidden-ledger');
    const rows = [];
    for (const field of schema.fields) {
      const value = state.values[field.id] ?? '';
      if (field.type === 'hidden') {
        rows.push(hiddenRow(field.label, field.id, value, 'schema-hidden：页面不显示但随快照恢复', field.defaultValue));
      } else if (!isVisible(field, state.values)) {
        const condition = field.visibleWhen;
        const owner = schema.fields.find((item) => item.id === condition?.fieldId);
        rows.push(hiddenRow(field.label, field.id, value,
          `条件隐藏：${owner?.label || condition?.fieldId} = ${condition?.value} 时不显示，值仍保留`, field.defaultValue));
      }
    }
    root.innerHTML = rows.join('') || '<p class="muted">当前没有隐藏字段。</p>';
  }

  function hiddenRow(label, id, value, reason, defaultValue) {
    return `<div class="hidden-row">
      <div><strong>${esc(label)}</strong><div class="mono">${esc(id)}</div></div>
      <div class="mono">当前：${esc(display(value))}<br />默认：${esc(display(defaultValue))}</div>
      <div class="inv-reason">${esc(reason)}</div>
    </div>`;
  }

  function renderInventory(inventory) {
    const counts = inventory.summary;
    document.getElementById('inventory-summary').innerHTML = [
      ['可见字段', counts.visibleFields], ['隐藏字段', counts.hiddenFields],
      ['重复组', counts.repeatGroups], ['重复行', counts.groupRows], ['附件引用', counts.attachments],
    ].map(([label, value]) => `<div class="count-cell"><strong>${value}</strong><span>${label}</span></div>`).join('');
    document.getElementById('inventory-visible').innerHTML = inventory.visibleFields.map(invItem).join('');
    document.getElementById('inventory-hidden').innerHTML = inventory.hiddenFields.map(invItem).join('');
    document.getElementById('inventory-groups').innerHTML = inventory.repeatGroups.map(invItem).join('');
    document.getElementById('inventory-attachments').innerHTML = inventory.attachments.map(invItem).join('');
  }

  function invItem(item) {
    return `<div class="inv-item">
      <div class="inv-label">${esc(item.label)} <span class="mono">${esc(item.id)}</span></div>
      ${item.value ? `<div class="inv-value">${esc(item.value)}</div>` : ''}
      ${item.detail ? `<div class="inv-reason">${esc(item.detail)}</div>` : ''}
      ${item.reason ? `<div class="inv-reason">${esc(item.reason)}</div>` : ''}
    </div>`;
  }

  function renderValidationSummary(issues) {
    const box = document.getElementById('validation-summary');
    if (!issues || issues.length === 0) {
      box.hidden = false;
      box.className = 'validation-summary ok';
      box.textContent = '校验通过：当前可见字段和重复组均满足规则；快照会保留这份校验依据。';
      return;
    }
    box.hidden = false;
    box.className = 'validation-summary error';
    box.innerHTML = `<strong>发现 ${issues.length} 个校验问题（含重复组行）：</strong><ul>${
      issues.slice(0, 12).map((issue) => `<li>${esc(issue.label)}：${esc(issue.message)}</li>`).join('')
    }${issues.length > 12 ? '<li>…</li>' : ''}</ul>`;
  }

  function attachmentChip(att, removable) {
    return `<span class="att-chip" title="${esc(att.reference || '')}">
      <span>📎 ${esc(att.name)} <small>(${esc(window.AppUI.formatSize ? window.AppUI.formatSize(att.size) : att.size + ' B')})</small></span>
      ${removable ? `<button type="button" data-action="remove-attachment" data-att="${esc(att.id)}" aria-label="移除附件引用">×</button>` : ''}
    </span>`;
  }

  function renderGroups(schema, state) {
    const root = document.getElementById('repeat-groups');
    const cards = [];
    for (const groupDef of schema.groups) {
      const group = state.groups.find((item) => item.id === groupDef.id);
      const rows = group?.rows || [];
      cards.push(`
        <article class="group-card" data-group-card="${esc(groupDef.id)}">
          <div class="group-head">
            <div><h3>${esc(groupDef.label)}</h3><span class="group-id">${esc(groupDef.id)} · ${rows.length} 行 · 顺序纳入快照</span></div>
            <button type="button" class="btn btn-secondary small" data-action="add-row" data-group="${esc(groupDef.id)}">＋ 新增行</button>
          </div>
          <div class="group-body">
            ${rows.map((row, rowIndex) => renderRow(groupDef, row, rowIndex, rows.length)).join('')}
            ${renderTopAttachments(state.attachments || [])}
          </div>
        </article>`);
    }
    root.innerHTML = cards.join('');
  }

  function renderRow(groupDef, row, rowIndex, rowCount) {
    const fields = groupDef.fields.map((field) => {
      const value = row.values[field.id] ?? '';
      const validation = row.validation?.[field.id] || { status: 'untouched' };
      const invalid = validation.status === 'invalid';
      const input = field.type === 'textarea'
        ? `<textarea class="input" data-group="${esc(groupDef.id)}" data-row="${esc(row.id)}" data-row-field="${esc(field.id)}" rows="2">${esc(value)}</textarea>`
        : `<input class="input" type="${field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}"${field.type === 'number' ? ' step="0.01"' : ''}
             data-group="${esc(groupDef.id)}" data-row="${esc(row.id)}" data-row-field="${esc(field.id)}" value="${esc(value)}" />`;
      return `<div class="row-field${invalid ? ' invalid' : ''}">
        <label>${esc(field.label)}${field.required ? '<span class="req">*</span>' : ''}</label>
        ${input}
        ${invalid ? `<div class="row-error">${esc(validation.message || '校验未通过')}</div>` : ''}
      </div>`;
    }).join('');
    const attachments = (row.attachments || []).map((att) => attachmentChip(att, true)).join('');
    return `<section class="row-card" data-row-card="${esc(row.id)}">
      <div class="row-head">
        <div><span class="row-title">第 ${rowIndex + 1} 行</span> <span class="row-id">${esc(row.id)}</span></div>
        <div class="button-row">
          <button type="button" class="btn btn-ghost small" data-action="move-row-up" data-group="${esc(groupDef.id)}" data-row="${esc(row.id)}"${rowIndex === 0 ? ' disabled' : ''}>上移</button>
          <button type="button" class="btn btn-ghost small" data-action="move-row-down" data-group="${esc(groupDef.id)}" data-row="${esc(row.id)}"${rowIndex === rowCount - 1 ? ' disabled' : ''}>下移</button>
          <button type="button" class="btn btn-ghost small" data-action="remove-row" data-group="${esc(groupDef.id)}" data-row="${esc(row.id)}">删除行</button>
        </div>
      </div>
      <div class="row-grid">${fields}</div>
      <div class="attachment-box">
        <strong>附件引用（${(row.attachments || []).length}）</strong>
        <div class="attachment-chips">${attachments || '<span class="hint">暂无附件引用</span>'}</div>
        <div class="att-add">
          <input type="text" class="input small" data-att-name="${esc(row.id)}" placeholder="附件名称，如 发票.pdf" />
          <input type="file" data-att-file="${esc(row.id)}" multiple />
          <button type="button" class="btn btn-secondary small" data-action="add-attachment" data-row="${esc(row.id)}" data-group="${esc(groupDef.id)}">添加引用</button>
        </div>
      </div>
    </section>`;
  }

  function renderTopAttachments(attachments) {
    if (!attachments.length) return '';
    const chips = attachments.map((att) => attachmentChip(att, false)).join('');
    return `<div class="attachment-box">
      <strong>顶层字段附件引用（${attachments.length}）</strong>
      <div class="attachment-chips">${chips}</div>
    </div>`;
  }

  function renderAll(schema, state) {
    renderTopFields(schema, state);
    renderGroups(schema, state);
  }

  window.FormView = {
    renderAll, renderTopFields, renderGroups, renderHiddenLedger,
    renderInventory, renderValidationSummary, isVisible,
  };
})();
