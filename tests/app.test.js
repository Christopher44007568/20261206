import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserStage } from '../web/js/app.js';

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

function makeApi(initialItems) {
  const calls = [];
  return {
    calls,
    async queryRecords(params) {
      calls.push(params);
      const q = (params.q || '').toLowerCase();
      const filtered = initialItems.filter((item) =>
        q === '' ? true : item.name.toLowerCase().includes(q)
      );
      const start = (params.page - 1) * params.pageSize;
      return {
        apiVersion: 'sample-api/1.0',
        page: params.page,
        pageSize: params.pageSize,
        total: filtered.length,
        items: filtered.slice(start, start + params.pageSize)
      };
    }
  };
}

const ITEMS = Array.from({ length: 12 }, (_, i) => ({
  id: `rec-${i + 1}`,
  name: `Item ${i + 1}`
}));

function makeClockStage() {
  let now = 1000;
  const stage = new BrowserStage({
    apiClient: makeApi(ITEMS),
    storage: new MemoryStorage(),
    historyConfig: { mergeWindowMs: 1000 }
  });
  stage.history.setClock(() => now);
  return {
    stage,
    advance(ms) {
      now += ms;
    }
  };
}

test('连续筛选合并后，后退回到可理解状态而非每个字符', async () => {
  const { stage, advance } = makeClockStage();
  await stage.enter();

  stage.setFilterInput('I');
  await stage.applyFilter();
  advance(200);
  stage.setFilterInput('It');
  await stage.applyFilter();
  advance(200);
  stage.setFilterInput('Item 1');
  await stage.applyFilter();

  assert.equal(stage.history.length, 2, '三次输入折叠为一个筛选节点');
  assert.equal(stage.appliedFilter, 'Item 1');

  await stage.back();
  assert.equal(stage.appliedFilter, '');
  assert.equal(stage.page, 1);
  assert.equal(stage.history.canBack, false);
});

test('分页不合并，后退逐页返回且重复翻页幂等', async () => {
  const { stage } = makeClockStage();
  await stage.enter();
  await stage.goToPage(2);
  const dup = await stage.goToPage(2);
  assert.equal(dup.deduped, true);
  await stage.goToPage(3);

  assert.equal(stage.history.length, 3);
  await stage.back();
  assert.equal(stage.page, 2);
  await stage.back();
  assert.equal(stage.page, 1);
});

test('同一记录连续编辑合并，缺少依据时拒绝编辑', async () => {
  const { stage, advance } = makeClockStage();
  await stage.enter();

  const r1 = await stage.editRecord('rec-1', { name: 'Renamed 1' });
  advance(5000);
  const r2 = await stage.editRecord('rec-1', { name: 'Renamed 2' });
  assert.equal(r1.merged, false);
  assert.equal(r2.merged, true);
  assert.equal(stage.history.length, 2);
  await assert.rejects(() => stage.editRecord('missing', { name: 'x' }), /不存在/);
});

test('跨筛选选择保留稳定记录身份', async () => {
  const { stage, advance } = makeClockStage();
  await stage.enter();
  stage.toggleSelection('rec-2');
  assert.equal(stage.selection.isSelected('rec-2'), true);

  stage.setFilterInput('Item 1');
  await stage.applyFilter();
  advance(2000);
  assert.equal(stage.selection.isSelected('rec-2'), true, '筛选后选择不丢失');

  await stage.back();
  assert.equal(stage.selection.isSelected('rec-2'), true, '回退后选择仍保留');
});

test('关闭后重入恢复快照，且恢复不吞掉后续修改', async () => {
  const storage = new MemoryStorage();
  const first = new BrowserStage({
    apiClient: makeApi(ITEMS),
    storage
  });
  await first.enter();
  await first.goToPage(2);
  first.toggleSelection('rec-3');
  first.close();

  const reentered = new BrowserStage({ apiClient: makeApi(ITEMS), storage });
  const result = await reentered.enter();
  assert.equal(result.restored, true);
  assert.equal(reentered.page, 2);
  assert.equal(reentered.selection.isSelected('rec-3'), true);

  // 恢复之后又发生修改并保存。
  await reentered.goToPage(3);
  reentered.close();

  // 再次重入必须看到最新修改，旧恢复快照不能把它吞掉。
  const third = new BrowserStage({ apiClient: makeApi(ITEMS), storage });
  await third.enter();
  assert.equal(third.page, 3);
  assert.equal(third.selection.isSelected('rec-3'), true);
});

test('请求失败时保留现有项目，不填假值', async () => {
  const failingApi = {
    async queryRecords() {
      throw new Error('network down');
    }
  };
  const stage = new BrowserStage({ apiClient: failingApi, storage: new MemoryStorage() });
  await assert.rejects(() => stage.enter(), /network down/);
  assert.equal(stage.store.size, 0);
});

test('重复执行同类动作且依赖未就绪时，浏览器环节保留项目不动', async () => {
  let resolveInflight;
  const inflight = new Promise((resolve) => {
    resolveInflight = resolve;
  });
  const slowApi = {
    queryRecords() {
      return inflight;
    }
  };
  const stage = new BrowserStage({ apiClient: slowApi, storage: new MemoryStorage() });
  stage.history.init(stage._viewState());
  stage.store.applyPage({ items: [{ id: 'keep-1', name: 'Keep Me' }] });

  const p1 = stage.goToPage(2);
  const p2 = stage.goToPage(2);
  assert.equal(stage.store.inflightCount, 1, '相同翻页动作复用同一个在途请求');
  assert.deepEqual(
    stage.store.list().map((r) => r.id),
    ['keep-1'],
    '依赖未就绪期间项目保持不动'
  );

  resolveInflight({
    apiVersion: 'sample-api/1.0',
    page: 2,
    pageSize: 10,
    total: 1,
    items: [{ id: 'new-1', name: 'New' }]
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(stage.store.list().map((r) => r.id), ['new-1']);
});
