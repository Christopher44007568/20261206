import test from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../web/js/event-bus.js';
import { OptimisticStore } from '../web/js/store.js';
import { State } from '../web/js/state-machine.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function fakeApi(behavior = {}) {
  let seq = 0;
  const known = new Map();
  return {
    known,
    newRequestId: () => `req-${++seq}`,
    applyChange: async ({ requestId, delta }) => {
      const mode = behavior[requestId] || behavior.default || 'ok';
      if (mode === 'fail') {
        const err = new Error('boom');
        err.status = 500;
        throw err;
      }
      if (mode === 'conflict') {
        known.set(requestId, { requestId, applied: false });
        const err = new Error('conflict');
        err.status = 409;
        throw err;
      }
      const record = { requestId, applied: true, value: 100 + seq, itemVersion: seq, delta };
      known.set(requestId, record);
      return record;
    },
    reconcile: async (requestId) => {
      const record = known.get(requestId);
      return record ? { known: true, record } : { known: false, requestId };
    },
    resolveConflict: async ({ requestId }) => {
      const record = { requestId, applied: true, value: 200, itemVersion: 9 };
      known.set(requestId, record);
      return record;
    },
  };
}

function makeStore(behavior) {
  globalThis.localStorage = memoryStorage();
  const bus = new EventBus();
  const api = fakeApi(behavior);
  const store = new OptimisticStore(bus, api);
  store.setServerItems([{ id: 'a', name: 'A', value: 10, version: 1 }]);
  store.onChange = () => {};
  return { bus, api, store };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('快速叠加的操作中单个失败只撤回自身，成功操作保留', async () => {
  const { bus, store } = makeStore({ 'req-2': 'fail' });
  const op1 = store.start('a', 1);
  const op2 = store.start('a', 2);
  const op3 = store.start('a', 3);

  // 待确认期间三个增量都叠加在展示值上。
  assert.equal(store.displayItem('a').displayValue, 16);
  await flush();

  assert.equal(op1.state, State.CONFIRMED);
  assert.equal(op2.state, State.ROLLED_BACK);
  assert.equal(op3.state, State.CONFIRMED);

  // 服务器确认后本地缓存被权威值替换；失败操作的增量已撤回。
  assert.notEqual(store.displayItem('a').displayValue, 16);
  assert.equal(bus.activeListenerCount(), 0, '终态事务监听器全部回收');
});

test('冲突操作进入冲突态，人工选择后才恢复', async () => {
  const { store } = makeStore({ default: 'conflict' });
  const op = store.start('a', 5);
  await flush();
  assert.equal(op.state, State.CONFLICT);
  assert.equal(store.displayItem('a').displayValue, 10, '冲突不叠加本地增量');

  await store.resolve(op.requestId, 'retry');
  await flush();
  assert.equal(op.state, State.CONFIRMED);

  const other = store.start('a', 7);
  await flush();
  await store.resolve(other.requestId, 'discard');
  assert.equal(other.state, State.ROLLED_BACK);
});

test('待确认操作可由用户撤销并回滚', async () => {
  const { store, api } = makeStore({ default: 'ok' });
  // 模拟真实网络延迟，保证撤销发生在服务器确认之前。
  const slowApply = api.applyChange.bind(api);
  api.applyChange = (req) => new Promise((resolve, reject) =>
    setTimeout(() => slowApply(req).then(resolve, reject), 20));
  const op = store.start('a', 4);
  assert.equal(op.state, State.PENDING);
  store.undo(op.requestId);
  assert.equal(op.state, State.ROLLING_BACK);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(op.state, State.ROLLED_BACK);
  assert.equal(store.displayItem('a').displayValue, 10);
});

test('刷新后回滚中操作重新核对，不直接显示成功', async () => {
  globalThis.localStorage = memoryStorage();
  const bus = new EventBus();
  const api = fakeApi();
  // 让核对接口延迟，验证刷新后先保持“重新核对中”而非直接成功。
  const slowReconcile = api.reconcile.bind(api);
  api.reconcile = (id) => new Promise((resolve) => setTimeout(() => resolve(slowReconcile(id)), 20));
  // 预置持久化数据：一条回滚中事务，且服务器实际已落库。
  globalThis.localStorage.setItem(
    'optimistic-demo-v1',
    JSON.stringify({
      items: [{ id: 'a', name: 'A', value: 10, version: 1 }],
      operations: [
        { requestId: 'req-x', itemId: 'a', delta: 8, baseVersion: 1, state: State.ROLLING_BACK, createdAt: 1 },
      ],
    }),
  );
  api.known.set('req-x', { requestId: 'req-x', applied: true, value: 18, itemVersion: 2 });

  const fresh = new OptimisticStore(bus, api);
  fresh.rehydrate([{ id: 'a', name: 'A', value: 10, version: 1 }]);
  const op = fresh.operations.get('req-x');
  assert.equal(op.fsm.reconciling, true, '刷新后首先进入重新核对');
  assert.equal(op.state, State.ROLLING_BACK, '核对完成前不能直接显示成功');
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(op.state, State.CONFIRMED, '核对确认已落库才转为成功');
  assert.equal(fresh.displayItem('a').value, 18);
  assert.equal(bus.activeListenerCount(), 0);
});

test('刷新后待确认操作保持可撤销', async () => {
  globalThis.localStorage = memoryStorage();
  const bus = new EventBus();
  const api = fakeApi();
  globalThis.localStorage.setItem(
    'optimistic-demo-v1',
    JSON.stringify({
      items: [{ id: 'a', name: 'A', value: 10, version: 1 }],
      operations: [
        { requestId: 'req-pending', itemId: 'a', delta: 2, baseVersion: 1, state: State.PENDING, createdAt: 1 },
      ],
    }),
  );
  const fresh = new OptimisticStore(bus, api);
  await fresh.rehydrate([{ id: 'a', name: 'A', value: 10, version: 1 }]);
  const op = fresh.operations.get('req-pending');
  assert.equal(op.state, State.PENDING);
  assert.equal(op.fsm.undoable, true);
  fresh.undo(op.requestId);
  await flush();
  assert.equal(op.state, State.ROLLED_BACK);
});
