import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LazyRouteController, NODE } from './controller.js';
import { ModuleLoadError } from './errors.js';
import { KIND } from './config.js';

class FakeLoader {
  constructor(handler) {
    this.handler = handler;
    this.calls = [];
  }
  async run(options) {
    this.calls.push(options);
    return this.handler(options, this);
  }
}

const resourceFailure = () => new ModuleLoadError(KIND.RESOURCE, '网络型资源失败（HTTP 502）', {
  code: 'RESOURCE_BAD_GATEWAY', httpStatus: 502, phase: 'plan', requestId: 'req-x',
});
const versionFailure = () => new ModuleLoadError(KIND.VERSION, '版本不匹配 v9 vs v3', {
  code: 'MODULE_VERSION_MISMATCH', httpStatus: 409, phase: 'plan', pageVersion: 'v3', serverVersion: 'v9',
});
const codeFailure = () => new ModuleLoadError(KIND.CODE, '模块代码求值抛错', {
  code: 'CODE_MODULE_EVAL_THREW', phase: 'entry',
});
const okResult = (token = 'REAL-drill-a-0001') => ({
  resultToken: token, title: '演练正文', codeVersion: 'v3', requestId: 'req-ok',
  paragraphs: ['第一段', '第二段', '第三段'],
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitFor(predicate, timeout = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

function makeController(loader, options = {}) {
  return new LazyRouteController({
    moduleId: 'drill-a', route: 'drill-a', loader,
    retryDelays: options.retryDelays || [0, 0],
    autoRetry: options.autoRetry ?? true,
  });
}

test('successful cycle reaches ready and exposes the real token', async () => {
  const controller = makeController(new FakeLoader(() => okResult()));
  await controller.load({ scenario: 'normal' });
  assert.equal(controller.state.status, NODE.READY);
  assert.equal(controller.state.resultToken, 'REAL-drill-a-0001');
  assert.equal(controller.state.content.paragraphs.length, 3);
  assert.equal(controller.state.consecutiveFailures, 0);
});

test('resource failures auto-retry the module cycle and recover', async () => {
  const loader = new FakeLoader((() => {
    let calls = 0;
    return () => {
      calls += 1;
      if (calls < 3) throw resourceFailure();
      return okResult('REAL-drill-a-0007');
    };
  })());
  const controller = makeController(loader);
  await controller.load({ scenario: 'resource-502' });
  assert.equal(loader.calls.length, 3);
  assert.equal(controller.state.status, NODE.READY);
  assert.equal(controller.state.resultToken, 'REAL-drill-a-0007');
});

test('three consecutive resource failures stop auto retry; manual retry rebuilds once', async () => {
  const loader = new FakeLoader(() => { throw resourceFailure(); });
  const controller = makeController(loader);
  await controller.load({ scenario: 'auto-fail' });
  assert.equal(loader.calls.length, 3, 'initial + two automatic retries');
  assert.equal(controller.state.status, NODE.ERROR);
  assert.equal(controller.state.error.kind, KIND.RESOURCE);
  assert.equal(controller.state.consecutiveFailures, 3);
  assert.equal(controller.state.circuitOpen, true);
  assert.match(controller.state.circuitNote, /已连续失败 3 次/);

  controller.loader = new FakeLoader(() => okResult('REAL-drill-a-0008'));
  await controller.retry();
  assert.equal(controller.state.status, NODE.READY);
  assert.equal(controller.state.resultToken, 'REAL-drill-a-0008');
  assert.equal(controller.state.consecutiveFailures, 0);
});

test('version mismatch is terminal without automatic retries', async () => {
  const loader = new FakeLoader(() => { throw versionFailure(); });
  const controller = makeController(loader);
  await controller.load({ scenario: 'version' });
  assert.equal(loader.calls.length, 1);
  assert.equal(controller.state.status, NODE.ERROR);
  assert.equal(controller.state.error.kind, KIND.VERSION);
  assert.match(controller.state.circuitNote, /刷新页面/);
});

test('code exception is terminal without automatic retries', async () => {
  const loader = new FakeLoader(() => { throw codeFailure(); });
  const controller = makeController(loader);
  await controller.load({ scenario: 'code-fault' });
  assert.equal(loader.calls.length, 1);
  assert.equal(controller.state.status, NODE.ERROR);
  assert.equal(controller.state.error.kind, KIND.CODE);
});

test('cancel commits the explicit node and a later success cannot drift it', async () => {
  const gate = deferred();
  const controller = makeController(new FakeLoader(() => gate.promise));
  const loadPromise = controller.load({ scenario: 'cancel-race' });
  await waitFor(() => controller.state.status === NODE.LOADING);
  assert.equal(controller.cancel('用户取消'), true);
  assert.equal(controller.state.status, NODE.CANCELED);
  assert.ok(controller.state.cancelInfo.cycleToken);
  gate.resolve(okResult('REAL-OK-late'));
  await loadPromise;
  assert.equal(controller.state.status, NODE.CANCELED);
  assert.equal(controller.state.resultToken, null);
});

test('cancel stays terminal when a late resource branch rejects', async () => {
  const gate = deferred();
  const controller = makeController(new FakeLoader(() => gate.promise));
  const loadPromise = controller.load({ scenario: 'cancel-race' });
  await waitFor(() => controller.state.status === NODE.LOADING);
  controller.cancel();
  gate.reject(resourceFailure());
  await loadPromise;
  assert.equal(controller.state.status, NODE.CANCELED);
  assert.equal(controller.state.error, null);
});

test('cancel stays terminal when a late code branch rejects', async () => {
  const gate = deferred();
  const controller = makeController(new FakeLoader(() => gate.promise));
  const loadPromise = controller.load({ scenario: 'cancel-race' });
  await waitFor(() => controller.state.status === NODE.LOADING);
  controller.cancel();
  gate.reject(codeFailure());
  await loadPromise;
  assert.equal(controller.state.status, NODE.CANCELED);
});

test('cancel stays terminal when a late version branch rejects', async () => {
  const gate = deferred();
  const controller = makeController(new FakeLoader(() => gate.promise));
  const loadPromise = controller.load({ scenario: 'cancel-race' });
  await waitFor(() => controller.state.status === NODE.LOADING);
  controller.cancel();
  gate.reject(versionFailure());
  await loadPromise;
  assert.equal(controller.state.status, NODE.CANCELED);
});

test('cancel clears a pending automatic retry and stops further attempts', async () => {
  const loader = new FakeLoader((() => {
    let calls = 0;
    return () => {
      calls += 1;
      if (calls === 1) throw resourceFailure();
      return okResult('REAL-should-not-happen');
    };
  })());
  const controller = makeController(loader, { retryDelays: [80] });
  const loadPromise = controller.load({ scenario: 'auto-fail' });
  await waitFor(() => controller.state.phase === 'retry-wait');
  assert.equal(loader.calls.length, 1);
  controller.cancel();
  assert.equal(controller.state.status, NODE.CANCELED);
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(loader.calls.length, 1, 'no retry attempt after cancel');
  await loadPromise;
  assert.equal(controller.state.status, NODE.CANCELED);
});

test('a stale late result cannot overwrite the current retry result', async () => {
  const gate1 = deferred();
  const loader = new FakeLoader((opts) => (opts.cycleToken.endsWith('1') ? gate1.promise : okResult('REAL-drill-a-0009')));
  const controller = makeController(loader);
  const first = controller.load({ cycleToken: 'cycle-drill-a-1' });
  await waitFor(() => loader.calls.length === 1);
  const second = controller.load({ cycleToken: 'cycle-drill-a-2' });
  await second;
  assert.equal(controller.state.status, NODE.READY);
  assert.equal(controller.state.resultToken, 'REAL-drill-a-0009');
  gate1.resolve(okResult('REAL-stale-old'));
  await first;
  assert.equal(controller.state.resultToken, 'REAL-drill-a-0009');
  assert.equal(controller.state.cycleToken, 'cycle-drill-a-2');
});

test('ledger reconciliation reports the real token while the node stays canceled', async () => {
  const gate = deferred();
  const controller = makeController(new FakeLoader(() => gate.promise));
  const loadPromise = controller.load({ scenario: 'cancel-race' });
  await waitFor(() => controller.state.status === NODE.LOADING);
  controller.cancel();
  const cycleToken = controller.state.cancelInfo.cycleToken;
  controller.ledger = {
    ledger: async () => ({ records: [{
      seq: 9, module: 'drill-a', phase: 'content', state: 'done',
      cycleToken, requestId: 'req-cancel', status: 200, kind: 'ok',
      resultToken: 'REAL-OK-3f2e9995', clientCanceled: true,
    }] }),
  };
  const record = await controller.refreshLedgerOnce();
  assert.equal(record.resultToken, 'REAL-OK-3f2e9995');
  assert.equal(controller.state.status, NODE.CANCELED);
  assert.match(controller.state.reconcile.statusText, /REAL-OK-3f2e9995（请求被取消）/);
  gate.resolve(okResult());
  await loadPromise;
});

test('retrying module A never rebuilds module B or changes its token', async () => {
  const loaderA = new FakeLoader(() => { throw resourceFailure(); });
  const controllerA = makeController(loaderA, { retryDelays: [0] });
  await controllerA.load({ scenario: 'auto-fail' });

  const loaderB = new FakeLoader(() => okResult('REAL-drill-b-0004'));
  const controllerB = makeController(loaderB);
  await controllerB.load({ scenario: 'normal' });
  const bCycle = controllerB.state.cycleToken;

  controllerA.loader = new FakeLoader(() => okResult('REAL-drill-a-0008'));
  await controllerA.retry();

  assert.equal(controllerA.state.status, NODE.READY);
  assert.equal(controllerA.state.resultToken, 'REAL-drill-a-0008');
  assert.equal(controllerB.state.status, NODE.READY);
  assert.equal(controllerB.state.resultToken, 'REAL-drill-b-0004');
  assert.equal(controllerB.state.cycleToken, bCycle);
  assert.equal(loaderB.calls.length, 1);
});
