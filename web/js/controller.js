import { KIND, KIND_LABEL } from './config.js';
import { classifyError } from './errors.js';
import { findRealOutcome, reconcileView } from './ledger-client.js';

export const NODE = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  ERROR: 'error',
  CANCELED: 'canceled',
});

export const MAX_ATTEMPTS = 3; // initial attempt + up to two automatic retries

function sleep(ms, signal, timers) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = timers.setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      timers.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

// Framework-free per-module state machine. Each module (drill-a, drill-b, or a
// route reader host) owns one controller; retrying one controller never touches
// another controller or the shell preferences.
export class LazyRouteController {
  constructor(options = {}) {
    this.moduleId = options.moduleId || 'module';
    this.route = options.route || this.moduleId;
    this.loader = options.loader;
    this.ledger = options.ledger || null;
    this.maxAttempts = options.maxAttempts || MAX_ATTEMPTS;
    this.retryDelays = options.retryDelays || [500, 1000];
    this.autoRetryDefault = options.autoRetry ?? true;
    this.timers = options.timers || {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      now: () => Date.now(),
    };
    this.listeners = new Set();
    this._ac = null;
    this._cycleSeq = 0;
    this.state = {
      moduleId: this.moduleId,
      route: this.route,
      status: NODE.IDLE,
      phase: null,
      scenario: null,
      attempt: 0,
      generation: 0,
      cycleToken: null,
      requestId: null,
      seq: null,
      resultToken: null,
      content: null,
      error: null,
      consecutiveFailures: 0,
      circuitOpen: false,
      autoRetryEnabled: this.autoRetryDefault,
      circuitNote: '',
      cancelInfo: null,
      reconcile: null,
      updatedAt: null,
    };
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event, payload) {
    for (const fn of this.listeners) {
      try { fn(event, payload); } catch { /* a view listener must not break the machine */ }
    }
  }

  #patch(patch) {
    Object.assign(this.state, patch, { updatedAt: this.timers.now() });
    this.emit('state', this.snapshot());
  }

  snapshot() {
    return {
      ...this.state,
      error: this.state.error ? this.state.error.toJSON?.() || { ...this.state.error } : null,
      content: this.state.content ? { ...this.state.content } : null,
      reconcile: this.state.reconcile ? { ...this.state.reconcile } : null,
      cancelInfo: this.state.cancelInfo ? { ...this.state.cancelInfo } : null,
    };
  }

  trace(text, tone = 'info') {
    const payload = { moduleId: this.moduleId, text, tone, at: this.timers.now() };
    this.emit('trace', payload);
    return payload;
  }

  // Start (or rebuild) this module only. A new load supersedes any in-flight
  // cycle via the generation guard and aborts its signal.
  async load(options = {}) {
    const scenario = options.scenario || this.state.scenario || 'normal';
    const autoRetry = options.autoRetry ?? this.state.autoRetryEnabled ?? this.autoRetryDefault;
    this._ac?.abort();
    const ac = new AbortController();
    this._ac = ac;
    const generation = this.state.generation + 1;
    this.state.generation = generation;
    this._cycleSeq += 1;
    const cycleToken = options.cycleToken || `cycle-${this.moduleId}-${this._cycleSeq}-${Math.random().toString(16).slice(2, 8)}`;

    this.state.cycleToken = cycleToken;
    this.state.scenario = scenario;
    this.state.status = NODE.LOADING;
    this.state.phase = 'plan';
    this.state.attempt = 0;
    this.state.error = null;
    this.state.resultToken = null;
    this.state.content = null;
    this.state.requestId = null;
    this.state.seq = null;
    this.state.consecutiveFailures = 0;
    this.state.circuitOpen = false;
    this.state.circuitNote = '';
    this.state.cancelInfo = null;
    this.state.reconcile = null;
    this.state.autoRetryEnabled = autoRetry;
    this.#patch({});
    this.trace(`[${this.moduleId}] 正在准备延迟加载…`);

    const outcome = await this.#runCycle({ generation, cycleToken, scenario, autoRetry, signal: ac.signal });

    if (generation !== this.state.generation) return outcome;
    if (outcome.canceled) return outcome;
    if (outcome.ok) {
      const result = outcome.result || {};
      this.state.status = NODE.READY;
      this.state.phase = 'render';
      this.state.content = result.content || result;
      this.state.resultToken = result.resultToken || this.state.content?.resultToken || null;
      this.state.requestId = result.requestId || this.state.requestId;
      this.state.seq = result.seq ?? this.state.seq;
      this.state.consecutiveFailures = 0;
      this.state.circuitOpen = false;
      this.state.circuitNote = '';
      this.#patch({});
      this.trace(`[${this.moduleId}] 成功，令牌 ${this.state.resultToken || '（无令牌）'}`, 'ok');
      this.emit('ready', this.snapshot());
      return outcome;
    }
    return outcome;
  }

  async #runCycle({ generation, cycleToken, scenario, autoRetry, signal }) {
    let attempt = 0;
    while (true) {
      if (generation !== this.state.generation || this.state.status === NODE.CANCELED) {
        return { canceled: true };
      }
      this.state.attempt = attempt;
      this.state.phase = attempt === 0 ? 'plan' : 'retry';
      this.#patch({});
      let result;
      try {
        result = await this.loader.run({
          scenario,
          cycleToken,
          attempt,
          signal,
          moduleId: this.moduleId,
          onPhase: (phase) => { this.state.phase = phase; this.emit('state', this.snapshot()); },
        });
      } catch (err) {
        const failure = classifyError(err, { phase: this.state.phase });
        if (failure.kind === KIND.CANCELED || this.state.status === NODE.CANCELED || generation !== this.state.generation) {
          return { canceled: true, error: failure };
        }
        this.state.consecutiveFailures += 1;
        this.state.error = failure;
        this.state.requestId = failure.requestId || this.state.requestId;
        this.#patch({});
        this.trace(`[${this.moduleId}] error / ${failure.kind}：${failure.message}`, 'error');

        const attemptsLeft = attempt + 1 < this.maxAttempts;
        const shouldAutoRetry = autoRetry
          && failure.kind === KIND.RESOURCE
          && attemptsLeft
          && this.state.consecutiveFailures < this.maxAttempts;
        if (shouldAutoRetry) {
          const delay = this.retryDelays[Math.min(attempt, this.retryDelays.length - 1)] ?? 500;
          this.trace(`[${this.moduleId}] ${KIND_LABEL[failure.kind]}第 ${this.state.consecutiveFailures} 次失败，${delay}ms 后自动重试（${attempt + 1}/${this.maxAttempts}）`, 'warn');
          this.state.phase = 'retry-wait';
          this.#patch({});
          try {
            await sleep(delay, signal, this.timers);
          } catch {
            return { canceled: true, error: failure };
          }
          if (generation !== this.state.generation || this.state.status === NODE.CANCELED) {
            return { canceled: true, error: failure };
          }
          attempt += 1;
          continue;
        }
        this.#commitTerminalError(failure);
        return { ok: false, error: failure };
      }
      // A late resolution after cancel or after a newer load must never commit
      // over the explicit node / newer generation.
      if (generation !== this.state.generation || this.state.status === NODE.CANCELED) {
        return { canceled: true, result };
      }
      return { ok: true, result };
    }
  }

  #commitTerminalError(failure) {
    const cf = this.state.consecutiveFailures;
    this.state.status = NODE.ERROR;
    this.state.phase = 'failed';
    this.state.circuitOpen = failure.kind === KIND.RESOURCE && cf >= this.maxAttempts;
    if (failure.kind === KIND.VERSION) {
      this.state.circuitNote = '版本守卫：服务器模块版本比页面代码新，请刷新页面加载新代码，不要继续使用旧代码。';
    } else if (this.state.circuitOpen) {
      this.state.circuitNote = `已连续失败 ${cf} 次，自动重试已停止；请手动重试该模块。`;
    } else {
      this.state.circuitNote = `已连续失败 ${cf} 次，自动重试已停止；请手动重试该模块。`;
    }
    this.#patch({});
    this.trace(`[${this.moduleId}] 停在错误节点（${failure.kind}）：${this.state.circuitNote}`, 'error');
    this.emit('error', this.snapshot());
  }

  // User cancel: commit the explicit terminal node synchronously. Any late
  // resolution/rejection from the old cycle is neutralized by the state checks
  // inside #runCycle and must never move this controller off CANCELED.
  cancel(reason = '用户取消') {
    if (this.state.status !== NODE.LOADING) return false;
    try { this._ac?.abort(); } catch { /* noop */ }
    const cycleToken = this.state.cycleToken;
    // Invalidate the in-flight cycle so any late resolution/rejection is stale.
    this.state.generation += 1;
    this.state.status = NODE.CANCELED;
    this.state.phase = null;
    this.state.error = null;
    this.state.circuitOpen = false;
    this.state.circuitNote = '';
    this.state.cancelInfo = { at: this.timers.now(), reason, cycleToken };
    this.#patch({});
    this.trace(`[${this.moduleId}] ${reason}，停在明确节点`, 'cancel');
    this.emit('cancel', this.snapshot());
    return true;
  }

  // Manual rebuild of THIS module only. Uses the last scenario but a brand new
  // cycle token and generation; sibling controllers are untouched.
  retry(options = {}) {
    return this.load({ scenario: options.scenario || this.state.scenario || 'normal', manual: true });
  }

  // Re-check a version guard without continuing to use old code: re-runs the
  // plan; a still-mismatched server keeps the explicit version node.
  recheckVersion() {
    return this.load({ scenario: 'version', manual: true });
  }

  // Feed ledger records (from polling /api/ledger) to reconcile the server's
  // real outcome with the displayed module node. The module status itself is
  // never rewritten here: canceled stays canceled, ready stays ready.
  applyLedgerRecords(records) {
    const correlation = {
      cycleToken: this.state.cancelInfo?.cycleToken || this.state.cycleToken,
      requestId: this.state.requestId,
      module: this.moduleId,
    };
    const record = findRealOutcome(records, correlation);
    if (!record) {
      if (this.state.status === NODE.CANCELED) {
        this.state.reconcile = { statusText: '等待服务器真实结果…', token: '', canceled: false, tone: 'pending' };
        this.emit('reconcile', this.snapshot());
      }
      return null;
    }
    this.state.reconcile = reconcileView(record);
    this.state.reconcile.match = { cycleToken: correlation.cycleToken, requestId: record.requestId };
    this.emit('reconcile', this.snapshot());
    this.trace(`[${this.moduleId}] 账本核对：${this.state.reconcile.statusText}`, record.clientCanceled ? 'warn' : 'ok');
    return record;
  }

  async refreshLedgerOnce() {
    if (!this.ledger) return null;
    const payload = await this.ledger.ledger({ module: this.moduleId });
    return this.applyLedgerRecords(payload.records);
  }
}
