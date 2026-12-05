import { api, ApiError } from "./api.js";
import {
  DEVICES,
  addGroup,
  diffLayout,
  hideField,
  moveField,
  moveGroup,
  moveToGroup,
  renameGroup,
  restoreField,
} from "./layout.js";
import { EditorState } from "./state.js";
import { Renderer } from "./render.js";

const els = {
  tabs: document.querySelectorAll(".device-tab"),
  previewFrame: document.getElementById("preview-frame"),
  formRoot: document.getElementById("form-root"),
  recoverRoot: document.getElementById("recover-root"),
  statusText: document.getElementById("status-text"),
  revText: document.getElementById("rev-text"),
  latencyText: document.getElementById("latency-text"),
  dirtyList: document.getElementById("dirty-list"),
  diffList: document.getElementById("diff-list"),
  btnSave: document.getElementById("btn-save"),
  btnDiscard: document.getElementById("btn-discard"),
  btnAddGroup: document.getElementById("btn-add-group"),
  btnRemote: document.getElementById("btn-simulate-remote"),
};

let state;
let renderer;
let pollTimer = null;

const DEVICE_LABEL = { desktop: "桌面", tablet: "平板", mobile: "手机" };

function setStatus(message, kind = "") {
  els.statusText.textContent = message;
  els.statusText.className = kind;
}

function toast(message, kind = "info") {
  const node = document.createElement("div");
  node.className = `toast toast-${kind}`;
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 3600);
}

function renderSidePanels() {
  els.revText.textContent = `服务器版本 rev=${state.rev}`;
  els.dirtyList.innerHTML = "";
  for (const device of DEVICES) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = DEVICE_LABEL[device] + (device === state.activeDevice ? "（当前）" : "");
    const tag = document.createElement("span");
    const dirty = state.isDirty(device);
    tag.className = dirty ? "tag-dirty" : "tag-clean";
    tag.textContent = dirty ? "未保存修改" : "已同步";
    li.append(name, tag);
    els.dirtyList.appendChild(li);
  }

  const changes = diffLayout(state.activeDraft, state.serverLayouts[state.activeDevice]);
  els.diffList.innerHTML = "";
  if (changes.length === 0) {
    const p = document.createElement("p");
    p.className = "diff-empty";
    p.textContent = "当前草稿与服务器快照一致。";
    els.diffList.appendChild(p);
  } else {
    for (const change of changes) {
      const meta = state.fieldMeta(change.fieldId);
      const li = document.createElement("li");
      const kind = document.createElement("span");
      kind.className = `kind kind-${change.kind}`;
      kind.textContent = change.kind;
      li.append(kind, document.createTextNode(`${meta.label}：${change.detail}`));
      els.diffList.appendChild(li);
    }
  }

  els.btnSave.disabled = state.saving || !state.isDirty();
  els.btnDiscard.disabled = state.saving || !state.isDirty();
}

function render() {
  for (const tab of els.tabs) {
    const selected = tab.dataset.device === state.activeDevice;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
  }
  renderer.renderAll();
  renderSidePanels();
}

function mutateDraft(updater) {
  const device = state.activeDevice;
  state.drafts[device] = updater(state.drafts[device]);
  render();
}

async function saveCurrentDevice() {
  if (state.saving) return;
  const device = state.activeDevice;
  const invalid = state.validateAll();
  if (invalid.length > 0) {
    render();
    setStatus(`校验未通过：${invalid.length} 个字段有错误（隐藏字段的错误也会计入）`, "err");
    const firstId = invalid[0].id;
    if (state.activeDraft.hiddenIds.includes(firstId)) {
      toast(`「${state.fieldMeta(firstId).label}」在可恢复区中仍有错误`, "error");
    }
    return;
  }

  state.saving = true;
  renderer.captureFocus();
  const focusKey = renderer.focusKey;
  const baseRev = state.rev;
  setStatus(`正在保存 ${DEVICE_LABEL[device]} 布局（Go API 延迟响应中…）`, "warn");
  renderSidePanels();

  try {
    const envelope = await api.saveLayout(device, baseRev, state.drafts[device]);
    state.markSaved(device, envelope.data.doc);
    setStatus(`保存成功：${DEVICE_LABEL[device]} 布局已持久化（rev=${state.rev}）`, "ok");
    toast("保存成功", "success");
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.payload?.data) {
      // Optimistic-lock conflict: rebase onto the new server
      // document but keep this device's dirty draft untouched, so
      // background work never clobbers in-progress edits.
      state.adoptRemoteDoc(err.payload.data);
      state.saving = false;
      render();
      setStatus("保存冲突：服务器文档已被后台更新，本地草稿已保留未被覆盖", "err");
      toast("检测到后台变更：您正在编辑的草稿已保留", "error");
      renderer.focusKey = focusKey;
      renderer.restoreFocus();
    } else {
      // Hard save failure (500/network): the requirement is to
      // restore the last persisted order and return keyboard focus
      // to the control the user was operating.
      state.rollback(device);
      state.saving = false;
      render();
      setStatus(`保存失败，已恢复原顺序：${err.message}`, "err");
      toast(`保存失败已回滚：${err.message}`, "error");
      renderer.focusKey = focusKey;
      renderer.restoreFocus();
    }
    return;
  }
  state.saving = false;
  render();
  renderer.focusKey = focusKey;
  renderer.restoreFocus();
}

async function simulateRemote() {
  setStatus("触发后台变更（模拟另一位用户保存）…", "warn");
  try {
    const envelope = await api.simulateRemote(state.activeDevice);
    const dirtyBefore = state.dirtyDevices();
    state.adoptRemoteDoc(envelope.data);
    render();
    if (dirtyBefore.has(state.activeDevice)) {
      setStatus("后台合并完成：当前设备有未保存草稿，草稿内容原样保留", "warn");
      toast("后台变更未挤掉您正在编辑的内容", "info");
    } else {
      setStatus(`后台合并完成：已采用服务器新版本 rev=${state.rev}`, "ok");
    }
  } catch (err) {
    setStatus(`后台变更请求失败：${err.message}`, "err");
  }
}

async function pollRemote() {
  try {
    const envelope = await api.getLayout(200);
    if (envelope.data.rev !== state.rev) {
      const dirtyBefore = state.dirtyDevices();
      state.adoptRemoteDoc(envelope.data);
      render();
      if (dirtyBefore.size > 0) {
        toast("检测到后台变更：未保存的设备草稿已保留", "info");
      }
      setStatus(`检测到服务器新版本 rev=${state.rev}，已按脏状态合并`, "warn");
    }
  } catch {
    // Polling failures are non-fatal; the editor keeps working.
  } finally {
    pollTimer = setTimeout(pollRemote, 8000);
  }
}

function onFieldAction(event) {
  const target = event.target;
  if (!(target instanceof Element) || !target.dataset.action) return;
  const { action, fieldId, groupId, direction } = target.dataset;

  if (action === "value-input") {
    state.setValue(fieldId, target.value);
    renderSidePanels();
    return;
  }
  if (event.type === "change" && target.classList?.contains("field-input")) {
    state.errors[fieldId] = state.validateField(fieldId, target.value);
    render();
    return;
  }
  if (action === "rename-group") {
    state.drafts[state.activeDevice] = renameGroup(
      state.drafts[state.activeDevice], groupId, target.value,
    );
    renderSidePanels();
    return;
  }
  switch (action) {
    case "move-field":
      mutateDraft((l) => moveField(l, fieldId, Number(direction)));
      break;
    case "move-to-group":
      mutateDraft((l) => moveToGroup(l, fieldId, target.value));
      break;
    case "hide-field":
      mutateDraft((l) => hideField(l, fieldId));
      toast(`「${state.fieldMeta(fieldId).label}」已隐藏，值与错误保留在可恢复区`, "info");
      break;
    case "restore-field":
      mutateDraft((l) => restoreField(l, fieldId));
      break;
    case "move-group":
      mutateDraft((l) => moveGroup(l, groupId, Number(direction)));
      break;
    default:
      break;
  }
}

function bindEvents() {
  for (const tab of els.tabs) {
    tab.addEventListener("click", () => {
      // Switching devices only changes the active editing target;
      // every device keeps its own draft independently.
      if (state.activeDevice === tab.dataset.device) return;
      state.activeDevice = tab.dataset.device;
      setStatus(`已切换到${DEVICE_LABEL[state.activeDevice]}预览，其他设备配置不受影响`, "");
      render();
    });
  }
  els.formRoot.addEventListener("click", onFieldAction);
  els.formRoot.addEventListener("change", onFieldAction);
  els.formRoot.addEventListener("input", onFieldAction);
  els.recoverRoot.addEventListener("click", onFieldAction);
  els.btnSave.addEventListener("click", saveCurrentDevice);
  els.btnDiscard.addEventListener("click", () => {
    state.discard();
    setStatus(`已放弃${DEVICE_LABEL[state.activeDevice]}的未保存修改并恢复服务器顺序`, "");
    render();
  });
  els.btnAddGroup.addEventListener("click", () => {
    mutateDraft((l) => addGroup(l, "新分组"));
  });
  els.btnRemote.addEventListener("click", simulateRemote);
}

async function boot() {
  try {
    setStatus("正在从本地 Go API 加载字段与布局（带模拟延迟）…", "warn");
    const [fieldsEnv, layoutEnv] = await Promise.all([
      api.getFields(300),
      api.getLayout(450),
    ]);
    state = new EditorState(layoutEnv.data, fieldsEnv.data.fields);
    els.latencyText.textContent =
      `接口延迟：字段 ${fieldsEnv.latencyMs}ms / 布局 ${layoutEnv.latencyMs}ms（服务端）`;
    renderer = new Renderer(state, els);
    bindEvents();
    render();
    setStatus(`加载完成，当前为${DEVICE_LABEL[state.activeDevice]}布局`, "ok");
    pollTimer = setTimeout(pollRemote, 8000);
  } catch (err) {
    setStatus(`初始化失败：${err.message}`, "err");
  }
}

boot();

// Exposed for the headless smoke test.
export { boot, saveCurrentDevice, simulateRemote, DEVICE_LABEL };
