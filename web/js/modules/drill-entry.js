// Real lazy ES module imported by the pipeline for drill-a / drill-b.
// It is a genuine module chunk: the browser fetches and evaluates it on each
// rebuilt cycle (cache-busted by the cycle token).
export const entryKind = 'drill-entry';
export const entryVersion = 'v3';

export const DRILL_PARAGRAPH_HINT = [
  '该模块由路由延迟加载管线通过动态 import() 求值。',
  '控制器只重建失败模块，外壳表单与对照模块保持不变。',
];

// Optional pipeline hook: enrich the server content before rendering.
export function decorate(content, context = {}) {
  return {
    ...content,
    entryKind,
    entryVersion,
    decoratedAt: new Date().toISOString(),
    cycleToken: context.cycleToken || '',
  };
}
