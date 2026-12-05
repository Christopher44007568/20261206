import {
  CompositionStepError,
  EditHistory,
  SCHEMA_VERSION,
  clampOffset,
  composeViewValue,
  convertEastAsianPunctuation,
  deepFreeze,
  normalizeSelection,
  nowIso,
  uid,
  validateField
} from './ime-util.js';

export class ImeEditorCore {
  constructor(config = {}) {
    this.config = config;
    this.fieldId = config.fieldId || 'field';
    this.label = config.label || this.fieldId;
    this.text = config.text ?? '';
    this.selection = normalizeSelection(config.selection, this.text);
    this.history = new EditHistory(config.historyLimit ?? 200);
    this.composition = null;
    this.lastComposition = null;
    this.failedComposition = null;
    this.lastValidation = { ok: true, status: 'idle', issues: [] };
    this.validation = this.lastValidation;
    this.listeners = [];
  }

  on(event, listener) {
    this.listeners.push({ event, listener });
    return () => {
      this.listeners = this.listeners.filter((item) => item.listener !== listener);
    };
  }

  emit(event, payload) {
    for (const item of [...this.listeners]) {
      if (item.event === event || item.event === '*') item.listener(payload, event);
    }
  }

  snapshotState() {
    return { text: this.text, start: this.selection.start, end: this.selection.end };
  }

  getState() {
    return {
      fieldId: this.fieldId,
      label: this.label,
      text: this.text,
      selection: { ...this.selection },
      history: {
        canUndo: this.history.canUndo,
        canRedo: this.history.canRedo,
        depth: this.history.entries.length,
        redoDepth: this.history.future.length
      },
      validation: structuredCloneSafe(this.validation),
      composition: this.composition ? structuredCloneSafe(this.composition) : null
    };
  }

  reset(text = '', selection = null) {
    this.text = String(text ?? '');
    this.selection = normalizeSelection(selection || { start: this.text.length, end: this.text.length }, this.text);
    this.history.clear();
    this.composition = null;
    this.lastComposition = null;
    this.failedComposition = null;
    this.lastValidation = { ok: true, status: 'idle', issues: [] };
    this.validation = this.lastValidation;
    this.emit('reset', this.getState());
    this.emit('change', this.getState());
    return this.getState();
  }

  setSelection(start, end = start) {
    this.selection = normalizeSelection({ start, end }, this.text);
    this.emit('selection', { ...this.selection });
    return { ...this.selection };
  }

  validate(trigger = 'manual') {
    const result = validateField(this.config, this.text);
    this.lastValidation = result;
    this.validation = { ...result, trigger, at: nowIso() };
    this.emit('validation', this.validation);
    return this.validation;
  }

  insertText(text, meta = {}) {
    const insert = String(text ?? '');
    const before = this.snapshotState();
    const start = this.selection.start;
    const end = this.selection.end;
    this.text = this.text.slice(0, start) + insert + this.text.slice(end);
    this.selection = { start: start + insert.length, end: start + insert.length };
    const entry = this.history.record(before, this.snapshotState(), {
      kind: meta.kind || 'text-input',
      source: meta.source || 'user',
      ...meta
    });
    this.validate(meta.trigger || 'input');
    this.emit('change', this.getState());
    this.emit('history', { entry });
    return entry;
  }

  replaceCommittedRange(start, end, text, meta = {}) {
    const insert = String(text ?? '');
    const rangeStart = clampOffset(start, this.text);
    const rangeEnd = clampOffset(end, this.text);
    const normalizedEnd = Math.max(rangeStart, rangeEnd);
    const before = this.snapshotState();
    this.text = this.text.slice(0, rangeStart) + insert + this.text.slice(normalizedEnd);
    this.selection = { start: rangeStart + insert.length, end: rangeStart + insert.length };
    const entry = this.history.record(before, this.snapshotState(), {
      kind: meta.kind || 'textarea-edit',
      source: meta.source || 'user',
      ...meta
    });
    this.validate(meta.trigger || 'input');
    this.emit('change', this.getState());
    this.emit('history', { entry });
    return entry;
  }

  undo() {
    const snapshot = this.history.undo();
    if (!snapshot) return null;
    this.text = snapshot.text;
    this.selection = normalizeSelection(snapshot, this.text);
    this.validate('undo');
    this.emit('change', this.getState());
    this.emit('history', { entry: this.history.future[this.history.future.length - 1] });
    return snapshot;
  }

  redo() {
    const snapshot = this.history.redo();
    if (!snapshot) return null;
    this.text = snapshot.text;
    this.selection = normalizeSelection(snapshot, this.text);
    this.validate('redo');
    this.emit('change', this.getState());
    this.emit('history', { entry: this.history.entries[this.history.entries.length - 1] });
    return snapshot;
  }

  requireActiveComposition() {
    if (!this.composition || this.composition.status !== 'active') {
      throw new CompositionStepError(
        'COMPOSITION_NOT_ACTIVE',
        '当前没有可更新的活跃输入法组合',
        { step: 'composition-update', action: 'update' }
      );
    }
    return this.composition;
  }

  traceComposition(comp, kind, details = {}) {
    const event = {
      seq: comp.trace.length + 1,
      at: nowIso(),
      kind,
      source: comp.source,
      version: comp.version,
      schemaVersion: comp.schemaVersion,
      fieldId: this.fieldId,
      sessionId: comp.id,
      ...details
    };
    comp.trace.push(event);
    this.emit('trace', event);
    return event;
  }

  beginComposition(options = {}) {
    if (this.composition?.status === 'active') return this.composition;
    if (this.composition?.status === 'failed') this.failedComposition = this.composition;
    const base = this.snapshotState();
    const comp = {
      id: options.id || uid('cmp'),
      status: 'active',
      mode: options.mode || 'mock',
      source: options.source || 'native-ime',
      version: options.version || 'unknown',
      schemaVersion: options.schemaVersion || SCHEMA_VERSION,
      payloadId: options.payloadId || null,
      sceneId: options.sceneId || null,
      startedAt: nowIso(),
      updatedAt: nowIso(),
      baseText: base.text,
      baseSelection: { start: base.start, end: base.end },
      range: { start: base.start, end: base.end },
      draft: '',
      displayText: '',
      caret: 0,
      segments: [],
      candidates: [],
      candidateIndex: -1,
      candidateId: null,
      punctuation: { enabled: options.punctuationEnabled !== false, changes: [] },
      trace: [],
      results: [],
      failure: null,
      readonlyRecordId: null
    };
    this.composition = comp;
    this.validation = { status: 'paused', ok: null, issues: [], reason: 'composition-active', at: nowIso() };
    this.traceComposition(comp, 'composition.start', {
      mode: comp.mode,
      baseSelection: comp.baseSelection,
      range: comp.range
    });
    this.emit('composition-start', comp);
    this.emit('validation', this.validation);
    return comp;
  }

  updateComposition(patch = {}) {
    const comp = this.requireActiveComposition();
    const scalarKeys = ['draft', 'displayText', 'caret', 'candidateIndex', 'candidateId', 'reason'];
    for (const key of scalarKeys) {
      if (patch[key] !== undefined) comp[key] = patch[key];
    }
    for (const key of ['segments', 'candidates', 'punctuation']) {
      if (patch[key] !== undefined) comp[key] = structuredCloneSafe(patch[key]);
    }
    if (Number.isFinite(comp.caret)) comp.caret = clampOffset(comp.caret, comp.displayText || comp.draft || '');
    comp.updatedAt = nowIso();
    if (patch.action || patch.frameId) {
      this.traceComposition(comp, `frame.${patch.action || 'update'}`, {
        frameId: patch.frameId || null,
        frameIndex: Number.isInteger(patch.frameIndex) ? patch.frameIndex : null,
        candidateIndex: comp.candidateIndex,
        displayText: comp.displayText
      });
      comp.results.push({
        frameId: patch.frameId || null,
        action: patch.action || 'composition-update',
        at: comp.updatedAt,
        displayText: comp.displayText,
        candidateIndex: comp.candidateIndex
      });
    }
    this.emit('composition-update', comp);
    return comp;
  }

  switchCandidate(indexOrId) {
    const comp = this.requireActiveComposition();
    if (!Array.isArray(comp.candidates) || comp.candidates.length === 0) {
      throw new CompositionStepError('CANDIDATE_NOT_AVAILABLE', '当前组合没有可切换候选', {
        step: 'candidate-switch', action: 'candidate-switch'
      });
    }
    let candidate;
    let index;
    if (typeof indexOrId === 'string') {
      index = comp.candidates.findIndex((item) => item.id === indexOrId);
      candidate = comp.candidates[index];
    } else {
      const length = comp.candidates.length;
      index = ((Number(indexOrId) % length) + length) % length;
      candidate = comp.candidates[index];
    }
    if (!candidate) {
      throw new CompositionStepError('CANDIDATE_NOT_FOUND', `找不到候选：${String(indexOrId)}`, {
        step: 'candidate-switch', action: 'candidate-switch', candidate: String(indexOrId)
      });
    }
    comp.candidateIndex = candidate.index ?? index;
    comp.candidateId = candidate.id;
    comp.displayText = candidate.text;
    comp.caret = candidate.text.length;
    comp.updatedAt = nowIso();
    this.traceComposition(comp, 'candidate.switch', {
      candidateId: candidate.id,
      candidateIndex: comp.candidateIndex,
      displayText: comp.displayText,
      baseSelection: comp.baseSelection
    });
    this.emit('candidate-switch', comp);
    this.emit('composition-update', comp);
    return comp;
  }

  convertPunctuation(options = {}) {
    const comp = this.requireActiveComposition();
    const source = options.text ?? comp.displayText ?? comp.draft ?? '';
    const result = convertEastAsianPunctuation(source, {
      enabled: options.enabled ?? comp.punctuation.enabled
    });
    comp.displayText = result.text;
    comp.caret = result.text.length;
    comp.punctuation = { enabled: true, ...result, at: nowIso() };
    comp.updatedAt = nowIso();
    this.traceComposition(comp, 'punctuation.convert', { changes: result.changes });
    this.emit('punctuation-convert', comp);
    this.emit('composition-update', comp);
    return comp;
  }

  getViewState() {
    if (this.composition) {
      const comp = this.composition;
      const display = comp.displayText || comp.draft || '';
      const value = composeViewValue(this.text, comp.range, display);
      const caret = clampOffset(comp.caret ?? display.length, display);
      const selection = { start: comp.range.start + caret, end: comp.range.start + caret };
      return { value, selection, composition: structuredCloneSafe(comp), committed: this.getState() };
    }
    return {
      value: this.text,
      selection: { ...this.selection },
      composition: null,
      committed: this.getState()
    };
  }

  commitComposition(options = {}) {
    const comp = this.requireActiveComposition();
    let finalText = options.text ?? comp.displayText ?? comp.draft ?? '';
    if (options.convertPunctuation && comp.punctuation.enabled) {
      finalText = convertEastAsianPunctuation(finalText).text;
    }
    const range = { ...comp.range };
    const before = this.snapshotState();
    this.text = this.text.slice(0, range.start) + finalText + this.text.slice(range.end);
    const selection = options.selection
      ? normalizeSelection(options.selection, this.text)
      : { start: range.start + finalText.length, end: range.start + finalText.length };
    this.selection = selection;
    const entry = this.history.record(before, this.snapshotState(), {
      kind: 'ime-composition',
      compositionId: comp.id,
      payloadId: comp.payloadId,
      sceneId: comp.sceneId,
      source: comp.source,
      version: comp.version,
      candidateId: options.candidateId || comp.candidateId || null,
      groupId: comp.id,
      atomic: true
    });
    comp.status = 'committed';
    comp.finalText = finalText;
    comp.committedAt = nowIso();
    comp.transactionId = entry?.id || null;
    comp.selectionAfter = { ...this.selection };
    this.traceComposition(comp, 'composition.commit', {
      finalText,
      selectionAfter: this.selection,
      transactionId: comp.transactionId
    });
    this.lastComposition = comp;
    this.composition = null;
    this.validate('composition-commit');
    this.emit('composition-commit', { composition: comp, entry });
    this.emit('change', this.getState());
    this.emit('history', { entry });
    return { entry, composition: comp, state: this.getState() };
  }

  cancelComposition(options = {}) {
    const comp = this.requireActiveComposition();
    const reason = options.reason || 'user-cancel';
    comp.status = 'cancelled';
    comp.reason = reason;
    comp.cancelledAt = nowIso();
    this.selection = { ...comp.baseSelection };
    this.traceComposition(comp, 'composition.cancel', {
      reason,
      restoredSelection: { ...comp.baseSelection }
    });
    this.lastComposition = comp;
    this.composition = null;
    this.validation = this.lastValidation;
    this.emit('composition-cancel', comp);
    this.emit('selection', { ...this.selection });
    this.emit('change', this.getState());
    return comp;
  }

  failComposition(error = {}, context = {}) {
    const comp = this.composition;
    if (!comp) throw new CompositionStepError('COMPOSITION_MISSING', '失败时不存在组合态', context.location);
    if (comp.status === 'failed') return this.createReadOnlyRecord(comp, context);
    const location = error.location || context.location || {};
    const failure = {
      code: error.code || 'IME_COMPOSITION_STEP_FAILED',
      message: error.message || String(error),
      at: nowIso(),
      step: location.step || context.step || 'unknown',
      action: location.action || context.action || 'unknown',
      frameIndex: Number.isInteger(location.frameIndex) ? location.frameIndex : -1,
      path: location.path || '',
      failureLocation: location,
      failurePosition: location.position || location.path || `${location.step}@${location.frameIndex}`
    };
    comp.status = 'failed';
    comp.failure = failure;
    comp.failedAt = failure.at;
    comp.readonlyRecordId = context.recordId || uid('rec');
    this.traceComposition(comp, 'composition.failed', { failure });
    const record = this.createReadOnlyRecord(comp, { ...context, recordId: comp.readonlyRecordId });
    this.validation = { status: 'blocked', ok: false, issues: [failure], at: nowIso() };
    this.emit('composition-failed', { composition: comp, record, failure });
    this.emit('validation', this.validation);
    return record;
  }

  createReadOnlyRecord(comp, context = {}) {
    const record = {
      recordId: context.recordId || comp.readonlyRecordId || uid('rec'),
      kind: 'ime-composition-readonly-record',
      status: 'read-only',
      createdAt: nowIso(),
      fieldId: this.fieldId,
      source: comp.source,
      version: comp.version,
      schemaVersion: comp.schemaVersion,
      payloadId: comp.payloadId,
      sceneId: comp.sceneId,
      sessionId: comp.id,
      failureLocation: comp.failure?.failureLocation || comp.failure || null,
      failurePosition: comp.failure?.failurePosition || null,
      failure: structuredCloneSafe(comp.failure),
      base: {
        text: comp.baseText,
        selection: { ...comp.baseSelection },
        range: { ...comp.range }
      },
      lastRender: {
        displayText: comp.displayText,
        caret: comp.caret,
        candidates: structuredCloneSafe(comp.candidates),
        candidateIndex: comp.candidateIndex,
        candidateId: comp.candidateId
      },
      results: structuredCloneSafe(comp.results),
      trace: structuredCloneSafe(comp.trace),
      finalConfirmation: structuredCloneSafe(context.finalConfirmation || null),
      resumeReceipts: []
    };
    return deepFreeze(record);
  }

  applyFinalConfirmation(confirmation, context = {}) {
    if (!confirmation || typeof confirmation.text !== 'string') {
      throw new CompositionStepError(
        'FINAL_CONFIRMATION_MISSING',
        '恢复组合时缺少最终确认文本',
        { step: 'resume', action: 'apply-final-confirmation' }
      );
    }
    const record = context.record || null;
    const range = confirmation.range || confirmation.baseSelection || record?.base?.range || {
      start: this.selection.start,
      end: this.selection.end
    };
    const before = this.snapshotState();
    const start = clampOffset(range.start ?? 0, this.text);
    const end = clampOffset(range.end ?? start, this.text);
    this.text = this.text.slice(0, start) + confirmation.text + this.text.slice(end);
    this.selection = confirmation.selection
      ? normalizeSelection(confirmation.selection, this.text)
      : { start: start + confirmation.text.length, end: start + confirmation.text.length };
    const entry = this.history.record(before, this.snapshotState(), {
      kind: 'ime-final-confirmation',
      atomic: true,
      source: record?.source || confirmation.source || 'resume-record',
      version: record?.version || confirmation.version || 'unknown',
      recordId: record?.recordId || context.recordId || null,
      sessionId: record?.sessionId || null,
      candidateId: confirmation.candidateId || null,
      failureLocation: record?.failureLocation || context.failureLocation || null
    });
    if (this.composition?.status === 'failed') this.failedComposition = this.composition;
    this.composition = null;
    this.validate('resume-final-confirmation');
    const receipt = {
      resumeId: uid('res'),
      at: nowIso(),
      recordId: record?.recordId || context.recordId || null,
      source: record?.source || confirmation.source || 'resume-record',
      version: record?.version || confirmation.version || 'unknown',
      failureLocation: record?.failureLocation || context.failureLocation || null,
      transactionId: entry?.id || null,
      selection: { ...this.selection }
    };
    this.emit('composition-resumed', receipt);
    this.emit('change', this.getState());
    this.emit('history', { entry });
    return { entry, receipt, state: this.getState() };
  }

}

function structuredCloneSafe(value) {
  if (value === undefined) return null;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

export { deepFreeze };
