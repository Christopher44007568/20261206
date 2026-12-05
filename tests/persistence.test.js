import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionPersistence, STORAGE_VERSION } from '../web/js/persistence.js';

class MemoryStorage {
  constructor() {
    this._map = new Map();
  }
  getItem(key) {
    return this._map.has(key) ? this._map.get(key) : null;
  }
  setItem(key, value) {
    this._map.set(key, String(value));
  }
  removeItem(key) {
    this._map.delete(key);
  }
}

test('关闭后重新进入可以恢复上次快照', () => {
  const storage = new MemoryStorage();
  const first = new SessionPersistence(storage);
  first.save({ page: 3, filter: 'abc' });

  // 模拟模块卸载后重新创建实例（同一持久化存储）。
  const reentered = new SessionPersistence(storage);
  const result = reentered.restore();
  assert.equal(result.restored, true);
  assert.deepEqual(result.snapshot, { page: 3, filter: 'abc' });
});

test('恢复动作不会吞掉恢复之后的修改', () => {
  const storage = new MemoryStorage();
  const first = new SessionPersistence(storage);
  first.save({ counter: 1 });

  const reentered = new SessionPersistence(storage);
  assert.equal(reentered.restore().restored, true);

  // 恢复后用户继续操作并保存了新修改。
  const revisionAfterEdit = reentered.save({ counter: 2 });

  // 某个延迟的旧恢复逻辑再次执行（例如重复挂载），不得回滚新修改。
  const stale = reentered.restore();
  assert.equal(stale.restored, false);
  assert.equal(stale.reason, 'stale');

  // 再次重进，应拿到最新快照而不是旧快照。
  const another = new SessionPersistence(storage);
  const result = another.restore();
  assert.equal(result.restored, true);
  assert.equal(result.revision, revisionAfterEdit);
  assert.deepEqual(result.snapshot, { counter: 2 });
});

test('重复恢复同一份快照是幂等的', () => {
  const storage = new MemoryStorage();
  new SessionPersistence(storage).save({ page: 1 });
  const session = new SessionPersistence(storage);
  assert.equal(session.restore().restored, true);
  const again = session.restore();
  assert.equal(again.restored, false);
  assert.equal(again.reason, 'stale');
});

test('存储版本不兼容或数据损坏时拒绝恢复', () => {
  const storage = new MemoryStorage();
  storage.setItem('browser-stage:session', JSON.stringify({
    storageVersion: STORAGE_VERSION + 99,
    revision: 1,
    snapshot: {}
  }));
  const mismatch = new SessionPersistence(storage).restore();
  assert.equal(mismatch.restored, false);
  assert.equal(mismatch.reason, 'version-mismatch');

  storage.setItem('browser-stage:session', '{not-json');
  const corrupt = new SessionPersistence(storage).restore();
  assert.equal(corrupt.restored, false);
  assert.equal(corrupt.reason, 'corrupt');

  assert.equal(new SessionPersistence(storage).restore().reason === 'empty', false);
});

test('空存储返回 empty，clear 后重新开始', () => {
  const storage = new MemoryStorage();
  const session = new SessionPersistence(storage);
  assert.deepEqual(session.restore(), { restored: false, reason: 'empty' });
  session.save({ a: 1 });
  session.clear();
  assert.equal(session.restore().reason, 'empty');
  assert.equal(session.baseRevision, 0);
});
