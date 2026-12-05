// 草稿与依赖图的浏览器持久化。
const STATE_KEY = 'wfdeps.state.v1';
const GRAPH_KEY = 'wfdeps.graph.v1';

const EMPTY = {
  values: {},        // stepId -> { fieldId: value }
  attachments: {},   // stepId -> { attachId: { name, size, note } }
  conclusions: {},   // stepId -> { conclId: value }
  status: {},        // stepId -> 'editing' | 'valid' | 'invalidated'
  recovery: {},      // stepId -> { values, attachments, conclusions, invalidatedBy, at }
  batch: { selected: {}, cities: {}, results: {} },
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function loadState() {
  const s = read(STATE_KEY, null);
  return s ? { ...structuredClone(EMPTY), ...s } : structuredClone(EMPTY);
}

export function saveState(state) {
  localStorage.setItem(STATE_KEY, JSON.stringify(state));
}

export function loadGraph() {
  return read(GRAPH_KEY, null);
}

export function saveGraph(graph) {
  localStorage.setItem(GRAPH_KEY, JSON.stringify(graph));
}

export function resetAll() {
  localStorage.removeItem(STATE_KEY);
  localStorage.removeItem(GRAPH_KEY);
}
