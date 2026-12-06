export const STORAGE_KEY = 'cross-route-batch-selection:v1';
export const SCHEMA_VERSION = 1;
export const RECORD_DELETED = 'record_deleted';

export function createInitialState(now = Date.now()) {
  return {
    schemaVersion: SCHEMA_VERSION,
    featureKey: 'cross-route-batch-selection',
    updatedAt: now,
    selection: { ids: [], updatedAt: null },
    filters: { query: '', category: 'all', status: 'all', page: 1, pageSize: 8, sort: 'id' },
    scroll: {
      routes: {
        list: { top: 0, anchorId: null, savedAt: null },
        detail: { top: 0, anchorId: null, savedAt: null },
        batch: { top: 0, anchorId: null, savedAt: null },
        compare: { top: 0, anchorId: null, savedAt: null },
        invalid: { top: 0, anchorId: null, savedAt: null },
      },
    },
    invalid: [],
    catalog: {},
    tasks: [],
    runs: [],
    compare: { baseRunId: null, targetRunId: null },
    ui: { batchAction: 'mark-review' },
  };
}

export function dedupeIds(ids) {
  const result = [];
  const seen = new Set();
  for (const value of ids ?? []) {
    const id = String(value ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function withTimestamp(state, now) {
  return { ...state, updatedAt: now };
}

export function setSelectionIds(state, ids, now = Date.now()) {
  return withTimestamp({
    ...state,
    selection: { ids: dedupeIds(ids), updatedAt: now },
  }, now);
}

export function toggleSelection(state, id, now = Date.now()) {
  const recordId = String(id).trim();
  const exists = state.selection.ids.includes(recordId);
  const ids = exists
    ? state.selection.ids.filter((candidate) => candidate !== recordId)
    : [...state.selection.ids, recordId];
  return setSelectionIds(state, ids, now);
}

export function addSelectionIds(state, ids, now = Date.now()) {
  return setSelectionIds(state, [...state.selection.ids, ...dedupeIds(ids)], now);
}

export function removeSelectionIds(state, ids, now = Date.now()) {
  const removed = new Set(dedupeIds(ids));
  return setSelectionIds(
    state,
    state.selection.ids.filter((id) => !removed.has(id)),
    now,
  );
}

// Clearing the basket only changes local selection. It never calls the ledger delete API.
export function clearSelection(state, now = Date.now()) {
  return setSelectionIds(state, [], now);
}

export function setFilter(state, key, value, now = Date.now()) {
  const filters = { ...state.filters, [key]: value };
  if (key !== 'page') filters.page = 1;
  return withTimestamp({ ...state, filters }, now);
}

export function setPage(state, page, now = Date.now()) {
  return withTimestamp({ ...state, filters: { ...state.filters, page: Math.max(1, Number(page) || 1) } }, now);
}

export function setScrollPosition(state, route, top, anchorId = null, now = Date.now()) {
  const previous = state.scroll.routes[route] ?? { top: 0, anchorId: null, savedAt: null };
  return {
    ...state,
    scroll: {
      routes: {
        ...state.scroll.routes,
        [route]: { top: Math.max(0, Math.round(top || 0)), anchorId, savedAt: now, previousTop: previous.top },
      },
    },
  };
}

export function upsertCatalog(state, items) {
  const catalog = { ...state.catalog };
  for (const item of items ?? []) {
    if (!item?.id) continue;
    catalog[item.id] = {
      id: item.id,
      title: item.title ?? catalog[item.id]?.title ?? item.id,
      category: item.category ?? catalog[item.id]?.category ?? '',
      status: item.status ?? catalog[item.id]?.status ?? '',
      version: item.version ?? catalog[item.id]?.version ?? 0,
      detailRoute: item.detailRoute ?? `#/records/${item.id}`,
      updatedAt: item.updatedAt ?? catalog[item.id]?.updatedAt ?? null,
    };
  }
  return { ...state, catalog };
}

export function reconcileAvailability(state, availableIds, observedAt = Date.now(), sourceRoute = '#/list') {
  const available = new Set(dedupeIds(availableIds));
  const invalid = state.invalid.map((entry) => ({ ...entry }));
  const invalidByID = new Map(invalid.map((entry) => [entry.id, entry]));
  const moved = [];
  const added = [];

  for (const id of state.selection.ids) {
    if (available.has(id)) continue;
    const catalogRecord = state.catalog[id];
    const existing = invalidByID.get(id);
    const entry = {
      id,
      reason: RECORD_DELETED,
      title: catalogRecord?.title ?? existing?.title ?? id,
      firstDetectedAt: existing?.firstDetectedAt ?? observedAt,
      lastDetectedAt: observedAt,
      sourceRoute,
      status: 'missing',
    };
    if (!existing) added.push(id);
    moved.push(id);
    invalidByID.set(id, entry);
  }

  for (const entry of invalid) {
    if (available.has(entry.id) && entry.status === 'missing') {
      entry.status = 'available_again';
      entry.lastAvailableAt = observedAt;
    }
  }

  return {
    state: {
      ...state,
      selection: { ...state.selection, ids: state.selection.ids.filter((id) => available.has(id)) },
      invalid: [...invalidByID.values()],
      updatedAt: observedAt,
    },
    moved,
    added,
  };
}

export function dismissInvalid(state, id, now = Date.now()) {
  return withTimestamp({ ...state, invalid: state.invalid.filter((entry) => entry.id !== id) }, now);
}

export function restoreInvalidToSelection(state, id, now = Date.now()) {
  const recordId = String(id).trim();
  return setSelectionIds(
    { ...state, invalid: state.invalid.filter((entry) => entry.id !== recordId) },
    [...state.selection.ids, recordId],
    now,
  );
}

export function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
}

export function loadState(storage, now = Date.now()) {
  const base = createInitialState(now);
  if (!storage) return base;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      ...base,
      ...parsed,
      selection: { ...base.selection, ...(parsed.selection ?? {}) },
      filters: { ...base.filters, ...(parsed.filters ?? {}) },
      scroll: {
        ...base.scroll,
        routes: { ...base.scroll.routes, ...(parsed.scroll?.routes ?? {}) },
      },
      compare: { ...base.compare, ...(parsed.compare ?? {}) },
      ui: { ...base.ui, ...(parsed.ui ?? {}) },
      invalid: Array.isArray(parsed.invalid) ? parsed.invalid : [],
      catalog: parsed.catalog && typeof parsed.catalog === 'object' ? parsed.catalog : {},
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
    };
  } catch {
    return base;
  }
}

export function saveState(storage, state) {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
