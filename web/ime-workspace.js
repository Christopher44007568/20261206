import { ImeEditorCore } from './ime-core.js';
import {
  CompositionStepError,
  deepFreeze,
  locationFromFrame,
  nowIso,
  uid
} from './ime-util.js';

export class TraceStore {
  constructor() {
    this.events = [];
    this.records = new Map();
    this.resumes = [];
  }

  add(event) {
    const { seq: localSeq, at: eventAt, ...rest } = event;
    const record = {
      seq: this.events.length + 1,
      at: eventAt || nowIso(),
      ...rest,
      localSeq: localSeq ?? null
    };
    this.events.push(record);
    return record;
  }

  addRecord(record) {
    const frozen = deepFreeze(record);
    this.records.set(frozen.recordId, frozen);
    return frozen;
  }

  getRecord(recordId) {
    return this.records.get(recordId) || null;
  }

  addResume(receipt) {
    this.resumes.push(receipt);
    return receipt;
  }

  queryEvents(filters = {}) {
    const text = String(filters.text || '').toLowerCase();
    return this.events.filter((event) => {
      if (filters.source && event.source !== filters.source) return false;
      if (filters.version && event.version !== filters.version) return false;
      if (filters.fieldId && event.fieldId !== filters.fieldId) return false;
      if (filters.kind && !String(event.kind || '').includes(filters.kind)) return false;
      if (text) {
        const haystack = JSON.stringify(event).toLowerCase();
        if (!haystack.includes(text)) return false;
      }
      return true;
    });
  }

  queryRecords(filters = {}) {
    const text = String(filters.text || '').toLowerCase();
    return [...this.records.values()].filter((record) => {
      if (filters.source && record.source !== filters.source) return false;
      if (filters.version && record.version !== filters.version) return false;
      if (filters.fieldId && record.fieldId !== filters.fieldId) return false;
      if (filters.status && record.status !== filters.status) return false;
      if (text && !JSON.stringify(record).toLowerCase().includes(text)) return false;
      return true;
    });
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class EditorWorkspace {
  constructor(options = {}) {
    this.traces = new TraceStore();
    this.fields = new Map();
    this.activeFieldId = null;
    this.view = null;
    this.payload = null;
    this.frameCursor = -1;
    this.playbackToken = null;
    this.punctuationEnabled = options.punctuationEnabled !== false;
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

  addField(config) {
    const fieldId = config.fieldId;
    if (!fieldId) throw new Error('fieldId is required');
    const core = new ImeEditorCore({ ...config, punctuationEnabled: this.punctuationEnabled });
    core.on('trace', (event) => {
      const normalized = { ...event };
      if (event.failure?.failureLocation) normalized.failureLocation = event.failure.failureLocation;
      if (event.failure?.failurePosition) normalized.failurePosition = event.failure.failurePosition;
      this.traces.add(normalized);
    });
    this.fields.set(fieldId, { config: { ...config }, core });
    if (!this.activeFieldId) this.activeFieldId = fieldId;
    return core;
  }

  hasField(fieldId) {
    return this.fields.has(fieldId);
  }

  core(fieldId = this.activeFieldId) {
    const entry = this.fields.get(fieldId);
    if (!entry) throw new CompositionStepError('FIELD_NOT_FOUND', `未知字段：${fieldId}`, {
      step: 'field-route', action: 'select-field', fieldId
    });
    return entry.core;
  }

  attachView(view) {
    this.view = view;
    this.render();
  }

  render() {
    const core = this.core();
    const viewState = core.getViewState();
    viewState.field = this.fields.get(this.activeFieldId).config;
    viewState.punctuationEnabled = this.punctuationEnabled;
    viewState.frameCursor = this.frameCursor;
    viewState.frameCount = this.payload?.frames?.length || 0;
    this.view?.render?.(viewState);
    this.emit('render', viewState);
    return viewState;
  }

  selectField(fieldId, options = {}) {
    if (!this.fields.has(fieldId)) {
      throw new CompositionStepError('FIELD_NOT_FOUND', `无法切换到未知字段：${fieldId}`, {
        step: 'field-switch', action: 'select-field', fieldId
      });
    }
    const previous = this.activeFieldId;
    if (previous && previous !== fieldId) {
      const oldCore = this.core(previous);
      if (oldCore.composition?.status === 'active') {
        oldCore.cancelComposition({ reason: `field-switch:${fieldId}` });
        this.traces.add({
          kind: 'composition.cancelled-for-field-switch',
          source: options.source || 'ui',
          fieldId: previous,
          targetFieldId: fieldId,
          sessionId: oldCore.lastComposition?.id || null,
          reason: 'old-composition-sealed'
        });
      }
    }
    this.activeFieldId = fieldId;
    this.frameCursor = -1;
    this.traces.add({
      kind: 'field.switch',
      source: options.source || 'ui',
      fieldId,
      fromFieldId: previous || null,
      reason: options.reason || 'tab'
    });
    this.render();
    this.emit('field-change', { fieldId, previous });
    return this.core();
  }

  setPunctuationEnabled(enabled) {
    this.punctuationEnabled = Boolean(enabled);
    this.traces.add({ kind: 'punctuation.setting', source: 'ui', enabled: this.punctuationEnabled });
    this.render();
    return this.punctuationEnabled;
  }

  resetTracking() {
    this.traces = new TraceStore();
    this.frameCursor = -1;
    this.stopPlayback();
    this.render();
    this.emit('tracking-reset');
    return this.traces;
  }

  normalizePayload(input) {
    const payload = input?.payload && typeof input.payload === 'object' ? input.payload : input;
    if (!payload || typeof payload !== 'object') {
      throw new CompositionStepError('PAYLOAD_INVALID', '模拟载荷不是对象', { step: 'payload', action: 'parse' });
    }
    if (!Array.isArray(payload.frames) || payload.frames.length === 0) {
      throw new CompositionStepError('PAYLOAD_FRAMES_EMPTY', '模拟载荷缺少可渲染 frames', {
        step: 'payload', action: 'parse'
      });
    }
    if (!payload.fieldId) {
      throw new CompositionStepError('PAYLOAD_FIELD_MISSING', '模拟载荷缺少 fieldId', {
        step: 'payload', action: 'parse'
      });
    }
    return {
      schemaVersion: payload.schemaVersion || 'ime-payload/v1',
      payloadVersion: payload.payloadVersion || payload.version || 'unknown',
      payloadId: payload.payloadId || payload.id || uid('payload'),
      source: payload.source || 'go-ime-proxy',
      version: payload.version || payload.payloadVersion || 'unknown',
      sceneId: payload.sceneId || payload.scene?.id || payload.id || 'payload',
      title: payload.title || payload.scene?.title || '',
      fieldId: payload.fieldId,
      initialText: payload.initialText ?? payload.scene?.initialText ?? '',
      baseSelection: payload.baseSelection || payload.scene?.baseSelection || null,
      punctuationEnabled: payload.punctuationEnabled !== false,
      frames: payload.frames,
      finalConfirmation: payload.finalConfirmation || payload.scene?.finalConfirmation || null,
      raw: payload
    };
  }

  setPayload(payload) {
    this.payload = this.normalizePayload(payload);
    this.frameCursor = -1;
    this.traces.add({
      kind: 'payload.received',
      source: this.payload.source,
      version: this.payload.version,
      fieldId: this.payload.fieldId,
      payloadId: this.payload.payloadId,
      sceneId: this.payload.sceneId,
      frameCount: this.payload.frames.length
    });
    return this.payload;
  }

  prepareScene(scene, payload = null) {
    const normalized = this.setPayload(payload || { ...scene, frames: scene.frames });
    if (!this.hasField(normalized.fieldId)) {
      this.addField({ fieldId: normalized.fieldId, label: normalized.fieldId, text: normalized.initialText });
    }
    this.selectField(normalized.fieldId, { reason: 'load-scene', source: normalized.source });
    const core = this.core(normalized.fieldId);
    core.reset(normalized.initialText, normalized.baseSelection);
    this.frameCursor = -1;
    this.render();
    return normalized;
  }

  applyFrame(frame, frameIndex = this.frameCursor + 1, payload = this.payload) {
    if (!payload) throw new CompositionStepError('PAYLOAD_MISSING', '尚未载入模拟载荷', { step: 'payload', action: 'apply-frame' });
    const index = Number.isInteger(frameIndex) ? frameIndex : 0;
    const targetId = frame.fieldId || payload.fieldId;
    if (!this.hasField(targetId)) {
      this.addField({ fieldId: targetId, label: targetId, text: payload.initialText || '' });
    }
    const core = this.core(targetId);
    const frameContext = {
      payloadId: payload.payloadId,
      source: payload.source,
      version: payload.version,
      schemaVersion: payload.schemaVersion,
      sceneId: payload.sceneId
    };

    if (frame.fault) {
      throw new CompositionStepError(
        frame.fault.code || 'IME_STEP_FAILED',
        frame.fault.message || '模拟组合步骤失败',
        locationFromFrame(frame, index, payload.sceneId)
      );
    }

    switch (frame.action) {
      case 'composition-start':
        core.beginComposition({
          id: frame.compositionId,
          mode: frame.mode || 'mock',
          ...frameContext,
          punctuationEnabled: payload.punctuationEnabled
        });
        core.updateComposition({ ...frame, action: frame.action, frameIndex: index });
        break;
      case 'composition-update':
        core.updateComposition({ ...frame, frameIndex: index });
        break;
      case 'candidate-switch':
        if (frame.candidateId && core.composition?.candidates?.some((item) => item.id === frame.candidateId)) {
          core.switchCandidate(frame.candidateId);
        } else if (Number.isInteger(frame.candidateIndex) && core.composition?.candidates?.length) {
          core.switchCandidate(frame.candidateIndex);
        }
        core.updateComposition({ ...frame, action: frame.action, frameIndex: index });
        break;
      case 'punctuation-convert':
        core.updateComposition({ ...frame, action: frame.action, frameIndex: index });
        core.traceComposition(core.composition, 'punctuation.convert', {
          changes: frame.punctuation?.changes || (frame.punctuation?.input
            ? [{ index: -1, from: frame.punctuation.input, to: frame.punctuation.output }]
            : [])
        });
        break;
      case 'composition-commit':
        core.commitComposition({ text: frame.text, candidateId: frame.candidateId, selection: frame.selection });
        break;
      case 'composition-cancel':
        core.cancelComposition({ reason: frame.reason || 'payload-cancel' });
        if (frame.selection) core.setSelection(frame.selection.start, frame.selection.end ?? frame.selection.start);
        break;
      case 'workspace-paste':
        this.pasteText(frame.pasteText || '', {
          fieldId: targetId,
          source: 'payload-frame',
          flushComposition: frame.flushComposition !== false,
          frameIndex: index
        });
        break;
      case 'workspace-undo':
        this.undo({ fieldId: targetId, source: frame.reason || 'payload-undo', frameIndex: index });
        break;
      default:
        if (frame.displayText || frame.draft || frame.candidates) {
          core.updateComposition({ ...frame, action: frame.action || 'frame-update', frameIndex: index });
        } else {
          this.traces.add({
            kind: `frame.${frame.action || 'unknown'}`,
            source: payload.source,
            version: payload.version,
            fieldId: targetId,
            frameIndex: index,
            frameId: frame.id || null
          });
        }
    }

    this.frameCursor = index;
    this.traces.add({
      kind: 'payload.frame.applied',
      source: payload.source,
      version: payload.version,
      fieldId: targetId,
      payloadId: payload.payloadId,
      sceneId: payload.sceneId,
      frameIndex: index,
      frameId: frame.id || null,
      action: frame.action
    });
    this.render();
    this.emit('frame', { frame, index, state: core.getState() });
    return { frame, index, state: core.getState() };
  }

  handleFrameError(error, frame, frameIndex, payload = this.payload) {
    const index = Number.isInteger(frameIndex) ? frameIndex : 0;
    const targetId = frame?.fieldId || payload?.fieldId || this.activeFieldId;
    const core = this.core(targetId);
    const location = error.location || locationFromFrame(frame || {}, index, payload?.sceneId);
    let record;
    if (core.composition) {
      record = core.failComposition(error, {
        location,
        finalConfirmation: payload?.finalConfirmation || frame?.finalConfirmation || null,
        payloadId: payload?.payloadId || null,
        source: payload?.source,
        version: payload?.version
      });
    } else {
      record = deepFreeze({
        recordId: uid('rec'),
        kind: 'editor-step-readonly-record',
        status: 'read-only',
        createdAt: nowIso(),
        fieldId: targetId,
        source: payload?.source || 'workspace',
        version: payload?.version || 'unknown',
        failureLocation: location,
        failurePosition: location.position,
        failure: { code: error.code, message: error.message, at: nowIso(), ...location },
        finalConfirmation: payload?.finalConfirmation || null,
        results: [],
        trace: []
      });
    }
    this.traces.addRecord(record);
    this.traces.add({
      kind: 'readonly-record.frozen',
      source: record.source,
      version: record.version,
      fieldId: record.fieldId,
      recordId: record.recordId,
      payloadId: record.payloadId || null,
      failureLocation: record.failureLocation,
      failurePosition: record.failurePosition
    });
    this.render();
    this.emit('record-created', record);
    return record;
  }

  applyNextFrame() {
    if (!this.payload) throw new CompositionStepError('PAYLOAD_MISSING', '尚未载入模拟载荷', { step: 'payload' });
    const nextIndex = this.frameCursor + 1;
    if (nextIndex >= this.payload.frames.length) return null;
    const frame = this.payload.frames[nextIndex];
    try {
      return this.applyFrame(frame, nextIndex);
    } catch (error) {
      this.handleFrameError(error, frame, nextIndex);
      throw error;
    }
  }

  stopPlayback() {
    if (this.playbackToken) this.playbackToken.cancelled = true;
    this.playbackToken = null;
  }

  async playPayload(payload, options = {}) {
    this.stopPlayback();
    const normalized = payload ? this.setPayload(payload) : this.payload;
    if (!normalized) throw new CompositionStepError('PAYLOAD_MISSING', '没有可播放载荷', { step: 'playback' });
    const token = { cancelled: false };
    this.playbackToken = token;
    const delay = Number.isFinite(options.delay) ? options.delay : 260;
    const results = [];
    for (let index = 0; index < normalized.frames.length; index += 1) {
      if (token.cancelled) return { ok: false, cancelled: true, results };
      const frame = normalized.frames[index];
      try {
        const result = this.applyFrame(frame, index, normalized);
        results.push({ index, ok: true, action: frame.action });
        this.emit('play-progress', { index, total: normalized.frames.length, frame });
      } catch (error) {
        const record = this.handleFrameError(error, frame, index, normalized);
        results.push({ index, ok: false, action: frame.action, error: error.message, recordId: record.recordId });
        this.playbackToken = null;
        return { ok: false, failedIndex: index, record, results };
      }
      if (delay > 0 && index < normalized.frames.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    this.playbackToken = null;
    this.emit('play-complete', { results });
    return { ok: true, results };
  }

  pasteText(text, options = {}) {
    const fieldId = options.fieldId || this.activeFieldId;
    const core = this.core(fieldId);
    let flushed = null;
    if (core.composition?.status === 'active' && options.flushComposition !== false) {
      flushed = core.commitComposition({});
      this.traces.add({
        kind: 'composition.flush-before-paste',
        source: options.source || 'paste',
        fieldId,
        compositionId: flushed.composition.id,
        transactionId: flushed.entry?.id || null,
        atomic: true
      });
    }
    const pasteEntry = core.insertText(text, {
      kind: 'paste',
      source: options.source || 'paste',
      frameIndex: options.frameIndex ?? null
    });
    this.traces.add({
      kind: 'editor.paste',
      source: options.source || 'paste',
      fieldId,
      length: String(text ?? '').length,
      transactionId: pasteEntry?.id || null,
      flushedTransactionId: flushed?.entry?.id || null
    });
    this.render();
    this.emit('paste', { text, flushed, entry: pasteEntry });
    return { flushed, entry: pasteEntry };
  }

  undo(options = {}) {
    const fieldId = options.fieldId || this.activeFieldId;
    const core = this.core(fieldId);
    let compositionFlush = null;
    if (core.composition?.status === 'active') {
      compositionFlush = core.commitComposition({});
      this.traces.add({
        kind: 'composition.flush-before-undo',
        source: options.source || 'undo',
        fieldId,
        compositionId: compositionFlush.composition.id,
        transactionId: compositionFlush.entry?.id || null,
        atomic: true
      });
      const restored = core.undo();
      this.traces.add({
        kind: 'editor.undo-composition-transaction',
        source: options.source || 'undo',
        fieldId,
        restoredText: restored?.text ?? null,
        flushedTransactionId: compositionFlush.entry?.id || null
      });
      this.render();
      this.emit('undo', { compositionFlush, restored, policy: 'flush-composition-then-undo' });
      return { compositionFlush, restored, policy: 'flush-composition-then-undo' };
    }
    const restored = core.undo();
    this.traces.add({
      kind: 'editor.undo',
      source: options.source || 'undo',
      fieldId,
      restoredText: restored?.text ?? null
    });
    this.render();
    this.emit('undo', { restored });
    return { restored };
  }

  redo(options = {}) {
    const core = this.core(options.fieldId || this.activeFieldId);
    const restored = core.redo();
    this.traces.add({ kind: 'editor.redo', source: options.source || 'redo', fieldId: core.fieldId });
    this.render();
    this.emit('redo', { restored });
    return { restored };
  }

  cancelComposition(options = {}) {
    const core = this.core(options.fieldId || this.activeFieldId);
    const comp = core.cancelComposition({ reason: options.reason || 'button-cancel' });
    this.traces.add({
      kind: 'composition.cancel',
      source: options.source || 'ui',
      fieldId: core.fieldId,
      sessionId: comp.id,
      restoredSelection: comp.baseSelection,
      reason: comp.reason
    });
    this.render();
    return comp;
  }

  chooseCandidate(candidate, options = {}) {
    const core = this.core(options.fieldId || this.activeFieldId);
    if (typeof candidate === 'string') {
      core.switchCandidate(candidate);
    } else {
      core.switchCandidate(candidate?.id ?? candidate?.index ?? 0);
    }
    const comp = core.composition;
    const finalText = options.text || comp?.displayText || comp?.draft || '';
    const result = core.commitComposition({
      text: finalText,
      candidateId: comp?.candidateId || null
    });
    this.traces.add({
      kind: 'candidate.choose-commit',
      source: options.source || 'candidate-ui',
      fieldId: core.fieldId,
      candidateId: result.composition.candidateId,
      transactionId: result.entry?.id || null
    });
    this.render();
    return result;
  }

  ingestRecord(record) {
    return this.traces.addRecord(record);
  }

  resumeRecord(recordIdOrRecord, options = {}) {
    const record = typeof recordIdOrRecord === 'string'
      ? this.traces.getRecord(recordIdOrRecord)
      : this.traces.addRecord(recordIdOrRecord);
    if (!record) {
      throw new CompositionStepError('READONLY_RECORD_NOT_FOUND', '找不到失败只读记录', {
        step: 'resume', action: 'load-record', recordId: String(recordIdOrRecord)
      });
    }
    if (record.status !== 'read-only') {
      throw new CompositionStepError('RECORD_NOT_READONLY', '只有失败后的只读记录可以恢复', {
        step: 'resume', action: 'validate-record', recordId: record.recordId, status: record.status
      });
    }
    if (!record.finalConfirmation || typeof record.finalConfirmation.text !== 'string') {
      throw new CompositionStepError('FINAL_CONFIRMATION_MISSING', '只读记录缺少最终确认，不能继续组合', {
        step: 'resume', action: 'apply-final-confirmation', recordId: record.recordId,
        failureLocation: record.failureLocation
      });
    }
    if (this.activeFieldId !== record.fieldId) {
      this.selectField(record.fieldId, { reason: 'resume-readonly-record', source: options.source || 'trace-filter' });
    }
    const core = this.core(record.fieldId);
    const result = core.applyFinalConfirmation(record.finalConfirmation, { record });
    this.traces.addResume(result.receipt);
    this.traces.add({
      kind: 'composition.resumed-with-final-confirmation',
      source: record.source,
      version: record.version,
      fieldId: record.fieldId,
      recordId: record.recordId,
      resumeId: result.receipt.resumeId,
      transactionId: result.entry?.id || null,
      failureLocation: record.failureLocation,
      failurePosition: record.failurePosition
    });
    this.render();
    this.emit('record-resumed', result.receipt);
    return result.receipt;
  }

  queryTraceEvents(filters) {
    return this.traces.queryEvents(filters);
  }

  queryRecords(filters) {
    return this.traces.queryRecords(filters);
  }
}
