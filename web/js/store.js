import { OperationStateMachine, State } from './state-machine.js';
import { applyChange, reconcile, resolveConflict, newRequestId } from './api.js';

const STORAGE_KEY = 'optimistic-demo-v1';

// 每个业务操作是一条独立事务，拥有自己的状态机与事件通道。
export class Operation {
  constructor({ requestId, itemId, delta, baseVersion, state, createdAt }) {
    this.requestId = requestId;
    this.itemId = itemId;
    this.delta = delta;
    this.baseVersion = baseVersion;
    this.createdAt = createdAt || Date.now();
    this.fsm = new OperationStateMachine(requestId, state || State.PENDING);
    this.serverRecord = null;
    this.lastError = null;
    this.inflight = false;
  }

  get state() {
    return this.fsm.state;
  }

  toJSON() {
    return {
      requestId: this.requestId,
      itemId: this.itemId,
      delta: this.delta,
      baseVersion: this.baseVersion,
      state: this.fsm.state,
      reconciling: this.fsm.reconciling,
      createdAt: this.createdAt,
    };
  }
}

export class OptimisticStore {
  constructor(bus, api = { applyChange, reconcile, resolveConflict, newRequestId }) {
    this.bus = bus;
    this.api = api;
    /** @type {Map<string, Operation>} */
    this.operations = new Map();
    this.items = new Map();
    this.onChange = () => {};
  }

  // ---- 持久化 -------------------------------------------------------------

  persist() {
    const payload = {
      items: [...this.items.values()],
      operations: [...this.operations.values()].map((op) => op.toJSON()),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  }

  loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  clearPersisted() {
    localStorage.removeItem(STORAGE_KEY);
  }

  // ---- 服务端数据 ---------------------------------------------------------

  setServerItems(items) {
    this.items = new Map(items.map((it) => [it.id, { ...it }]));
    this.persist();
  }

  displayItem(itemId) {
    const base = this.items.get(itemId);
    if (!base) return null;
    // 仅叠加待确认操作的本地增量；回滚中/冲突的操作不参与。
    const localDelta = [...this.operations.values()]
      .filter((op) => op.itemId === itemId && op.fsm.contributesLocalDelta)
      .reduce((sum, op) => sum + op.delta, 0);
    return { ...base, displayValue: base.value + localDelta, localDelta };
  }

  orderedOperations() {
    return [...this.operations.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  // ---- 事务生命周期 -------------------------------------------------------

  start(itemId, delta) {
    const item = this.items.get(itemId);
    const requestId = this.api.newRequestId();
    const op = new Operation({
      requestId,
      itemId,
      delta,
      baseVersion: item ? item.version : 0,
    });
    this.operations.set(requestId, op);
    this.attachTransactionListener(op);
    this.persist();
    this.onChange();

    op.inflight = true;
    this.api
      .applyChange({
        itemId,
        delta,
        baseVersion: op.baseVersion,
        requestId,
      })
      .then((record) => this.bus.emit(requestId, { type: State.CONFIRMED, record }))
      .catch((err) => {
        if (err.status === 409) {
          this.bus.emit(requestId, { type: State.CONFLICT, error: err });
        } else {
          this.bus.emit(requestId, { type: 'FAILED', error: err });
        }
      });
    return op;
  }

  // 未获确认的操作可由用户主动撤销。
  undo(requestId) {
    const op = this.operations.get(requestId);
    if (!op || !op.fsm.undoable) return;
    this.bus.emit(requestId, { type: 'UNDO' });
  }

  // 冲突的人工选择：retry=按最新服务器版本重试；discard=放弃本地更改。
  async resolve(requestId, choice) {
    const op = this.operations.get(requestId);
    if (!op || op.state !== State.CONFLICT) return;
    if (choice === 'discard') {
      this.bus.emit(requestId, { type: 'UNDO' });
      return;
    }
    const current = this.items.get(op.itemId);
    op.fsm.transition(State.PENDING);
    this.persist();
    this.onChange();
    try {
      const record = await this.api.resolveConflict({
        itemId: op.itemId,
        delta: op.delta,
        baseVersion: current ? current.version : op.baseVersion,
        requestId: op.requestId,
      });
      this.bus.emit(requestId, { type: State.CONFIRMED, record });
    } catch (err) {
      this.bus.emit(requestId, { type: State.CONFLICT, error: err });
    }
  }

  // 为单个事务注册专属监听器；事件彼此隔离，单条失败不会触及其他操作。
  attachTransactionListener(op) {
    this.bus.subscribe(op.requestId, (event) => this.handleTransactionEvent(op, event));
  }

  handleTransactionEvent(op, event) {
    switch (event.type) {
      case State.CONFIRMED:
        // 回滚/冲突/终态之后才到达的确认属于过期响应，不能再改变状态。
        if (op.state !== State.PENDING) {
          op.inflight = false;
          this.finalize(op);
          return;
        }
        op.inflight = false;
        op.serverRecord = event.record || null;
        op.lastError = null;
        op.fsm.transition(State.CONFIRMED);
        this.afterServerConfirmed(op);
        break;
      case State.CONFLICT:
        if (op.state !== State.PENDING && op.state !== State.ROLLING_BACK) return;
        op.lastError = event.error?.message || '版本冲突';
        op.inflight = false;
        op.fsm.transition(State.CONFLICT);
        break;
      case 'FAILED':
        if (op.state !== State.PENDING) return;
        op.lastError = event.error?.message || '请求失败';
        op.inflight = false;
        this.beginRollback(op);
        break;
      case 'UNDO':
        if (op.state === State.CONFLICT) {
          op.fsm.transition(State.ROLLING_BACK);
          this.finishRollback(op, true);
        } else if (op.state === State.PENDING) {
          op.inflight = false;
          this.beginRollback(op);
        }
        break;
      default:
        break;
    }
    this.persist();
    this.onChange();
  }

  afterServerConfirmed(op) {
    // 服务器确认后用权威数据替换本地缓存，保证后续操作基于最新版本。
    if (op.serverRecord?.applied) {
      const current = this.items.get(op.itemId);
      if (current) {
        this.items.set(op.itemId, {
          ...current,
          value: op.serverRecord.value,
          version: op.serverRecord.itemVersion,
        });
      }
    }
    this.finalize(op);
  }

  beginRollback(op) {
    if (!op.fsm.canTransition(State.ROLLING_BACK)) return;
    op.fsm.transition(State.ROLLING_BACK);
    // 回滚中必须重新核对服务器真实状态，不能直接当作成功或失败。
    this.reconcileRollback(op);
  }

  reconcileRollback(op, attempt = 0) {
    this.api
      .reconcile(op.requestId)
      .then((result) => {
        if (result.known && result.record?.applied) {
          // 服务器实际上已落库：回滚转为确认，并修正本地缓存。
          op.serverRecord = result.record;
          op.fsm.reconciling = false;
          op.fsm.transition(State.CONFIRMED);
          this.afterServerConfirmed(op);
        } else if (result.known && !result.record?.applied) {
          // 服务器有记录但未应用（冲突登记）：转入冲突，等待人工选择。
          op.fsm.reconciling = false;
          op.fsm.transition(State.CONFLICT);
        } else {
          // 服务器无该身份记录：本地更改可以安全撤回。
          this.finishRollback(op, true);
        }
        this.persist();
        this.onChange();
      })
      .catch(() => {
        // 核对接口本身失败时保持回滚中，稍后重试，绝不直接显示成功。
        if (attempt < 5) {
          setTimeout(() => this.reconcileRollback(op, attempt + 1), 800);
        }
      });
  }

  finishRollback(op, safeToRevert) {
    if (!safeToRevert) return;
    op.fsm.reconciling = false;
    if (op.fsm.canTransition(State.ROLLED_BACK)) {
      op.fsm.transition(State.ROLLED_BACK);
    }
    this.finalize(op);
  }

  finalize(op) {
    // 事务进入终态：回收该事务的全部监听器。
    if (op.fsm.isTerminal) {
      this.bus.reclaim(op.requestId);
    }
  }

  // ---- 刷新恢复 -----------------------------------------------------------

  async rehydrate(serverItems) {
    // 直接装载服务端数据，避免在恢复操作列表之前覆盖持久化记录。
    this.items = new Map(serverItems.map((it) => [it.id, { ...it }]));
    const persisted = this.loadPersisted();
    if (!persisted) {
      this.onChange();
      return;
    }
    for (const saved of persisted.operations || []) {
      const op = new Operation(saved);
      this.operations.set(op.requestId, op);
      if (op.fsm.isTerminal) {
        // 终态事务不再需要监听器。
        continue;
      }
      this.attachTransactionListener(op);
      if (op.state === State.ROLLING_BACK) {
        // 刷新后回滚中状态重新核对，不能直接显示成功。
        op.fsm.reconciling = true;
        this.reconcileRollback(op);
      } else if (op.state === State.PENDING) {
        // 待确认操作重新向服务器确认，且仍然保持可撤销。
        this.reconfirmPending(op);
      } else if (op.state === State.CONFLICT) {
        this.persist();
        this.onChange();
      }
    }
    this.persist();
    this.onChange();
  }

  reconfirmPending(op, attempt = 0) {
    this.api
      .reconcile(op.requestId)
      .then((result) => {
        if (result.known && result.record?.applied) {
          op.serverRecord = result.record;
          op.fsm.transition(State.CONFIRMED);
          this.afterServerConfirmed(op);
        } else if (result.known && !result.record?.applied) {
          op.fsm.transition(State.CONFLICT);
        }
        // unknown：请求未到达服务器，保持待确认且可撤销。
        this.persist();
        this.onChange();
      })
      .catch(() => {
        if (attempt < 5) setTimeout(() => this.reconfirmPending(op, attempt + 1), 800);
      });
  }
}
