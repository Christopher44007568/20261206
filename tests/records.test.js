import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordStore } from '../web/js/records.js';
import { SelectionModel } from '../web/js/selection.js';

test('跨筛选选择保留稳定记录身份', () => {
  const store = new RecordStore();
  store.applyPage({
    items: [
      { id: 1, name: 'Alpha' },
      { id: 2, name: 'Beta' }
    ]
  });
  const selection = new SelectionModel();
  const alpha = store.list()[0];
  selection.select(alpha.id);

  // 筛选后只剩第二条，但选择集合仍持有第一条的稳定身份。
  store.applyPage({ items: [{ id: 2, name: 'Beta' }] });
  assert.equal(selection.isSelected('1'), true);
  assert.equal(selection.count, 1);

  // 取消筛选后同一条记录回来，仍是选中状态。
  store.applyPage({
    items: [
      { id: 1, name: 'Alpha' },
      { id: 2, name: 'Beta' }
    ]
  });
  const visible = selection.visibleSelection(store.list().map((r) => r.id));
  assert.deepEqual(visible, ['1']);
});

test('相同条件的在途请求复用，期间项目保持不动', async () => {
  const store = new RecordStore();
  store.applyPage({ items: [{ id: 'x', name: 'Old' }] });

  let resolveRequest;
  const inflight = new Promise((resolve) => {
    resolveRequest = resolve;
  });
  const fetcher = () => inflight;

  const p1 = store.fetch('sig-1', fetcher);
  const p2 = store.fetch('sig-1', fetcher);
  assert.equal(p1, p2, '相同签名复用同一个在途请求');
  assert.equal(store.inflightCount, 1);
  assert.deepEqual(store.list().map((r) => r.name), ['Old'], '依赖未就绪时项目保留不动');

  resolveRequest({ items: [{ id: 'y', name: 'New' }] });
  await p1;
  assert.equal(store.inflightCount, 0);
});

test('缺少依据时拒绝写入，不生成假 id/假字段', () => {
  const store = new RecordStore();
  assert.throws(() => store.applyPage({ items: [{ name: 'NoId' }] }), /稳定 id/);
  assert.throws(() => store.applyPage({}), /items/);
  assert.equal(store.size, 0);
});

test('响应缺失字段保持 undefined 而不是填假值', () => {
  const store = new RecordStore();
  store.applyPage({ items: [{ id: 'r1', name: 'Only Name' }] });
  const rec = store.getById('r1');
  assert.equal(rec.name, 'Only Name');
  assert.equal(rec.city, undefined);
  assert.equal(rec.score, undefined);
  assert.ok(!('city' in rec), '未提供的字段不应被造出默认值');
});

test('本地 patch 只改给定字段且身份不变', () => {
  const store = new RecordStore();
  store.applyPage({ items: [{ id: 'r1', name: 'Name', city: 'City' }] });
  const updated = store.patch('r1', { name: 'Renamed' });
  assert.equal(updated.id, 'r1');
  assert.equal(updated.name, 'Renamed');
  assert.equal(updated.city, 'City');
  assert.equal(store.patch('missing', { name: 'x' }), null);
});

test('选择模型支持 toggle 与按可见列表过滤', () => {
  const sel = new SelectionModel();
  assert.equal(sel.toggle('a'), true);
  assert.equal(sel.toggle('a'), false);
  sel.select('b');
  sel.select('c');
  assert.deepEqual(sel.visibleSelection(['c', 'x', 'b']), ['c', 'b']);
  sel.deselect('b');
  assert.deepEqual(sel.values(), ['c']);
});
test('相同条件的在途请求复用，期间项目保持不动', async () => {
  const store = new RecordStore();
  store.applyPage({ items: [{ id: 'x', name: 'Old' }] });

  let resolveRequest;
  const inflight = new Promise((resolve) => {
    resolveRequest = resolve;
  });
  const fetcher = () => inflight;

  const p1 = store.fetch('sig-1', fetcher);
  const p2 = store.fetch('sig-1', fetcher);
  assert.equal(p1, p2, '相同签名复用同一个在途请求');
  assert.equal(store.inflightCount, 1);
  assert.deepEqual(store.list().map((r) => r.name), ['Old'], '依赖未就绪时项目保留不动');

  resolveRequest({ items: [{ id: 'y', name: 'New' }] });
  await p1;
  assert.equal(store.inflightCount, 0);
});
