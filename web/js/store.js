// Central state store. State is mirrored into sessionStorage on every
// mutation so a refresh restores the current step, the lock, committed
// results, invalidation flags and uncommitted draft content.

import { STEP_ORDER, STEP_INDEX, diffChanges, invalidationReasons } from "./deps.js";

const STORAGE_KEY = "wizardflow.state.v1";

function emptyFlow(flowId) {
  return {
    flowId,
    currentStep: STEP_ORDER[0],
    maxUnlocked: 0,
    steps: {},
    draft: {},
    assignments: {},
    revision: 0,
  };
}

export class FlowStore {
  constructor(flowId) {
    this.listeners = [];
    const restored = this.readPersisted();
    this.flow = restored && restored.flowId === flowId
      ? restored
      : emptyFlow(flowId);
    this.restored = Boolean(restored && restored.flowId === flowId);
  }

  subscribe(fn) {
    this.listeners.push(fn);
  }

  emit(reason) {
    this.persist();
    for (const fn of this.listeners) fn(this.flow, reason);
  }

  readPersisted() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  persist() {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.flow));
  }

  get() {
    return this.flow;
  }

  hydrateFromServer(serverFlow) {
    if (this.restored) {
      // After a refresh the locally persisted flow is authoritative for the
      // current step, lock and committed results. Only refresh assignment
      // rows from the server; never overwrite the restored step/draft.
      this.flow.assignments = serverFlow.assignments || this.flow.assignments;
    } else {
      this.flow = { ...serverFlow, draft: {} };
    }
    this.emit("hydrate");
  }

  // Keep uncommitted edits across re-renders and refreshes.
  saveDraft(step, fields) {
    this.flow.draft = { step, fields };
    this.emit("draft");
  }

  clearDraft() {
    this.flow.draft = {};
    this.emit("clear-draft");
  }

  // Commit a step and selectively invalidate dependent downstream results.
  commitStep(step, fields, valid) {
    const previous = this.flow.steps[step]?.fields || {};
    const { changed, invalidated } = diffChanges(step, previous, fields);

    this.flow.steps[step] = { step, fields, valid, invalidated: false, reasons: [] };

    for (const down of invalidated) {
      const data = this.flow.steps[down];
      if (data) {
        data.invalidated = true;
        data.valid = false;
        data.reasons = invalidationReasons(down, changed);
      }
    }

    // The edited step is the new authoritative frontier. A valid commit
    // unlocks the immediately following step; stale history still cannot
    // jump past invalidated results.
    const editedIndex = STEP_INDEX[step];
    this.flow.maxUnlocked = valid
      ? Math.min(editedIndex + 1, STEP_ORDER.length - 1)
      : editedIndex;
    if (
      STEP_INDEX[this.flow.currentStep] > this.flow.maxUnlocked ||
      this.flow.steps[this.flow.currentStep]?.invalidated
    ) {
      this.flow.currentStep = step;
    }
    this.flow.draft = {};
    this.flow.revision += 1;
    this.emit("commit");
    return invalidated;
  }

  setCurrentStep(step) {
    this.flow.currentStep = step;
    this.flow.revision += 1;
    this.emit("navigate");
  }

  advance() {
    const idx = STEP_INDEX[this.flow.currentStep];
    const next = STEP_ORDER[Math.min(idx + 1, STEP_ORDER.length - 1)];
    this.flow.maxUnlocked = Math.max(this.flow.maxUnlocked, STEP_INDEX[next]);
    this.flow.currentStep = next;
    this.flow.revision += 1;
    this.emit("advance");
    return next;
  }

  // Clean only clears the working draft; committed results survive.
  clearStep(step) {
    this.flow.draft = {};
    if (this.flow.steps[step]) {
      this.flow.steps[step].invalidated = false;
      this.flow.steps[step].reasons = [];
    }
    this.flow.revision += 1;
    this.emit("clear");
  }

}
