// Editor state. Form values and validation errors are keyed by field
// id and stored OUTSIDE the layout document, so hiding a field or
// reordering devices can never destroy user input or its error state.

import { cloneDoc, cloneLayout, layoutsEqual, DEVICES } from "./layout.js";

export class EditorState {
  constructor(serverDoc, catalog) {
    this.catalog = catalog;
    this.serverDoc = cloneDoc(serverDoc);
    // One independent draft per device. Switching devices never
    // overwrites another device's unsaved edits.
    this.drafts = Object.fromEntries(
      DEVICES.map((d) => [d, cloneLayout(serverDoc.devices[d])]),
    );
    // Exact snapshot each device last matched on the server, used
    // for rollback after a failed save and for the diff panel.
    this.serverLayouts = Object.fromEntries(
      DEVICES.map((d) => [d, cloneLayout(serverDoc.devices[d])]),
    );
    this.activeDevice = "desktop";
    this.values = Object.fromEntries(catalog.map((f) => [f.id, ""]));
    this.errors = Object.fromEntries(catalog.map((f) => [f.id, ""]));
    this.saving = false;
  }

 get activeDraft() {
    return this.drafts[this.activeDevice];
  }

  get rev() {
    return this.serverDoc.rev;
  }

  isDirty(device = this.activeDevice) {
    return !layoutsEqual(this.drafts[device], this.serverLayouts[device]);
  }

  dirtyDevices() {
    return new Set(DEVICES.filter((d) => this.isDirty(d)));
  }

  fieldMeta(fieldId) {
    return this.catalog.find((f) => f.id === fieldId);
  }

  setValue(fieldId, value) {
    this.values[fieldId] = value;
    // Live-validate only while the field is visible in the active
    // draft. A hidden field keeps its parked error until restored.
    const visible = this.isFieldVisible(fieldId);
    if (visible) this.errors[fieldId] = this.validateField(fieldId, value);
  }

  isFieldVisible(fieldId, device = this.activeDevice) {
    return this.drafts[device].groups.some((g) => g.fieldIds.includes(fieldId));
  }

  validateField(fieldId, value = this.values[fieldId]) {
    const meta = this.fieldMeta(fieldId);
    const trimmed = String(value ?? "").trim();
    if (meta.required && !trimmed) return "该字段为必填项";
    if (trimmed && meta.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return "请输入有效的邮箱地址";
    }
    if (trimmed && meta.type === "tel" && !/^[0-9+\-\s()]{5,20}$/.test(trimmed)) {
      return "请输入有效的电话号码";
    }
    return "";
  }

  validateAll() {
    for (const field of this.catalog) {
      this.errors[field.id] = this.validateField(field.id);
    }
    return this.catalog.filter((f) => this.errors[f.id]);
  }

  // Called after a successful save: the draft becomes the new
  // server baseline for this device.
  markSaved(device, newDoc) {
    this.serverDoc = cloneDoc(newDoc);
    this.serverLayouts[device] = cloneLayout(this.serverDoc.devices[device]);
    this.drafts[device] = cloneLayout(this.serverDoc.devices[device]);
  }

  // Roll back a device draft to its last server snapshot, e.g. when
  // a save fails. Other devices are untouched.
  rollback(device) {
    this.drafts[device] = cloneLayout(this.serverLayouts[device]);
  }

  discard(device = this.activeDevice) {
    this.rollback(device);
  }

  // Adopt a background document. Dirty drafts win and are preserved;
  // only clean devices follow the new server revision.
  adoptRemoteDoc(remoteDoc) {
    const dirty = this.dirtyDevices();
    this.serverDoc = cloneDoc(remoteDoc);
    for (const device of DEVICES) {
      this.serverLayouts[device] = cloneLayout(remoteDoc.devices[device]);
      if (!dirty.has(device)) {
        this.drafts[device] = cloneLayout(remoteDoc.devices[device]);
      }
    }
  }
}
