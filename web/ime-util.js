export const SCHEMA_VERSION = 'ime-payload/v1';

export const PUNCTUATION_MAP = Object.freeze({
  ',': '，',
  '.': '。',
  '?': '？',
  '!': '！',
  ':': '：',
  ';': '；',
  '(': '（',
  ')': '）',
  '[': '【',
  ']': '】'
});

export function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function clampOffset(offset, text) {
  const value = Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0;
  return Math.max(0, Math.min(text.length, value));
}

export function normalizeSelection(selection, text) {
  if (!selection) return { start: text.length, end: text.length };
  const start = clampOffset(selection.start ?? selection.anchor ?? 0, text);
  const end = clampOffset(selection.end ?? selection.focus ?? start, text);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export function convertEastAsianPunctuation(input, options = {}) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  if (options.enabled === false) return { text, converted: false, changes: [] };
  const map = options.map || PUNCTUATION_MAP;
  const changes = [];
  let output = '';
  for (let index = 0; index < text.length; index += 1) {
    const from = text[index];
    const to = Object.prototype.hasOwnProperty.call(map, from) ? map[from] : from;
    if (to !== from) changes.push({ index, from, to });
    output += to;
  }
  return { text: output, converted: changes.length > 0, changes };
}

export function composeViewValue(baseText, range, displayText) {
  const start = clampOffset(range?.start ?? 0, baseText);
  const end = clampOffset(range?.end ?? start, baseText);
  return baseText.slice(0, start) + (displayText ?? '') + baseText.slice(end);
}

export function locationFromFrame(frame, frameIndex, sceneId = '') {
  const fault = frame?.fault || {};
  return {
    step: fault.step || frame?.action || 'unknown',
    action: frame?.action || fault.action || 'unknown',
    frameIndex: Number.isInteger(frameIndex) ? frameIndex : (fault.frameIndex ?? -1),
    path: fault.path || `scenes[${sceneId || 'current'}].frames[${frameIndex}]`,
    position: fault.position || `${frame?.id || 'frame'}@${frameIndex}`
  };
}

export class CompositionStepError extends Error {
  constructor(code, message, location = {}) {
    super(`[${code || 'IME_COMPOSITION_STEP_FAILED'}] ${message}`);
    this.name = 'CompositionStepError';
    this.code = code || 'IME_COMPOSITION_STEP_FAILED';
    this.location = location;
  }
}

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

export class EditHistory {
  constructor(limit = 200) {
    this.limit = limit;
    this.entries = [];
    this.future = [];
    this.log = [];
  }

  get depth() {
    return this.entries.length;
  }

  get transactionCount() {
    return this.log.length;
  }

  get canUndo() {
    return this.entries.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  record(before, after, meta = {}) {
    if (before.text === after.text && before.start === after.start && before.end === after.end) {
      return null;
    }
    const entry = {
      id: uid('tx'),
      at: nowIso(),
      before: { ...before },
      after: { ...after },
      meta: { ...meta }
    };
    this.entries.push(entry);
    this.log.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    this.future = [];
    return entry;
  }

  undo() {
    const entry = this.entries.pop();
    if (!entry) return null;
    this.future.push(entry);
    return { ...entry.before };
  }

  redo() {
    const entry = this.future.pop();
    if (!entry) return null;
    this.entries.push(entry);
    return { ...entry.after };
  }

  clear() {
    this.entries = [];
    this.future = [];
    this.log = [];
  }
}

export function validateField(config, text) {
  const label = config?.label || config?.fieldId || '字段';
  const issues = [];
  if (config?.required && text.trim().length === 0) {
    issues.push({ code: 'REQUIRED', severity: 'error', message: `${label}不能为空` });
  }
  if (Number.isFinite(config?.maxLength) && text.length > config.maxLength) {
    issues.push({
      code: 'MAX_LENGTH',
      severity: 'error',
      message: `${label}最多 ${config.maxLength} 个 UTF-16 字符，当前 ${text.length} 个`
    });
  }
  if (config?.pattern && !config.pattern.test(text)) {
    issues.push({ code: 'PATTERN', severity: 'error', message: config.patternMessage || `${label}格式不正确` });
  }
  return { ok: issues.length === 0, status: issues.length ? 'invalid' : 'valid', issues };
}
