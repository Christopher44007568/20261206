// Pure layout transformation helpers. No DOM access here so the
// same functions are covered by the headless smoke test.

export const DEVICES = ["desktop", "tablet", "mobile"];

export function cloneLayout(layout) {
  return {
    device: layout.device,
    groups: layout.groups.map((g) => ({
      id: g.id,
      title: g.title,
      fieldIds: [...g.fieldIds],
    })),
    hiddenIds: [...(layout.hiddenIds || [])],
  };
}

export function cloneDoc(doc) {
  return {
    rev: doc.rev,
    devices: Object.fromEntries(
      Object.entries(doc.devices).map(([d, l]) => [d, cloneLayout(l)]),
    ),
  };
}

function indexOfField(layout, fieldId) {
  for (let gi = 0; gi < layout.groups.length; gi++) {
    const fi = layout.groups[gi].fieldIds.indexOf(fieldId);
    if (fi !== -1) return { groupIndex: gi, fieldIndex: fi };
  }
  return null;
}

function removeField(layout, fieldId) {
  const pos = indexOfField(layout, fieldId);
  if (pos) layout.groups[pos.groupIndex].fieldIds.splice(pos.fieldIndex, 1);
  else {
    const hi = layout.hiddenIds.indexOf(fieldId);
    if (hi !== -1) layout.hiddenIds.splice(hi, 1);
  }
  return pos;
}

// Moves a visible field one position inside its group or across the
// previous/next group. direction is -1 or +1.
export function moveField(layout, fieldId, direction) {
  const next = cloneLayout(layout);
  const pos = indexOfField(next, fieldId);
  if (!pos) return next;
  const group = next.groups[pos.groupIndex];
  const targetIndex = pos.fieldIndex + direction;
  if (targetIndex >= 0 && targetIndex < group.fieldIds.length) {
    group.fieldIds.splice(pos.fieldIndex, 1);
    group.fieldIds.splice(targetIndex, 0, fieldId);
    return next;
  }
  const targetGroupIndex = pos.groupIndex + direction;
  if (targetGroupIndex < 0 || targetGroupIndex >= next.groups.length) {
    return next;
  }
  group.fieldIds.splice(pos.fieldIndex, 1);
  const targetGroup = next.groups[targetGroupIndex];
  if (direction === -1) targetGroup.fieldIds.push(fieldId);
  else targetGroup.fieldIds.unshift(fieldId);
  return next;
}

export function moveToGroup(layout, fieldId, targetGroupId) {
  const next = cloneLayout(layout);
  const pos = indexOfField(next, fieldId);
  if (!pos) return next;
  if (next.groups[pos.groupIndex].id === targetGroupId) return next;
  next.groups[pos.groupIndex].fieldIds.splice(pos.fieldIndex, 1);
  const target = next.groups.find((g) => g.id === targetGroupId);
  if (!target) return layout;
  target.fieldIds.push(fieldId);
  return next;
}

// Hiding a field removes it from the visible DOM and parks it in
// hiddenIds. The field's value/error live outside the layout so
// they survive and can be fully restored.
export function hideField(layout, fieldId) {
  const next = cloneLayout(layout);
  const pos = removeField(next, fieldId);
  if (!pos) return next;
  if (!next.hiddenIds.includes(fieldId)) next.hiddenIds.push(fieldId);
  return next;
}

export function restoreField(layout, fieldId) {
  const next = cloneLayout(layout);
  const hi = next.hiddenIds.indexOf(fieldId);
  if (hi === -1) return next;
  next.hiddenIds.splice(hi, 1);
  const target = next.groups[next.groups.length - 1];
  target.fieldIds.push(fieldId);
  return next;
}

export function moveGroup(layout, groupId, direction) {
  const next = cloneLayout(layout);
  const gi = next.groups.findIndex((g) => g.id === groupId);
  const ti = gi + direction;
  if (gi === -1 || ti < 0 || ti >= next.groups.length) return next;
  const [group] = next.groups.splice(gi, 1);
  next.groups.splice(ti, 0, group);
  return next;
}

export function renameGroup(layout, groupId, title) {
  const next = cloneLayout(layout);
  const group = next.groups.find((g) => g.id === groupId);
  if (group) group.title = title;
  return next;
}

export function addGroup(layout, title) {
  const next = cloneLayout(layout);
  const id = `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  next.groups.push({ id, title: title || "新分组", fieldIds: [] });
  return next;
}

// Structural equality used for dirty-state detection and the
// server comparison panel.
export function layoutsEqual(a, b) {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function normalize(layout) {
  return {
    groups: layout.groups.map((g) => ({ id: g.id, title: g.title, fieldIds: g.fieldIds })),
    hiddenIds: [...(layout.hiddenIds || [])].sort(),
  };
}

// Field-level diff between a draft and the last-known server layout.
export function diffLayout(draft, server) {
  const changes = [];
  const orderOf = (layout) =>
    layout.groups.flatMap((g) => g.fieldIds.map((id) => ({ id, group: g.id, groupTitle: g.title })));
  const draftOrder = orderOf(draft);
  const serverOrder = orderOf(server);
  const byId = new Map(serverOrder.map((x) => [x.id, x]));
  draftOrder.forEach((entry, index) => {
    const old = byId.get(entry.id);
    if (!old) {
      changes.push({ fieldId: entry.id, kind: "restored", detail: "从可恢复区还原" });
    } else if (old.group !== entry.group) {
      changes.push({ fieldId: entry.id, kind: "group", detail: `移动到「${entry.groupTitle}」` });
    } else if (serverOrder.findIndex((x) => x.id === entry.id) !== index) {
      changes.push({ fieldId: entry.id, kind: "order", detail: `位置 #${serverOrder.findIndex((x) => x.id === entry.id) + 1} → #${index + 1}` });
    }
  });
  for (const id of draft.hiddenIds || []) {
    if (!server.hiddenIds.includes(id)) {
      changes.push({ fieldId: id, kind: "hidden", detail: "已隐藏，进入可恢复区" });
    }
  }
  for (const id of server.hiddenIds || []) {
    if (!draft.hiddenIds.includes(id)) {
      changes.push({ fieldId: id, kind: "restored", detail: "从可恢复区还原" });
    }
  }
  return changes;
}

// Merge a background server document into local state. Dirty device
// drafts are preserved exactly; only clean devices adopt the new
// revision/layout, so background work can never clobber in-progress
// edits.
export function mergeRemoteDoc(localState, remoteDoc, dirtyDevices) {
  const merged = cloneDoc(remoteDoc);
  for (const device of DEVICES) {
    if (dirtyDevices.has(device) && localState.drafts[device]) {
      merged.devices[device] = cloneLayout(localState.drafts[device]);
    }
  }
  return merged;
}
