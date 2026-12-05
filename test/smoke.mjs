import assert from "node:assert/strict";
import { installGlobals, makeRoots, fieldOrder, tabOrder, flatten } from "./dom-shim.mjs";
import {
  DEVICES, cloneDoc, hideField, restoreField, moveField, moveToGroup,
  moveGroup, addGroup, diffLayout, layoutsEqual, mergeRemoteDoc,
} from "../web/layout.js";
import { EditorState } from "../web/state.js";
import { Renderer } from "../web/render.js";

installGlobals();

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const catalog = [
  { id: "fullName", label: "姓名", type: "text", required: true },
  { id: "email", label: "邮箱", type: "email", required: true },
  { id: "phone", label: "电话", type: "tel", required: false },
  { id: "company", label: "公司", type: "text", required: false },
  { id: "address", label: "地址", type: "text", required: true },
  { id: "notes", label: "备注", type: "textarea", required: false },
];

function seedDoc() {
  return {
    rev: 1,
    devices: {
      desktop: {
        device: "desktop",
        groups: [
          { id: "g1", title: "身份", fieldIds: ["fullName", "email", "phone", "company"] },
          { id: "g2", title: "配送", fieldIds: ["address", "notes"] },
        ],
        hiddenIds: [],
      },
      tablet: {
        device: "tablet",
        groups: [
          { id: "g1", title: "身份", fieldIds: ["fullName", "email", "phone"] },
          { id: "g2", title: "配送", fieldIds: ["address", "notes"] },
        ],
        hiddenIds: ["company"],
      },
      mobile: {
        device: "mobile",
        groups: [
          { id: "g1", title: "联系", fieldIds: ["fullName", "email"] },
          { id: "g2", title: "收货", fieldIds: ["address", "phone", "notes"] },
        ],
        hiddenIds: ["company"],
      },
    },
  };
}

function makeHarness(doc = seedDoc()) {
  const state = new EditorState(cloneDoc(doc), catalog);
  const els = makeRoots();
  const renderer = new Renderer(state, els);
  renderer.renderAll();
  return { state, els, renderer };
}

console.log("纯布局逻辑：");

test("移动字段改变顺序且不丢字段", () => {
  const doc = seedDoc();
  const next = moveField(doc.devices.desktop, "email", 1);
  assert.deepEqual(next.groups[0].fieldIds, ["fullName", "phone", "email", "company"]);
  const all = next.groups.flatMap((g) => g.fieldIds).concat(next.hiddenIds);
  assert.equal(all.length, 6);
  assert.equal(new Set(all).size, 6);
});

test("前移跨分组时字段进入上一分组末尾", () => {
  const doc = seedDoc();
  const next = moveField(doc.devices.desktop, "address", -1);
  assert.deepEqual(next.groups[0].fieldIds, ["fullName", "email", "phone", "company", "address"]);
  assert.deepEqual(next.groups[1].fieldIds, ["notes"]);
});

test("隐藏字段进入 hiddenIds，还原后回到可见区", () => {
  const doc = seedDoc();
  const hidden = hideField(doc.devices.desktop, "phone");
  assert.deepEqual(hidden.hiddenIds, ["phone"]);
  assert.ok(!hidden.groups.flatMap((g) => g.fieldIds).includes("phone"));
  const restored = restoreField(hidden, "phone");
  assert.deepEqual(restored.hiddenIds, []);
  assert.ok(restored.groups.at(-1).fieldIds.includes("phone"));
});

test("分组移动与新增分组", () => {
  const doc = seedDoc();
  const moved = moveGroup(doc.devices.desktop, "g2", -1);
  assert.equal(moved.groups[0].id, "g2");
  const added = addGroup(moved, "新组");
  assert.equal(added.groups.length, 3);
  assert.deepEqual(added.groups[2].fieldIds, []);
});

test("moveToGroup 跨分组移动字段", () => {
  const doc = seedDoc();
  const next = moveToGroup(doc.devices.desktop, "notes", "g1");
  assert.ok(next.groups[0].fieldIds.includes("notes"));
  assert.deepEqual(next.groups[1].fieldIds, ["address"]);
});

test("diffLayout 能识别顺序、分组与隐藏差异", () => {
  const doc = seedDoc();
  let draft = moveField(doc.devices.desktop, "email", 1);
  draft = hideField(draft, "company");
  const changes = diffLayout(draft, doc.devices.desktop);
  const kinds = changes.map((c) => c.kind).sort();
  assert.ok(kinds.includes("order"));
  assert.ok(kinds.includes("hidden"));
});

test("mergeRemoteDoc 保留脏设备草稿，仅更新干净设备", () => {
  const local = seedDoc();
  local.drafts = cloneDoc(local).devices;
  const editedMobile = moveField(local.devices.mobile, "email", 1);
  const dirty = new Set(["mobile"]);
  const remote = seedDoc();
  remote.rev = 2;
  remote.devices.tablet = moveField(remote.devices.tablet, "email", 1);
  const merged = mergeRemoteDoc(
    { drafts: { mobile: editedMobile } },
    remote,
    dirty,
  );
  assert.equal(merged.rev, 2);
  assert.deepEqual(merged.devices.mobile.groups[0].fieldIds, editedMobile.groups[0].fieldIds);
  assert.deepEqual(merged.devices.tablet.groups[0].fieldIds, remote.devices.tablet.groups[0].fieldIds);
});

console.log("状态与渲染不变量：");

test("视觉顺序、DOM 顺序与 Tab 顺序一致", () => {
  const { state, els } = makeHarness();
  state.drafts.desktop = moveField(state.drafts.desktop, "email", 1);
  const renderer = new Renderer(state, els);
  renderer.renderAll();
  const visual = fieldOrder(els.formRoot);
  const tab = tabOrder(els.formRoot);
  assert.deepEqual(visual, tab);
  assert.deepEqual(visual.slice(0, 3), ["fullName", "phone", "email"]);
});

test("切换设备保留各设备未保存草稿且互不覆盖", () => {
  const { state } = makeHarness();
  state.drafts.desktop = moveField(state.drafts.desktop, "email", 1);
  state.activeDevice = "mobile";
  state.drafts.mobile = hideField(state.drafts.mobile, "phone");
  state.activeDevice = "desktop";
  assert.deepEqual(state.drafts.desktop.groups[0].fieldIds.slice(0, 3), ["fullName", "phone", "email"]);
  assert.ok(state.drafts.mobile.hiddenIds.includes("phone"));
  assert.ok(!state.drafts.tablet.hiddenIds.includes("phone"));
  assert.deepEqual([...state.dirtyDevices()].sort(), ["desktop", "mobile"]);
});

test("隐藏字段的值与错误进入可恢复区并可还原", () => {
  const { state, els, renderer } = makeHarness();
  state.values.phone = "13800001111";
  state.errors.phone = "请输入有效的电话号码";
  state.drafts.desktop = hideField(state.drafts.desktop, "phone");
  renderer.renderAll();
  assert.ok(!fieldOrder(els.formRoot).includes("phone"));
  const recoverText = JSON.stringify(flatten(els.recoverRoot).map((n) => n.textContent));
  assert.ok(recoverText.includes("13800001111"));
  assert.ok(recoverText.includes("请输入有效的电话号码"));
  state.drafts.desktop = restoreField(state.drafts.desktop, "phone");
  renderer.renderAll();
  assert.ok(fieldOrder(els.formRoot).includes("phone"));
  const input = flatten(els.formRoot).find((n) => n.name === "phone");
  assert.equal(input.value, "13800001111");
  assert.ok(input.classList.contains("has-error"));
});

test("保存失败回滚后草稿与服务器快照一致", () => {
  const { state } = makeHarness();
  const before = cloneDoc(state.serverDoc);
  state.drafts.desktop = moveField(state.drafts.desktop, "email", 1);
  assert.ok(state.isDirty("desktop"));
  state.rollback("desktop");
  assert.ok(!state.isDirty("desktop"));
  assert.ok(layoutsEqual(state.drafts.desktop, before.devices.desktop));
});

test("markSaved 提升 rev 并清除脏状态，其他设备不动", () => {
  const { state } = makeHarness();
  state.drafts.desktop = moveField(state.drafts.desktop, "email", 1);
  const newDoc = cloneDoc(state.serverDoc);
  newDoc.rev = 7;
  newDoc.devices.desktop = state.drafts.desktop;
  state.markSaved("desktop", newDoc);
  assert.equal(state.rev, 7);
  assert.ok(!state.isDirty("desktop"));
  assert.ok(state.isDirty("mobile") === false);
});

test("后台合并不挤掉正在编辑的设备草稿", () => {
  const { state } = makeHarness();
  const edited = moveField(state.drafts.mobile, "email", 1);
  state.drafts.mobile = edited;
  const remote = seedDoc();
  remote.rev = 9;
  remote.devices.desktop = moveField(remote.devices.desktop, "fullName", 1);
  state.adoptRemoteDoc(remote);
  assert.equal(state.rev, 9);
  assert.deepEqual(state.drafts.mobile.groups[0].fieldIds, edited.groups[0].fieldIds);
  assert.ok(state.isDirty("mobile"));
  assert.ok(!state.isDirty("desktop"));
  assert.deepEqual(state.drafts.desktop.groups[0].fieldIds, remote.devices.desktop.groups[0].fieldIds);
});

test("冲突 rebase 后当前设备脏草稿保留且 rev 更新", () => {
  const { state } = makeHarness();
  const localDraft = moveField(state.drafts.mobile, "email", 1);
  state.drafts.mobile = localDraft;
  const conflictDoc = seedDoc();
  conflictDoc.rev = 12;
  conflictDoc.devices.desktop = hideField(conflictDoc.devices.desktop, "phone");
  state.adoptRemoteDoc(conflictDoc);
  assert.equal(state.rev, 12);
  assert.deepEqual(state.drafts.mobile.groups[0].fieldIds, localDraft.groups[0].fieldIds);
  assert.ok(state.isDirty("mobile"));
  assert.ok(!state.isDirty("desktop"));
  assert.deepEqual(state.drafts.desktop.hiddenIds, ["phone"]);
});

test("校验错误在隐藏状态下仍被 validateAll 捕获", () => {
  const { state } = makeHarness();
  state.values.email = "not-an-email";
  state.errors.email = state.validateField("email");
  state.drafts.desktop = hideField(state.drafts.desktop, "email");
  const invalid = state.validateAll();
  assert.ok(invalid.some((f) => f.id === "email"));
});

test("隐藏字段的错误与值在 setValue 时保持可恢复", () => {
  const { state } = makeHarness();
  state.values.email = "bad";
  state.errors.email = state.validateField("email");
  assert.ok(state.errors.email);
  state.drafts.desktop = hideField(state.drafts.desktop, "email");
  state.setValue("email", "still-bad");
  assert.ok(state.errors.email, "隐藏期间错误不应被清除");
  assert.equal(state.values.email, "still-bad");
  state.drafts.desktop = restoreField(state.drafts.desktop, "email");
  assert.ok(state.isFieldVisible("email"));
});

test("焦点键在重渲染后可定位到同一字段控件", () => {
  const { state, els, renderer } = makeHarness();
  renderer.focusKey = "field:email";
  renderer.restoreFocus();
  assert.equal(document.activeElement.dataset.fieldId, "email");
  state.drafts.desktop = moveField(state.drafts.desktop, "email", 1);
  renderer.renderAll();
  assert.equal(document.activeElement.dataset.fieldId, "email");
});

test("三套设备初始布局均包含全部字段且不重复", () => {
  const { state } = makeHarness();
  for (const device of DEVICES) {
    const layout = state.drafts[device];
    const all = layout.groups.flatMap((g) => g.fieldIds).concat(layout.hiddenIds);
    assert.equal(all.length, catalog.length, `${device} 字段数量错误`);
    assert.equal(new Set(all).size, catalog.length, `${device} 存在重复字段`);
  }
});

console.log(`\n${passed} 个测试全部通过`);
