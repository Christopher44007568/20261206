import test from 'node:test';
import assert from 'node:assert/strict';

import { OperationStateMachine, State, IllegalTransitionError } from '../web/js/state-machine.js';
import { EventBus } from '../web/js/event-bus.js';

test('状态机覆盖四个要求状态与撤销终态的合法转移', () => {
  const fsm = new OperationStateMachine('r1');
  assert.equal(fsm.state, State.PENDING);
  assert.equal(fsm.undoable, true);

  fsm.transition(State.CONFIRMED);
  assert.equal(fsm.state, State.CONFIRMED);
  assert.equal(fsm.isTerminal, true);
  assert.throws(() => fsm.transition(State.ROLLING_BACK), IllegalTransitionError);
});

test('失败路径：待确认 -> 回滚中 -> 已撤销', () => {
  const fsm = new OperationStateMachine('r2');
  fsm.transition(State.ROLLING_BACK);
  assert.equal(fsm.state, State.ROLLING_BACK);
  fsm.transition(State.ROLLED_BACK);
  assert.equal(fsm.isTerminal, true);
});

test('回滚中核对发现已落库时可转为已成功', () => {
  const fsm = new OperationStateMachine('r3', State.ROLLING_BACK);
  assert.ok(fsm.canTransition(State.CONFIRMED));
  fsm.transition(State.CONFIRMED);
  assert.equal(fsm.state, State.CONFIRMED);
});

test('冲突需要人工选择，且只有待确认状态贡献本地增量', () => {
  const fsm = new OperationStateMachine('r4');
  assert.ok(fsm.contributesLocalDelta);
  fsm.transition(State.CONFLICT);
  assert.equal(fsm.contributesLocalDelta, false);
  assert.equal(fsm.undoable, false);
  // 人工选择重试：回到待确认
  fsm.transition(State.PENDING);
  assert.equal(fsm.state, State.PENDING);
  assert.ok(fsm.undoable);
});

test('事件总线按请求身份隔离，事务终态后回收监听器', () => {
  const bus = new EventBus();
  const eventsA = [];
  const eventsB = [];
  bus.subscribe('op-a', (e) => eventsA.push(e));
  bus.subscribe('op-b', (e) => eventsB.push(e));

  bus.emit('op-a', { type: State.CONFIRMED });
  bus.emit('op-b', { type: 'FAILED' });
  assert.deepEqual(eventsA, [{ type: State.CONFIRMED }]);
  assert.deepEqual(eventsB, [{ type: 'FAILED' }]);

  bus.reclaim('op-a');
  bus.emit('op-a', { type: State.ROLLING_BACK });
  assert.equal(eventsA.length, 1, '回收后不再收到事件');
  assert.equal(bus.activeChannelCount(), 1);

  bus.reclaim('op-b');
  assert.equal(bus.activeListenerCount(), 0);
});

test('同一通道的退订函数可精确移除单个监听器', () => {
  const bus = new EventBus();
  let a = 0;
  let b = 0;
  const offA = bus.subscribe('op', () => (a += 1));
  bus.subscribe('op', () => (b += 1));
  bus.emit('op', {});
  offA();
  bus.emit('op', {});
  assert.equal(a, 1);
  assert.equal(b, 2);
  assert.equal(bus.activeChannelCount(), 1);
});
