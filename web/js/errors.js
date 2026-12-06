import { KIND } from './config.js';

// Typed failure carried through the loader pipeline and the controller state
// machine. `kind` is one of resource | code | version | canceled.
export class ModuleLoadError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'ModuleLoadError';
    this.kind = kind;
    this.code = details.code || '';
    this.httpStatus = details.httpStatus || 0;
    this.phase = details.phase || '';
    this.requestId = details.requestId || '';
    this.pageVersion = details.pageVersion || '';
    this.serverVersion = details.serverVersion || '';
    this.moduleId = details.moduleId || '';
    if (details.cause) this.cause = details.cause;
  }
  toJSON() {
    return {
      kind: this.kind, message: this.message, code: this.code,
      httpStatus: this.httpStatus, phase: this.phase, requestId: this.requestId,
      pageVersion: this.pageVersion, serverVersion: this.serverVersion,
    };
  }
}

const CHUNK_IMPORT_RE = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|dynamically imported module|Loading chunk|ChunkLoadError/i;
const NETWORK_FETCH_RE = /Failed to fetch|NetworkError|network request failed|load failed|ERR_NETWORK|ECONNREFUSED|fetch failed/i;

export function isAbortError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.code === 20) return true;
  return /aborted|The operation was aborted|signal is aborted/i.test(String(err.message || ''));
}

// Convert an HTTP error response (the Go mock's JSON error envelope) into a
// typed ModuleLoadError.
export function httpErrorToModuleError(status, body, phase = 'plan') {
  const e = body && body.error ? body.error : body || {};
  const code = String(e.code || '');
  const message = String(e.message || `模块加载失败（HTTP ${status}）`);
  const requestId = String(e.requestId || '');
  if (status === 409 || code === 'MODULE_VERSION_MISMATCH') {
    return new ModuleLoadError(KIND.VERSION, message, {
      code: code || 'MODULE_VERSION_MISMATCH', httpStatus: 409, phase: e.phase || phase,
      requestId, pageVersion: e.pageVersion || '', serverVersion: e.serverVersion || '',
    });
  }
  if (status === 404 || code === 'ARTICLE_NOT_FOUND' || code === 'CHUNK_NOT_FOUND') {
    return new ModuleLoadError(KIND.RESOURCE, message, {
      code: code || 'RESOURCE_NOT_FOUND', httpStatus: 404, phase: e.phase || phase, requestId,
    });
  }
  if (status >= 500 || code.startsWith('RESOURCE_') || code === 'BAD_GATEWAY') {
    return new ModuleLoadError(KIND.RESOURCE, message, {
      code: code || `HTTP_${status}`, httpStatus: status, phase: e.phase || phase, requestId,
    });
  }
  return new ModuleLoadError(KIND.CODE, message, {
    code: code || `HTTP_${status}`, httpStatus: status, phase: e.phase || phase, requestId,
  });
}

// Classify any rejection from the plan -> entry import -> content -> render
// pipeline into one of the four explicit kinds. Cancel is preserved so the
// controller can keep the explicit canceled node.
export function classifyError(err, context = {}) {
  if (!err) {
    return new ModuleLoadError(KIND.CODE, '未知加载异常', { phase: context.phase });
  }
  if (err instanceof ModuleLoadError) return err;
  if (isAbortError(err)) {
    return new ModuleLoadError(KIND.CANCELED, '加载已被用户取消', {
      code: 'USER_CANCELED', phase: context.phase || err.phase || '', cause: err,
    });
  }
  if (err && err.kind && Object.values(KIND).includes(err.kind)) {
    return new ModuleLoadError(err.kind, err.message || '模块加载失败', {
      code: err.code, httpStatus: err.httpStatus, phase: context.phase || err.phase,
      requestId: err.requestId, pageVersion: err.pageVersion, serverVersion: err.serverVersion,
      cause: err,
    });
  }
  const message = String(err.message || err);
  // A module that explicitly throws a tagged evaluation fault is a code error,
  // even though it surfaces through dynamic import().
  if (err.code === 'CODE_MODULE_EVAL_THREW' || err.moduleEval === true || /CODE_FAULT|代码模块|模块代码求值/.test(message)) {
    return new ModuleLoadError(KIND.CODE, message || '模块代码求值抛出异常', {
      code: 'CODE_MODULE_EVAL_THREW', phase: context.phase || 'entry', cause: err,
    });
  }
  if (CHUNK_IMPORT_RE.test(message) || err.code === 'ChunkLoadError') {
    return new ModuleLoadError(KIND.RESOURCE, `懒加载分块资源无法载入：${message}`, {
      code: 'CHUNK_LOAD_FAILED', httpStatus: err.status || 404, phase: 'entry', cause: err,
    });
  }
  if (NETWORK_FETCH_RE.test(message) || (err instanceof TypeError && /fetch/i.test(message))) {
    return new ModuleLoadError(KIND.RESOURCE, `网络型资源请求失败：${message}`, {
      code: 'NETWORK_FETCH_FAILED', httpStatus: 0, phase: context.phase || 'plan', cause: err,
    });
  }
  if (err instanceof SyntaxError || /SyntaxError|Unexpected token|is not a function|Cannot read propert/.test(message)) {
    return new ModuleLoadError(KIND.CODE, `模块代码异常：${message}`, {
      code: 'MODULE_EVAL_ERROR', phase: context.phase || 'entry', cause: err,
    });
  }
  // Any other exception thrown while evaluating or rendering a module is a
  // code fault rather than a transport/version problem.
  return new ModuleLoadError(KIND.CODE, `代码异常：${message}`, {
    code: 'UNEXPECTED_CODE_ERROR', phase: context.phase || 'pipeline', cause: err,
  });
}

export function kindTone(kind) {
  switch (kind) {
    case KIND.RESOURCE: return 'resource';
    case KIND.CODE: return 'code';
    case KIND.VERSION: return 'version';
    case KIND.CANCELED: return 'canceled';
    default: return 'unknown';
  }
}
