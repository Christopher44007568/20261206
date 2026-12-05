import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HistoryMerger, STRATEGY, signatureOf } from '../web/js/history.js';

function fakeClock(start = 1_000) {
  let t = start;
  return {
    now: () => t,
    advance(ms) {
      t += ms;
    }
  };
}

function state(q = '', page = 1, edited = null) {
  return { filter: q, page, edited };
}

test('连续筛选在合并窗口内折叠为一个节点，回退回到可理解状态', () => {
  const clock = fakeClock();
  const h = new HistoryMerger({ mergeWindowMs: 1000 });
  h.setClock(clock.now);
  h.init(state(''));

  h.push('filter', state('a'));
  clock.advance(200);
  h.push('filter', state('ab'));
  clock.advance(200);
  const r3 = h.push('filter', state('abc'));

  assert.equal(r3.merged, true);
  assert.equal(h.length, 2, '三个输入字符只产生一个筛选节点');
  assert.deepEqual(h.current(), state('abc'));

  const back = h.back();
  assert.deepEqual(back, state(''), '回退跳过中间字符，直接回到初始可理解状态');
  assert.equal(h.canBack, false);
});

test('超过合并窗口的筛选另起节点，节点各自可理解', () => {
  const clock = fakeClock();
  const h = new HistoryMerger({ mergeWindowMs: 500 });
  h.setClock(clock.now);
  h.init(state(''));

  h.push('filter', state('a'));
  clock.advance(600);
  const r = h.push('filter', state('ab'));
  assert.equal(r.merged, false);
  assert.equal(h.length, 3);
});

test('分页策略为 never：每次翻页都是独立节点', () => {
  const clock = fakeClock();
  const h = new HistoryMerger();
  h.setClock(clock.now);
  h.init(state('', 1));

  h.push('page', state('', 2));
  clock.advance(10);
  h.push('page', state('', 3));
  clock.advance(10);
  h.push('page', state('', 4));

  assert.equal(h.length, 4);
  assert.deepEqual(h.back(), state('', 3));
  assert.deepEqual(h.back(), state('', 2));
  assert.deepEqual(h.back(), state('', 1));
});

test('连续编辑同一条记录合并为一个节点，换记录则另起节点', () => {
  const clock = fakeClock();
  const h = new HistoryMerger();
  h.setClock(clock.now);
  h.init(state('', 1));

  h.push('edit', state('', 1, { id: 'r1', name: 'A' }), { key: 'r1' });
  clock.advance(5000);
  const merged = h.push('edit', state('', 1, { id: 'r1', name: 'AB' }), { key: 'r1' });
  assert.equal(merged.merged, true, 'editWindowMs=0 时同记录编辑始终合并');
  assert.equal(h.length, 2);

  const other = h.push('edit', state('', 1, { id: 'r2', name: 'C' }), { key: 'r2' });
  assert.equal(other.merged, false);
  assert.equal(h.length, 3);
});

test('相同条件重复应用不新增节点（幂等）', () => {
  const h = new HistoryMerger();
  h.init(state('x', 2));
  const first = h.push('filter', state('xy', 2));
  const again = h.push('filter', state('xy', 2));

  assert.equal(first.deduped, false);
  assert.equal(again.deduped, true);
  assert.equal(h.length, 2);
  assert.deepEqual(h.current(), state('xy', 2));

  // 对象键顺序不同但语义相同，也算重复条件。
  const a = signatureOf({ filter: 'q', page: 1 });
  const b = signatureOf({ page: 1, filter: 'q' });
  assert.equal(a, b);
});

test('清理历史不改变当前内容', () => {
  const h = new HistoryMerger();
  h.init(state('', 1));
  h.push('page', state('', 2));
  h.push('page', state('', 3));
  const before = h.current();

  h.trimBefore();
  assert.deepEqual(h.current(), before, 'trimBefore 后当前内容不变');
  assert.equal(h.length, 1);
  assert.equal(h.canBack, false);

  h.back(); // 无效果
  assert.deepEqual(h.current(), before);
});

test('删除非当前节点不改变当前内容与指针位置', () => {
  const h = new HistoryMerger();
  h.init(state('', 1));
  h.push('page', state('', 2));
  const third = h.push('page', state('', 3));
  const current = h.current();

  assert.equal(h.dropEntry(third.entry.id), false, '当前节点受保护');
  assert.deepEqual(h.current(), current);
  assert.equal(h.length, 3);

  const firstId = h.entries()[0].id;
  assert.equal(h.dropEntry(firstId), true);
  assert.deepEqual(h.current(), current);
  assert.equal(h.index, 1);
});

test('新动作截断前进历史，后退/前进语义正确', () => {
  const h = new HistoryMerger();
  h.init(state('', 1));
  h.push('page', state('', 2));
  h.push('page', state('', 3));
  h.back();
  assert.deepEqual(h.current(), state('', 2));

  h.push('page', state('', 5));
  assert.equal(h.canForward, false, '分叉后旧的前进历史被截断');
  assert.equal(h.length, 3);
});

test('策略可配置：把 filter 改成 never 后逐字符保留', () => {
  const clock = fakeClock();
  const h = new HistoryMerger({
    strategies: { filter: STRATEGY.NEVER }
  });
  h.setClock(clock.now);
  h.init(state(''));
  h.push('filter', state('a'));
  clock.advance(10);
  h.push('filter', state('ab'));
  assert.equal(h.length, 3);
});
