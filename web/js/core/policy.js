// Configurable retry strategy: decisions and delays are selected by error
// category AND the number of attempts already consumed.

import { CATEGORY } from './categories.js';

export const BACKOFF = Object.freeze({
  FIXED: 'fixed',
  LINEAR: 'linear',
  EXPONENTIAL: 'exponential',
  STEPS: 'steps',
});

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  timingScale: 1, // multiplied into every delay (use small values for local tests)
  respectRetryAfter: true,
  categories: {
    [CATEGORY.RETRYABLE]: {
      enabled: true,
      maxAttempts: 5, // total attempts for one generation (first + retries)
      backoff: BACKOFF.EXPONENTIAL,
      baseDelayMs: 400,
      multiplier: 2,
      maxDelayMs: 8000,
      jitterRatio: 0.25,
      // Explicit per-attempt-count tiers; keyed by the number of failed
      // attempts already recorded (1 = after the first failure).
      steps: [
        { afterFailures: 1, delayMs: 500 },
        { afterFailures: 2, delayMs: 1200 },
        { afterFailures: 3, delayMs: 2600 },
      ],
    },
    [CATEGORY.NEEDS_USER]: {
      enabled: false, // never auto-retry; the handling entry is required
      maxAttempts: 1,
      backoff: BACKOFF.FIXED,
      baseDelayMs: 0,
      multiplier: 1,
      maxDelayMs: 0,
      jitterRatio: 0,
      steps: [],
    },
    [CATEGORY.NON_RETRYABLE]: {
      enabled: false,
      maxAttempts: 1,
      backoff: BACKOFF.FIXED,
      baseDelayMs: 0,
      multiplier: 1,
      maxDelayMs: 0,
      jitterRatio: 0,
      steps: [],
    },
  },
});

export function clonePolicy(policy = DEFAULT_POLICY) {
  return structuredCloneSafe(policy);
}

function structuredCloneSafe(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

/**
 * Merge a partial user configuration over the defaults, clamping values.
 * Unknown keys are ignored; missing category config falls back to defaults.
 */
export function mergePolicy(partial = {}) {
  const base = clonePolicy(DEFAULT_POLICY);
  if (typeof partial.timingScale === 'number' && Number.isFinite(partial.timingScale)) {
    base.timingScale = clamp(partial.timingScale, 0, 10);
  }
  if (typeof partial.respectRetryAfter === 'boolean') {
    base.respectRetryAfter = partial.respectRetryAfter;
  }
  for (const category of Object.keys(base.categories)) {
    const incoming = partial.categories?.[category];
    if (!incoming || typeof incoming !== 'object') continue;
    const target = base.categories[category];
    if (typeof incoming.enabled === 'boolean') target.enabled = incoming.enabled;
    if (isPositiveInt(incoming.maxAttempts)) target.maxAttempts = clamp(incoming.maxAttempts, 1, 20);
    if (Object.values(BACKOFF).includes(incoming.backoff)) target.backoff = incoming.backoff;
    for (const key of ['baseDelayMs', 'maxDelayMs']) {
      if (typeof incoming[key] === 'number' && Number.isFinite(incoming[key]) && incoming[key] >= 0) {
        target[key] = Math.round(incoming[key]);
      }
    }
    if (typeof incoming.multiplier === 'number' && incoming.multiplier >= 1) {
      target.multiplier = clamp(incoming.multiplier, 1, 8);
    }
    if (typeof incoming.jitterRatio === 'number') {
      target.jitterRatio = clamp(incoming.jitterRatio, 0, 1);
    }
    if (Array.isArray(incoming.steps)) {
      target.steps = incoming.steps
        .filter((s) => s && isPositiveInt(s.afterFailures) && typeof s.delayMs === 'number' && s.delayMs >= 0)
        .map((s) => ({ afterFailures: s.afterFailures, delayMs: Math.round(s.delayMs) }))
        .sort((a, b) => a.afterFailures - b.afterFailures);
    }
  }
  return base;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v >= 1;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/** Deterministic-ish RNG factory (mulberry32) so tests can seed jitter. */
export function createRng(seed = Date.now() >>> 0) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Decide whether an automatic retry may be scheduled after a failed attempt.
 * @param {object} args
 * @param {string} args.category classified category of the latest failure
 * @param {number} args.totalAttempts attempts already recorded for generation
 * @param {boolean} args.globalPaused user paused automatic retries globally
 * @param {boolean} args.taskPaused user paused this task
 * @param {object} args.policy resolved policy
 * @returns {{retry:boolean, reason:string, categoryConfig:object}}
 */
export function decideAutoRetry({ category, totalAttempts, globalPaused, taskPaused, policy }) {
  const cfg = policy.categories[category];
  if (!cfg) {
    return { retry: false, reason: `未知类别 ${category}，按非重试处理`, categoryConfig: null };
  }
  if (globalPaused) return { retry: false, reason: '全局自动重试已暂停', categoryConfig: cfg };
  if (taskPaused) return { retry: false, reason: '该任务已被用户暂停', categoryConfig: cfg };
  if (!cfg.enabled) {
    const reason = category === CATEGORY.NEEDS_USER
      ? '错误属于“需要用户处理”，不自动重试'
      : '错误属于“非重试错误”，不自动重试';
    return { retry: false, reason, categoryConfig: cfg };
  }
  if (totalAttempts >= cfg.maxAttempts) {
    return { retry: false, reason: `已达到 ${category} 类别上限 ${cfg.maxAttempts} 次`, categoryConfig: cfg };
  }
  return { retry: true, reason: '按策略调度下一次自动尝试', categoryConfig: cfg };
}

/**
 * Resolve the delay before the next attempt from category + failure count.
 * @param {object} args
 * @param {string} args.category
 * @param {number} args.failedAttempts number of failed attempts so far
 * @param {object} args.policy
 * @param {{retryAfterMs?:number}} [args.error] latest error metadata
 * @param {() => number} [args.rng]
 * @returns {{delayMs:number, basis:string, tier?:object}}
 */
export function resolveDelay({ category, failedAttempts, policy, error = {}, rng = Math.random }) {
  const cfg = policy.categories[category] || policy.categories[CATEGORY.RETRYABLE];
  const scale = Number.isFinite(policy.timingScale) ? policy.timingScale : 1;
  let raw = 0;
  let basis = '';
  let tier = null;

  if (cfg.backoff === BACKOFF.STEPS || cfg.steps.length > 0) {
    const matches = cfg.steps.filter((s) => s.afterFailures <= failedAttempts);
    if (matches.length > 0) {
      tier = matches[matches.length - 1];
      raw = tier.delayMs;
      basis = `按尝试次数档位：第 ${failedAttempts} 次失败 → afterFailures=${tier.afterFailures}，基础 ${tier.delayMs}ms`;
    }
  }
  if (!tier) {
    if (cfg.backoff === BACKOFF.FIXED) {
      raw = cfg.baseDelayMs;
      basis = `固定退避 ${cfg.baseDelayMs}ms`;
    } else if (cfg.backoff === BACKOFF.LINEAR) {
      raw = cfg.baseDelayMs * failedAttempts;
      basis = `线性退避：${cfg.baseDelayMs}ms × ${failedAttempts}`;
    } else {
      raw = cfg.baseDelayMs * Math.pow(cfg.multiplier, Math.max(0, failedAttempts - 1));
      basis = `指数退避：${cfg.baseDelayMs}ms × ${cfg.multiplier}^${Math.max(0, failedAttempts - 1)}`;
    }
    raw = Math.min(raw, cfg.maxDelayMs || raw);
  }

  // Server-provided Retry-After is authoritative when enabled and present.
  if (policy.respectRetryAfter && Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0) {
    const ra = error.retryAfterMs;
    if (ra > raw) {
      basis += `；采用服务端 Retry-After=${ra}ms（大于计算值 ${Math.round(raw)}ms）`;
      raw = ra;
    } else {
      basis += `；服务端 Retry-After=${ra}ms 不大于计算值，保留策略值`;
    }
  }

  if (cfg.jitterRatio > 0 && raw > 0) {
    const jitter = (rng() * 2 - 1) * cfg.jitterRatio; // ±ratio
    raw = raw * (1 + jitter);
    basis += `；抖动 ±${Math.round(cfg.jitterRatio * 100)}%`;
  }

  const delayMs = Math.max(0, Math.round(raw * scale));
  return { delayMs, basis, tier };
}

/** Human-readable policy summary used by the UI. */
export function describePolicy(policy) {
  return Object.entries(policy.categories).map(([category, cfg]) => ({
    category,
    enabled: cfg.enabled,
    maxAttempts: cfg.maxAttempts,
    backoff: cfg.backoff,
    delayPreview: resolveDelay({
      category, failedAttempts: 2, policy, rng: () => 0.5,
    }).delayMs,
  }));
}
