// 依赖图：记录每个字段 / 附件 / 阶段结论分别影响哪些步骤。
import { GRAPH_EDGES } from './schema.js';
import { loadGraph, saveGraph } from './store.js';

// 结构：{ edges: [{source, targets, note}], bySource: {source: [stepId]}, byStep: {stepId: [source]} }
export function initGraph() {
  const persisted = loadGraph();
  if (persisted && persisted.edges) return persisted;
  const graph = buildGraph(GRAPH_EDGES);
  saveGraph(graph);
  return graph;
}

export function buildGraph(edges) {
  const bySource = {};
  const byStep = {};
  for (const e of edges) {
    bySource[e.source] = [...(bySource[e.source] || []), ...e.targets];
    for (const t of e.targets) {
      byStep[t] = [...(byStep[t] || []), e.source];
    }
  }
  return { edges, bySource, byStep };
}

// 某前置源变更时，真实受影响的步骤集合（未关联步骤不在其列，草稿保留）。
export function affectedSteps(graph, sourceKey) {
  return graph.bySource[sourceKey] || [];
}

// 某步骤当前依赖的前置源是否全部已有值（恢复条件）。
export function depsSatisfied(graph, stepId, state) {
  const sources = graph.byStep[stepId] || [];
  return sources.every((src) => sourceHasValue(src, state));
}

export function sourceHasValue(src, state) {
  const [kind, rest] = src.split(':');
  const [stepId, id] = rest.split('.');
  if (kind === 'field') return Boolean(state.values[stepId]?.[id]);
  if (kind === 'conclusion') return Boolean(state.conclusions[stepId]?.[id]);
  if (kind === 'attachment') return Boolean(state.attachments[stepId]?.[id]?.name);
  return false;
}
