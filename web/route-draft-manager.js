// 路由切换草稿管家：在路由切换前自动保存编辑位置、未提交字段与临时筛选，
// 并提供带去重版本、迟到保存防护与放弃墓碑的恢复入口。
const STORAGE_KEY = "route-drafts/v1";

function defaultNow() {
  return Date.now();
}

export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function hashContent(value) {
  const text = JSON.stringify(value ?? null);
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}

function loadState(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function createRouteDraftManager(options = {}) {
  const storage = options.storage ?? createMemoryStorage();
  const now = options.now ?? defaultNow;
  let idCounter = 0;
  const nextId = options.nextId ?? (() => `op-${now()}-${(idCounter += 1)}`);

  const state = {
    seq: 0,
    currentRoute: null,
    pendingTarget: null,
    routeGen: new Map(),
    drafts: new Map(),
    tombstones: new Map(),
    pendingOps: new Map(),
  };

  function hydrate() {
    const saved = loadState(storage);
    if (!saved) return;
    for (const [key, draft] of Object.entries(saved.drafts ?? {})) {
      state.drafts.set(key, draft);
    }
    for (const [key, tombstone] of Object.entries(saved.tombstones ?? {})) {
      state.tombstones.set(key, tombstone);
    }
    for (const [id, op] of Object.entries(saved.pendingOps ?? {})) {
      if (op.status === "in-flight") op.status = "interrupted";
      state.pendingOps.set(id, op);
    }
  }

  async function persistState() {
    const payload = {
      drafts: Object.fromEntries(state.drafts),
      tombstones: Object.fromEntries(state.tombstones),
      pendingOps: Object.fromEntries(state.pendingOps),
    };
    await storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  }

  hydrate();

  let snapshotProvider = () => ({});
  const syncHook = options.onSync ?? null;

  // 提交一次保存操作：代际/墓碑检查、内容去重、版本递增。
  async function commitOp(op) {
    const existing = state.drafts.get(op.routeKey);
    const tombstone = state.tombstones.get(op.routeKey);
    if (state.routeGen.get(op.routeKey) !== op.gen) {
      op.status = "stale";
      await persistState();
      return { ok: false, reason: "stale", opId: op.id };
    }
    if (tombstone && op.gen <= (tombstone.genAtDiscard ?? 0)) {
      op.status = "discarded";
      await persistState();
      return { ok: false, reason: "discarded", opId: op.id };
    }

    const contentHash = hashContent(op.data);
    if (existing && existing.contentHash === contentHash) {
      // 内容未变化：快速来回切换不产生重复版本。
      op.status = "acked";
      op.version = existing.version;
      state.pendingOps.delete(op.id);
      await persistState();
      return { ok: true, deduped: true, version: existing.version, opId: op.id };
    }

    const draft = {
      routeKey: op.routeKey,
      version: (existing?.version ?? 0) + 1,
      contentHash,
      savedAt: now(),
      source: op.source,
      data: op.data,
    };
    state.drafts.set(op.routeKey, draft);
    op.status = "acked";
    op.version = draft.version;
    state.pendingOps.delete(op.id);
    await persistState();

    // 可选的后端同步：失败时操作重新入队，保留 source 与版本线索。
    if (syncHook) {
      try {
        await syncHook(op, draft);
      } catch (error) {
        op.status = "failed";
        op.error = String(error?.message ?? error);
        state.pendingOps.set(op.id, op);
        await persistState();
        return {
          ok: true,
          deduped: false,
          version: draft.version,
          opId: op.id,
          syncError: op.error,
        };
      }
    }
    return { ok: true, deduped: false, version: draft.version, opId: op.id };
  }

  const manager = {
    registerSnapshotProvider(provider) {
      snapshotProvider = provider;
    },

    // 开始一次路由切换；连续快速切换时只有最后一次的目标生效。
    beginSwitch(toRoute) {
      state.seq += 1;
      state.pendingTarget = toRoute;
      return { seq: state.seq, from: state.currentRoute, to: toRoute };
    },

    // 导航确认落地；过期 token（被更快切换取代）直接忽略。
    completeSwitch(token) {
      if (!token || token.seq !== state.seq) return false;
      state.currentRoute = token.to;
      if (state.pendingTarget === token.to) state.pendingTarget = null;
      return true;
    },

    getPendingTarget() {
      return state.pendingTarget;
    },

    // 切换路由前捕获快照并异步保存草稿。
    // 通过 routeGen 代际号防止旧页面的迟到保存覆盖更新草稿。
    async captureAndSave(routeKey, token) {
      const snapshot = snapshotProvider() ?? {};
      const gen = (state.routeGen.get(routeKey) ?? 0) + 1;
      state.routeGen.set(routeKey, gen);
      const existing = state.drafts.get(routeKey);
      const op = {
        id: nextId(),
        routeKey,
        gen,
        switchSeq: token ? token.seq : state.seq,
        status: "in-flight",
        source: {
          routeKey,
          focusField: snapshot.focusField ?? null,
          inputId: snapshot.inputId ?? null,
          scroll: snapshot.scroll ?? null,
        },
        expectedVersion: (existing?.version ?? 0) + 1,
        data: {
          fields: snapshot.fields ?? {},
          filters: snapshot.filters ?? {},
        },
        createdAt: now(),
        error: null,
      };
      state.pendingOps.set(op.id, op);
      await persistState();
      // 提交前由 commitOp 检查：若期间出现更新的保存代际或用户已放弃，
      // 旧页面的迟到保存不得覆盖新草稿。
      return commitOp(op);
    },

    // 恢复入口列表：清楚标出版本号与来源。
    listRestoreEntries() {
      return [...state.drafts.values()]
        .sort((a, b) => b.savedAt - a.savedAt)
        .map((draft) => ({
          routeKey: draft.routeKey,
          version: draft.version,
          versionLabel: `v${draft.version}`,
          savedAt: draft.savedAt,
          source: draft.source,
        }));
    },

    // 自动恢复：用户放弃过的版本不再自动恢复。
    getAutoRestore(routeKey) {
      const draft = state.drafts.get(routeKey);
      if (!draft) return null;
      const tombstone = state.tombstones.get(routeKey);
      if (tombstone && draft.version <= tombstone.version) return null;
      return draft;
    },

    restore(routeKey) {
      return state.drafts.get(routeKey) ?? null;
    },

    // 放弃草稿：删除草稿、立墓碑（记录代际水位），并使在途保存失效。
    async discardDraft(routeKey) {
      const draft = state.drafts.get(routeKey);
      const gen = (state.routeGen.get(routeKey) ?? 0) + 1;
      state.routeGen.set(routeKey, gen);
      state.tombstones.set(routeKey, {
        version: draft?.version ?? 0,
        discardedAt: now(),
        genAtDiscard: gen,
      });
      state.drafts.delete(routeKey);
      for (const op of state.pendingOps.values()) {
        if (op.routeKey === routeKey && op.status === "in-flight") {
          op.status = "discarded";
        }
      }
      await persistState();
    },

    // 标记某次保存失败：操作保留在 pendingOps 中，
    // 其 source 与 expectedVersion 用于失败后定位输入来源与版本。
    async markSaveFailed(opId, error) {
      const op = state.pendingOps.get(opId);
      if (!op) return false;
      op.status = "failed";
      op.error = String(error ?? "unknown");
      await persistState();
      return true;
    },

    // 未处理内容（在途/失败/中断的保存）始终保有引用，不会丢失。
    getPendingOps() {
      return [...state.pendingOps.values()].map((op) => ({
        id: op.id,
        routeKey: op.routeKey,
        status: op.status,
        source: op.source,
        expectedVersion: op.expectedVersion,
        error: op.error,
      }));
    },

    // 从后台返回前台时重新水合，返回仍需处理的未决操作。
    async onForeground() {
      hydrate();
      return manager.getPendingOps();
    },

    // 重试失败/中断的保存，沿用原 source 与版本线索重新提交。
    async retryPending() {
      const retried = [];
      for (const op of [...state.pendingOps.values()]) {
        if (op.status !== "failed" && op.status !== "interrupted") continue;
        const tombstone = state.tombstones.get(op.routeKey);
        if (tombstone && op.gen <= (tombstone.genAtDiscard ?? 0)) {
          op.status = "discarded";
          state.pendingOps.set(op.id, op);
          continue;
        }
        const gen = (state.routeGen.get(op.routeKey) ?? 0) + 1;
        state.routeGen.set(op.routeKey, gen);
        op.gen = gen;
        op.status = "in-flight";
        state.pendingOps.set(op.id, op);
        const result = await commitOp(op);
        retried.push({ opId: op.id, ...result });
      }
      await persistState();
      return retried;
    },
  };

  return manager;
}
