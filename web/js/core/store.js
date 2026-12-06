// Versioned state store with checkpoints and rollback semantics.
//
// Rollback to a checkpoint restores the checkpoint snapshot for mutable
// control state, but RE-APPLIES append-only data events whose version (seq)
// is newer than the checkpoint. This guarantees that a late result (or a
// conflict basis / audit fact) arriving after a checkpoint survives rollback
// instead of being erased by the stale snapshot.

function deepClone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

export class VersionedStore {
  /**
   * @param {object} initialState
   * @param {object} options
   * @param {() => number} [options.now]
   */
  constructor(initialState = {}, { now = () => Date.now() } = {}) {
    this.now = now;
    this.initialState = deepClone(initialState);
    this.state = deepClone(initialState);
    this.seq = 0;
    /** @type {Array<{seq:number,type:string,at:string,entryId:string|null,kind:string,preserveOnRollback:boolean,payload:any}>} */
    this.log = [];
    /** @type {Map<string, {id:string,seq:number,at:string,label:string,snapshot:any}>} */
    this.checkpoints = new Map();
    /** @type {Map<string, (state:object, payload:any, event:object) => void>} */
    this.reducers = new Map();
    this.listeners = new Set();
    this.lastRollback = null;
    // Built-in reducer for rollback restore markers. Replaces state contents
    // in place so references held by controllers stay valid.
    this.reducers.set('state/restore', (state, payload) => {
      const snapshot = payload.snapshot || {};
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, deepClone(snapshot));
    });
  }

  registerReducer(type, reducer) {
    this.reducers.set(type, reducer);
    return this;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(this.state, event);
      } catch (err) {
        // A rendering listener must never break the state machine.
        console.error('[VersionedStore] listener error', err);
      }
    }
  }

  /**
   * Append a versioned event and apply its reducer.
   * @param {string} type event type
   * @param {any} payload concrete, serializable payload
   * @param {{entryId?:string, kind?:'control'|'data'|'system', preserveOnRollback?:boolean}} [meta]
   */
  commit(type, payload, meta = {}) {
    const seq = ++this.seq;
    const event = {
      seq,
      type,
      at: new Date(this.now()).toISOString(),
      entryId: meta.entryId ?? null,
      kind: meta.kind ?? 'control',
      preserveOnRollback: meta.preserveOnRollback ?? meta.kind === 'data',
      payload: deepClone(payload),
    };
    this.log.push(event);
    const reducer = this.reducers.get(type);
    // Give the reducer a private clone of the payload so state never aliases
    // the immutable log event. Otherwise reducers that store payload objects
    // (e.g. task/created) would mutate logged history and replay duplicates.
    if (reducer) reducer(this.state, deepClone(event.payload), event);
    this.emit(event);
    return event;
  }

  /** Create a named checkpoint at the current version. */
  checkpoint(id, label = id) {
    if (this.checkpoints.has(id)) throw new Error(`checkpoint already exists: ${id}`);
    const cp = {
      id,
      seq: this.seq,
      at: new Date(this.now()).toISOString(),
      label,
      snapshot: deepClone(this.state),
    };
    this.checkpoints.set(id, cp);
    this.commit('checkpoint/created', { id, label, seq: cp.seq }, { kind: 'system' });
    return cp;
  }

  listCheckpoints() {
    return [...this.checkpoints.values()].map((cp) => ({
      id: cp.id, seq: cp.seq, at: cp.at, label: cp.label,
      currentSeq: this.seq,
      newerEventCount: this.log.filter((e) => e.seq > cp.seq).length,
    }));
  }

  /**
   * Roll state back to a checkpoint while preserving post-checkpoint data.
   * Returns a structured report of what was restored and what was preserved.
   */
  rollback(checkpointId, { preservePredicate } = {}) {
    const cp = this.checkpoints.get(checkpointId);
    if (!cp) throw new Error(`unknown checkpoint: ${checkpointId}`);
    const cut = cp.seq;

    const isPreserved = (event) => {
      if (preservePredicate) return preservePredicate(event);
      return event.preserveOnRollback === true;
    };

    const postEvents = this.log.filter((e) => e.seq > cut);
    const preservedEvents = postEvents.filter(isPreserved);
    const droppedEvents = [];
    for (const ev of postEvents) {
      if (!isPreserved(ev)) droppedEvents.push(ev);
    }

    // 1) Append a restore marker whose reducer brings back the checkpoint
    //    snapshot. Going through the event log keeps persistence replayable.
    this.commit('state/restore', {
      checkpointId,
      checkpointSeq: cut,
      snapshot: deepClone(cp.snapshot),
    }, { kind: 'system' });

    // 2) Re-append newer data events at new versions so late results and
    //    conflict/audit facts are merged on top of the restored state and
    //    survive a later log fold.
    const preserved = [];
    for (const event of preservedEvents) {
      event.preservedByRollback = true;
      const replay = this.commit(event.type, deepClone(event.payload), {
        kind: event.kind || 'data',
        entryId: event.entryId,
      });
      replay.rollbackReplayOf = event.seq;
      preserved.push({
        seq: event.seq,
        replaySeq: replay.seq,
        type: event.type,
        at: event.at,
        entryId: event.entryId,
        summary: summarizeEvent(event),
      });
    }

    const report = {
      checkpointId,
      checkpointLabel: cp.label,
      checkpointSeq: cut,
      rolledBackAtSeq: this.seq,
      restored: true,
      preserved,
      dropped: droppedEvents.map((e) => ({ seq: e.seq, type: e.type, summary: summarizeEvent(e) })),
      at: new Date(this.now()).toISOString(),
    };
    this.lastRollback = report;
    this.commit('rollback/completed', report, { kind: 'system' });
    return report;
  }

  /** Serializable form for persistence (events + checkpoint snapshots). */
  serialize() {
    return {
      format: 'retry-console-store-v1',
      seq: this.seq,
      log: deepClone(this.log),
      checkpoints: [...this.checkpoints.values()].map((cp) => ({
        id: cp.id, seq: cp.seq, at: cp.at, label: cp.label, snapshot: deepClone(cp.snapshot),
      })),
      lastRollback: deepClone(this.lastRollback),
    };
  }

  /**
   * Build a store from serialized data without folding yet. Register domain
   * reducers first, then call {@link replay}.
   */
  static restore(data, initialState, { now = () => Date.now() } = {}) {
    const store = new VersionedStore(initialState, { now });
    if (!data || data.format !== 'retry-console-store-v1') return store;
    store.seq = data.seq || 0;
    store.log = deepClone(data.log || []);
    for (const cp of data.checkpoints || []) {
      store.checkpoints.set(cp.id, deepClone(cp));
    }
    store.lastRollback = data.lastRollback ? deepClone(data.lastRollback) : null;
    return store;
  }

  /** Fold the loaded event log through the currently registered reducers. */
  replay() {
    this.state = deepClone(this.initialState);
    for (const event of this.log) {
      const reducer = this.reducers.get(event.type);
      if (reducer) reducer(this.state, event.payload, event);
    }
    return this.state;
  }
}

function summarizeEvent(event) {
  const p = event.payload || {};
  if (event.type === 'attempt/recorded') {
    return `尝试 #${p.attempt?.seq ?? '?'} ${p.attempt?.status ?? ''} ${p.attempt?.code ?? ''}（任务 ${p.taskId ?? '?'}）`;
  }
  if (event.type === 'conflict/recorded') {
    return `冲突 ${p.record?.kind ?? ''}（任务 ${p.record?.taskId ?? '?'}，入口 ${p.record?.incoming?.entryId ?? '?'}）`;
  }
  if (event.type === 'audit/added') {
    return `${p.entry?.action ?? event.type}（${p.entry?.entryId ?? '?'}）`;
  }
  if (event.type === 'late/result') {
    return `迟到结果：尝试 #${p.attempt?.seq ?? '?'} ${p.attempt?.code ?? ''}`;
  }
  return event.type;
}
