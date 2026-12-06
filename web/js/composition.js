// IME 组合状态机。
// 阶段：idle（空闲）/ composing（组合中）/ candidate（候选切换中）。
// 事件历史区分 composition / candidate / commit 三类记录，关闭会话时
// 归档但不影响正在进行的新会话。

export const Phase = Object.freeze({
  IDLE: 'idle',
  COMPOSING: 'composing',
  CANDIDATE: 'candidate',
});

let sessionSeq = 0;

export class CompositionController {
  constructor() {
    this.activeField = null;
    this.phase = Phase.IDLE;
    this.draft = '';
    this.sessionId = 0;
    // 每个字段保留各自草稿，切语言规则后草稿不丢。
    this.drafts = new Map();
    this.currentLog = [];
    this.archives = [];
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this.snapshot());
  }

  record(type, payload = {}) {
    this.currentLog.push({
      seq: this.currentLog.length + 1,
      sessionId: this.sessionId,
      fieldId: this.activeField,
      type,
      phase: this.phase,
      at: Date.now(),
      ...payload,
    });
    this.emit();
  }

  // 进入某字段：若旧字段仍在组合，先结束旧组合再切换。
  focusField(fieldId) {
    if (this.activeField && this.activeField !== fieldId && this.phase !== Phase.IDLE) {
      this.endComposition('field-switch');
    }
    this.activeField = fieldId;
    this.draft = this.drafts.get(fieldId) || '';
    this.record('focus', { fieldId });
  }

  startComposition(fieldId, initialDraft = '') {
    if (this.activeField && this.activeField !== fieldId && this.phase !== Phase.IDLE) {
      this.endComposition('field-switch');
    }
    if (this.sessionId === 0) {
      this.sessionId = ++sessionSeq;
      this.currentLog = [];
    }
    this.activeField = fieldId;
    this.phase = Phase.COMPOSING;
    this.draft = initialDraft;
    this.drafts.set(fieldId, this.draft);
    this.record('composition', { action: 'start', draft: this.draft });
  }

  updateComposition(text) {
    if (this.phase === Phase.IDLE) return;
    this.phase = Phase.COMPOSING;
    this.draft = text;
    this.drafts.set(this.activeField, text);
    this.record('composition', { action: 'update', draft: text });
  }

  // 候选词切换：独立状态，不改变草稿归属字段。
  switchCandidate(candidate) {
    if (this.phase === Phase.IDLE) return;
    this.phase = Phase.CANDIDATE;
    this.record('candidate', { action: 'switch', candidate });
  }

  // 候选确认后仍处于组合中，直到 commit / endComposition。
  confirmCandidate(candidate) {
    if (this.phase === Phase.IDLE) return;
    this.phase = Phase.COMPOSING;
    this.record('candidate', { action: 'confirm', candidate });
  }

  // 提交组合文本：半截输入在此刻才成为正式值，校验只能在其后触发。
  commit(text) {
    if (this.phase === Phase.IDLE) return null;
    const committed = String(text ?? this.draft);
    const fieldId = this.activeField;
    this.record('commit', { action: 'commit', text: committed });
    this.phase = Phase.IDLE;
    this.draft = '';
    this.drafts.set(fieldId, committed);
    this.emit();
    return { fieldId, value: committed };
  }

  // 结束组合但不提交（切字段、切语言规则、失焦等）。草稿保留。
  endComposition(reason = 'blur') {
    if (this.phase === Phase.IDLE) return null;
    const fieldId = this.activeField;
    const keptDraft = this.draft;
    this.drafts.set(fieldId, keptDraft);
    this.record('composition', { action: 'end', reason, keptDraft });
    this.phase = Phase.IDLE;
    this.draft = '';
    this.emit();
    return { fieldId, draft: keptDraft, reason };
  }

  // 切换语言规则：结束当前组合，草稿保留，字段不丢。
  switchLanguage(ruleLang) {
    let ended = null;
    if (this.phase !== Phase.IDLE) {
      ended = this.endComposition('language-switch');
    }
    this.record('language', { action: 'switch', ruleLang });
    return { ruleLang, ended, retainedField: this.activeField };
  }

  isComposing() {
    return this.phase !== Phase.IDLE;
  }

  // 任一字段处于半截组合时，表单提交必须被拦截。
  canSubmit() {
    return this.phase === Phase.IDLE;
  }

  // 关闭并归档当前会话；重新进入时开启全新会话，历史留档不干扰操作。
  closeSession() {
    if (this.phase !== Phase.IDLE) {
      this.endComposition('session-close');
    }
    if (this.sessionId !== 0) {
      this.archives.push({
        sessionId: this.sessionId,
        closedAt: Date.now(),
        events: this.currentLog.slice(),
      });
    }
    this.sessionId = 0;
    this.currentLog = [];
    this.phase = Phase.IDLE;
    this.activeField = null;
    this.draft = '';
    this.emit();
  }

  reopenSession() {
    // 归档保持只读，不参与当前状态判断。
    this.sessionId = ++sessionSeq;
    this.currentLog = [];
    this.phase = Phase.IDLE;
    this.draft = '';
    this.record('session', { action: 'reopen', archivedSessions: this.archives.length });
  }

  getDraft(fieldId) {
    return this.drafts.get(fieldId) || '';
  }

  history() {
    return this.currentLog.slice();
  }

  snapshot() {
    return {
      sessionId: this.sessionId,
      activeField: this.activeField,
      phase: this.phase,
      draft: this.draft,
      isComposing: this.isComposing(),
      canSubmit: this.canSubmit(),
      historyLength: this.currentLog.length,
      archivedSessions: this.archives.length,
    };
  }
}
