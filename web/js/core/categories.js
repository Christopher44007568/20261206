// Error categories and classification for the request-retry console.
// Three buckets: retryable failures, user-action-required errors, and
// non-retryable errors.

export const CATEGORY = Object.freeze({
  RETRYABLE: 'retryable',
  NEEDS_USER: 'needs_user',
  NON_RETRYABLE: 'non_retryable',
  SUCCESS: 'success',
});

export const CATEGORY_META = Object.freeze({
  [CATEGORY.RETRYABLE]: {
    key: CATEGORY.RETRYABLE,
    label: '可重试失败',
    tone: 'amber',
    description: '网络抖动、超时、5xx、限流等瞬时故障，按策略自动重试。',
  },
  [CATEGORY.NEEDS_USER]: {
    key: CATEGORY.NEEDS_USER,
    label: '需要用户处理',
    tone: 'blue',
    description: '认证、支付、权限、冲突等问题，必须由用户完成处理入口。',
  },
  [CATEGORY.NON_RETRYABLE]: {
    key: CATEGORY.NON_RETRYABLE,
    label: '非重试错误',
    tone: 'rose',
    description: '参数或资源类错误，原样重试不会成功，需修正请求。',
  },
  [CATEGORY.SUCCESS]: {
    key: CATEGORY.SUCCESS,
    label: '成功',
    tone: 'green',
    description: '请求已成功返回。',
  },
});

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const NEEDS_USER_STATUS = new Set([401, 402, 403, 409]);
const NON_RETRYABLE_STATUS = new Set([400, 404, 422]);

const RETRYABLE_CODES = new Set([
  'UPSTREAM_TIMEOUT', 'NETWORK_TIMEOUT', 'NETWORK_ERROR', 'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE', 'INTERNAL_ERROR', 'RATE_LIMITED', 'GATEWAY_TIMEOUT',
]);
const NEEDS_USER_CODES = new Set([
  'AUTH_TOKEN_EXPIRED', 'PAYMENT_REQUIRED', 'FORBIDDEN', 'VERSION_CONFLICT',
]);
const NON_RETRYABLE_CODES = new Set(['VALIDATION_ERROR', 'NOT_FOUND', 'BAD_REQUEST']);

/**
 * Classify a settled attempt result.
 * @param {{httpStatus?:number, code?:string, category?:string, transport?:string, aborted?:boolean}} result
 * @returns {string} one of CATEGORY.*
 */
export function classifyResult(result = {}) {
  if (result.aborted) return 'aborted';
  // The simulator already supplies a canonical category; trust it but fall
  // back to status/code rules for real network responses.
  if (result.category && CATEGORY_META[result.category]) return result.category;
  const status = Number(result.httpStatus || 0);
  const code = String(result.code || '');
  if (result.transport === 'network' || result.transport === 'timeout') {
    return CATEGORY.RETRYABLE;
  }
  if (RETRYABLE_CODES.has(code) || RETRYABLE_STATUS.has(status)) return CATEGORY.RETRYABLE;
  if (NEEDS_USER_CODES.has(code) || NEEDS_USER_STATUS.has(status)) return CATEGORY.NEEDS_USER;
  if (NON_RETRYABLE_CODES.has(code) || NON_RETRYABLE_STATUS.has(status)) return CATEGORY.NON_RETRYABLE;
  if (status >= 500) return CATEGORY.RETRYABLE;
  if (status >= 400) return CATEGORY.NON_RETRYABLE;
  if (status > 0 && status < 400) return CATEGORY.SUCCESS;
  return CATEGORY.RETRYABLE; // unknown failure defaults to retryable
}

export function categoryLabel(category) {
  if (category === 'aborted') return '已取消';
  return CATEGORY_META[category]?.label ?? category;
}

export function categoryTone(category) {
  if (category === 'aborted') return 'gray';
  return CATEGORY_META[category]?.tone ?? 'gray';
}
