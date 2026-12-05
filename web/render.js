// DOM rendering. Field nodes are physically appended in layout
// order (group order, then field order), so the visual order equals
// the DOM order equals the keyboard Tab order — no CSS reordering.

function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class Renderer {
  constructor(state, els) {
    this.state = state;
    this.els = els;
    // Focus key survives re-renders: format "field:<id>" or
    // "group:<id>:<role>" so focus can return after save/rollback.
    this.focusKey = null;
  }

  captureFocus() {
    const active = document.activeElement;
    if (active && active.dataset && active.dataset.focusKey) {
      this.focusKey = active.dataset.focusKey;
    } else {
      this.focusKey = null;
    }
  }

  restoreFocus() {
    if (!this.focusKey) return;
    const target = this.els.formRoot.querySelector(
      `[data-focus-key="${CSS.escape(this.focusKey)}"]`,
    ) || this.els.recoverRoot.querySelector(
      `[data-focus-key="${CSS.escape(this.focusKey)}"]`,
    );
    if (target && typeof target.focus === "function") target.focus();
  }

  renderAll() {
    if (!this.focusKey) this.captureFocus();
    this.renderForm();
    this.renderRecoverable();
    this.restoreFocus();
  }

  renderForm() {
    const { state, els } = this;
    const layout = state.activeDraft;
    els.formRoot.innerHTML = "";
    els.previewFrame.className = `preview-frame preview-${state.activeDevice}`;

    layout.groups.forEach((group, groupIndex) => {
      const section = h("section", "field-group");
      section.dataset.groupId = group.id;

      const head = h("div", "group-head");
      const title = h("h2");
      const titleInput = document.createElement("input");
      titleInput.type = "text";
      titleInput.value = group.title;
      titleInput.setAttribute("aria-label", `分组 ${group.title} 名称`);
      titleInput.dataset.action = "rename-group";
      titleInput.dataset.groupId = group.id;
      titleInput.dataset.focusKey = `group:${group.id}:title`;
      title.appendChild(titleInput);
      head.appendChild(title);

      const groupActions = h("div", "group-actions");
      const up = h("button", null, "↑");
      up.type = "button";
      up.dataset.action = "move-group";
      up.dataset.groupId = group.id;
      up.dataset.direction = "-1";
      up.disabled = groupIndex === 0;
      const down = h("button", null, "↓");
      down.type = "button";
      down.dataset.action = "move-group";
      down.dataset.groupId = group.id;
      down.dataset.direction = "1";
      down.disabled = groupIndex === layout.groups.length - 1;
      groupActions.append(up, down);
      head.appendChild(groupActions);
      section.appendChild(head);

      let offset = 0;
      for (let gi = 0; gi < groupIndex; gi++) {
        offset += layout.groups[gi].fieldIds.length;
      }
      group.fieldIds.forEach((fieldId, fieldIndex) => {
        section.appendChild(this.fieldCard(fieldId, group, groupIndex, fieldIndex, offset + fieldIndex + 1));
      });
      if (group.fieldIds.length === 0) {
        section.appendChild(h("p", "empty-hint", "空分组：可从其他分组移入字段"));
      }
      els.formRoot.appendChild(section);
    });
  }

  fieldCard(fieldId, group, groupIndex, fieldIndex, tabNumber) {
    const { state } = this;
    const meta = state.fieldMeta(fieldId);
    const card = h("div", "field-row");
    card.dataset.fieldId = fieldId;

    const label = h("label", "field-label");
    label.textContent = meta.label;
    label.htmlFor = `input-${fieldId}`;
    if (meta.required) label.appendChild(h("span", "required-mark", "*"));
    card.appendChild(label);

    const input = document.createElement(meta.type === "textarea" ? "textarea" : "input");
    input.className = "field-input";
    input.id = `input-${fieldId}`;
    input.name = fieldId;
    input.value = state.values[fieldId] ?? "";
    input.dataset.action = "value-input";
    input.dataset.fieldId = fieldId;
    input.dataset.focusKey = `field:${fieldId}`;
    if (meta.type !== "textarea") input.type = meta.type === "tel" ? "tel" : meta.type;
    if (state.errors[fieldId]) {
      input.classList.add("has-error");
      input.setAttribute("aria-invalid", "true");
    }
    card.appendChild(input);

    if (state.errors[fieldId]) {
      card.appendChild(h("span", "field-error", state.errors[fieldId]));
    }

    const metaRow = h("div", "field-meta");
    metaRow.appendChild(h("span", "position-badge", `Tab 顺序 #${tabNumber}`));

    const layout = this.state.activeDraft;
    const totalGroups = layout.groups.length;
    const isFirstFieldOfLayout = groupIndex === 0 && fieldIndex === 0;
    const isLastGroup = groupIndex === totalGroups - 1;
    const isLastFieldOfLayout =
      isLastGroup && fieldIndex === group.fieldIds.length - 1;

    const actions = h("div", "field-actions");
    const moveUp = h("button", null, "前移");
    moveUp.type = "button";
    moveUp.dataset.action = "move-field";
    moveUp.dataset.fieldId = fieldId;
    moveUp.dataset.direction = "-1";
    moveUp.disabled = isFirstFieldOfLayout;
    const moveDown = h("button", null, "后移");
    moveDown.type = "button";
    moveDown.dataset.action = "move-field";
    moveDown.dataset.fieldId = fieldId;
    moveDown.dataset.direction = "1";
    moveDown.disabled = isLastFieldOfLayout;
    const hide = h("button", null, "隐藏");
    hide.type = "button";
    hide.dataset.action = "hide-field";
    hide.dataset.fieldId = fieldId;
    actions.append(moveUp, moveDown, hide);
    metaRow.appendChild(actions);

    if (this.state.activeDraft.groups.length > 1) {
      const select = document.createElement("select");
      select.className = "select-move";
      select.setAttribute("aria-label", `将 ${meta.label} 移动到分组`);
      select.dataset.action = "move-to-group";
      select.dataset.fieldId = fieldId;
      for (const g of this.state.activeDraft.groups) {
        const option = document.createElement("option");
        option.value = g.id;
        option.textContent = g.title;
        if (g.id === group.id) option.selected = true;
        select.appendChild(option);
      }
      metaRow.appendChild(select);
    }
    card.appendChild(metaRow);
    return card;
  }

  renderRecoverable() {
    const { state, els } = this;
    els.recoverRoot.innerHTML = "";
    const hiddenIds = state.activeDraft.hiddenIds || [];
    if (hiddenIds.length === 0) {
      els.recoverRoot.appendChild(h("p", "empty-hint", "当前设备没有隐藏字段"));
      return;
    }
    for (const fieldId of hiddenIds) {
      const meta = state.fieldMeta(fieldId);
      const item = h("div", "recover-item");
      item.dataset.fieldId = fieldId;
      item.appendChild(h("span", "recover-title", meta.label));
      const value = state.values[fieldId];
      item.appendChild(h(
        "span",
        "recover-value",
        value ? `已保留值：${value}` : "值：空（已保留）",
      ));
      if (state.errors[fieldId]) {
        item.appendChild(h("span", "field-error", `错误已保留：${state.errors[fieldId]}`));
      }
      const actions = h("div", "recover-actions");
      const restore = h("button", null, "还原字段");
      restore.type = "button";
      restore.dataset.action = "restore-field";
      restore.dataset.fieldId = fieldId;
      restore.dataset.focusKey = `field:${fieldId}`;
      actions.appendChild(restore);
      item.appendChild(actions);
      els.recoverRoot.appendChild(item);
    }
  }
}
