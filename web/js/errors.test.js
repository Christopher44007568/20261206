import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModuleLoadError, classifyError, httpErrorToModuleError, isAbortError } from './errors.js';
import { KIND } from './config.js';

test('409 MODULE_VERSION_MISMATCH classifies as version with both versions', () => {
  const err = httpErrorToModuleError(409, {
    error: {
      code: 'MODULE_VERSION_MISMATCH', message: '版本不匹配', httpStatus: 409, phase: 'plan',
      requestId: 'req-064ecb8a', pageVersion: 'v3', serverVersion: 'v9',
    },
  }, 'plan');
  assert.equal(err.kind, KIND.VERSION);
  assert.equal(err.httpStatus, 409);
  assert.equal(err.pageVersion, 'v3');
  assert.equal(err.serverVersion, 'v9');
  assert.equal(err.requestId, 'req-064ecb8a');
});

test('502/503 and 404 envelopes classify as resource', () => {
  const badGateway = httpErrorToModuleError(502, { error: { code: 'RESOURCE_BAD_GATEWAY' } });
  assert.equal(badGateway.kind, KIND.RESOURCE);
  assert.equal(badGateway.httpStatus, 502);
  const unavailable = httpErrorToModuleError(503, { error: { code: 'RESOURCE_UNAVAILABLE' } });
  assert.equal(unavailable.kind, KIND.RESOURCE);
  const missing = httpErrorToModuleError(404, { error: { code: 'CHUNK_NOT_FOUND' } });
  assert.equal(missing.kind, KIND.RESOURCE);
  assert.equal(missing.httpStatus, 404);
});

test('tagged module evaluation throw classifies as code', () => {
  const fault = new Error('CODE_FAULT: broken');
  fault.code = 'CODE_MODULE_EVAL_THREW';
  fault.moduleEval = true;
  const classified = classifyError(fault, { phase: 'entry' });
  assert.equal(classified.kind, KIND.CODE);
  assert.equal(classified.code, 'CODE_MODULE_EVAL_THREW');
});

test('dynamic import chunk failure classifies as resource', () => {
  const err = new Error('Failed to fetch dynamically imported module: http://x/js/modules/missing-chunk.js');
  const classified = classifyError(err, { phase: 'entry' });
  assert.equal(classified.kind, KIND.RESOURCE);
  assert.equal(classified.code, 'CHUNK_LOAD_FAILED');
});

test('abort errors classify as canceled', () => {
  const abort = new DOMException('The operation was aborted', 'AbortError');
  assert.equal(isAbortError(abort), true);
  const classified = classifyError(abort);
  assert.equal(classified.kind, KIND.CANCELED);
});

test('unexpected runtime exceptions classify as code, typed errors pass through', () => {
  const weird = new TypeError('Cannot read properties of undefined (reading "x")');
  assert.equal(classifyError(weird).kind, KIND.CODE);
  const typed = new ModuleLoadError(KIND.VERSION, 'x', { code: 'MODULE_VERSION_MISMATCH' });
  assert.equal(classifyError(typed), typed);
});
