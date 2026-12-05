// 每个业务操作拥有独立的乐观更新状态机实例，
// 一个操作失败只触发它自己的回滚，不会连带其他操作。

export const State = Object.freeze({
  PENDING: 'PENDING', // 待确认
  CONFIRMED: 'CONFIRMED', // 已成功（终态）
  ROLLING_BACK: 'ROLLING_BACK', // 回滚中（刷新后先进入重新核对）
  CONFLICT: 'CONFLICT', // 冲突，等待人工选择
  ROLLED_BACK: 'ROLLED_BACK', // 已撤销（回滚终态）
});

export const StateLabel = Object.freeze({
  PENDING: '待确认',
  CONFIRMED: '已成功',
  ROLLING_BACK: '回滚中',
  CONFLICT: '冲突',
  ROLLED_BACK: '已撤销',
});

// 显式、受守卫的状态转移表；表外转移一律抛错。
const TRANSITIONS = Object.freeze({
  [State.PENDING]: new Set([State.CONFIRMED, State.ROLLING_BACK, State.CONFLICT]),
  [State.ROLLING_BACK]: new Set([State.ROLLED_BACK, State.CONFIRMED, State.CONFLICT]),
  [State.CONFLICT]: new Set([State.PENDING, State.ROLLING_BACK]),
  [State.CONFIRMED]: new Set(),
  [State.ROLLED_BACK]: new Set(),
});

export class IllegalTransitionError extends Error {
  constructor(from, to) {
    super(`非法状态转移: ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class OperationStateMachine {
  constructor(requestId, initialState = State.PENDING) {
    if (!Object.values(State).includes(initialState)) {
      throw new Error(`未知初始状态: ${initialState}`);
    }
    this.requestId = requestId;
    this.state = initialState;
    this.reconciling = false; // 刷新后回滚中重新核对标记
  }

  canTransition(to) {
    return Boolean(TRANSITIONS[this.state]?.has(to));
  }

  transition(to) {
    if (!this.canTransition(to)) {
      throw new IllegalTransitionError(this.state, to);
    }
    this.state = to;
    return this.state;
  }

  get isTerminal() {
    return this.state === State.CONFIRMED || this.state === State.ROLLED_BACK;
  }

  get contributesLocalDelta() {
    // 只有待确认的操作把本地增量叠加到展示值上；
    // 回滚中/冲突/已成功/已撤销都不再贡献本地增量。
    return this.state === State.PENDING;
  }

  get undoable() {
    // 未获确认的操作持续保持可撤销。
    return this.state === State.PENDING;
  }
}
