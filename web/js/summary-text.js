// 分页结果摘要文案器（纯函数，无 DOM / 无定时器）。
// 把“当前页码、筛选命中数、已选数量、当前焦点记录”合并成一句
// 适合屏幕阅读器朗读的中文摘要，并严格区分三种结局：
//   ok     —— 正常结果，播报完整合并摘要；
//   empty  —— 空结果，使用独立的“空结果”措辞；
//   error  —— 翻页/加载失败，使用“翻页失败”措辞并保留原页信息。

export const TONE = Object.freeze({
  POLITE: "polite",
  ASSERTIVE: "assertive",
});

export function cleanText(value) {
  return String(value ?? "").trim();
}

// filterDescription 返回可读的筛选条件描述，例如“关键词“可访问性”、分类“研究报告””。
export function filterDescription(state) {
  const parts = [];
  const keyword = cleanText(state.q);
  const category = cleanText(state.category);
  if (keyword) parts.push(`关键词“${keyword}”`);
  if (category) parts.push(`分类“${category}”`);
  return parts.join("、");
}

function filterClause(state) {
  const description = filterDescription(state);
  return description ? `（筛选：${description}）` : "";
}

function pageClause(state) {
  const page = Number(state.page) > 0 ? Number(state.page) : 1;
  const totalPages = Number(state.totalPages) || 0;
  const pageSize = Number(state.pageSize) > 0 ? Number(state.pageSize) : 10;
  if (totalPages > 0) {
    return `第 ${page} 页，共 ${totalPages} 页，每页 ${pageSize} 条`;
  }
  return `第 ${page} 页，每页 ${pageSize} 条`;
}

function selectedClause(state) {
  return `已选 ${Number(state.selectedCount) || 0} 项`;
}

function focusClause(state) {
  const focus = state.focus;
  if (!focus || !focus.id) {
    return "当前焦点记录：无";
  }
  const rawTitle = cleanText(focus.title) || focus.id;
  // 样例中部分标题自身已带《》，避免双重书名号。
  const title = /^《[^]*》$/.test(rawTitle) ? rawTitle : `《${rawTitle}》`;
  return `当前焦点记录：${title}（${focus.id}）`;
}

function ending(parts) {
  return parts.join("；") + "。";
}

// buildSummary 生成稳定的正常结果合并摘要。
export function buildSummary(state) {
  return ending([
    "分页结果摘要：" + pageClause(state),
    `筛选命中 ${Number(state.total) || 0} 条${filterClause(state)}`,
    selectedClause(state),
    focusClause(state),
  ]);
}

// buildEmptySummary 生成空结果专属说明，绝不与失败文案混用。
export function buildEmptySummary(state) {
  const pageSize = Number(state.pageSize) > 0 ? Number(state.pageSize) : 10;
  const description = filterDescription(state);
  const scope = description
    ? `按${description}筛选没有匹配的记录`
    : "当前列表没有任何记录";
  return ending([
    `分页结果摘要：空结果。${scope}，命中 0 条`,
    `当前第 ${Number(state.page) > 0 ? Number(state.page) : 1} 页（每页 ${pageSize} 条）`,
    selectedClause(state),
    "无当前焦点记录",
  ]);
}

// buildErrorSummary 生成失败摘要：明确失败页码，同时复述被保留的原页状态。
export function buildErrorSummary(state, errorContext = {}) {
  const requestedPage = Number(errorContext.requestedPage ?? state.page) || 1;
  const message = cleanText(errorContext.message) || "服务暂时不可用";
  const retainedPage = Number(state.page) > 0 ? Number(state.page) : 1;
  const hasLastGood =
    (Number(state.total) || 0) > 0 ||
    (Array.isArray(state.items) && state.items.length > 0) ||
    Boolean(state.focus && state.focus.id);

  const head = hasLastGood
    ? `分页结果摘要：翻页失败。无法加载第 ${requestedPage} 页：${message}；已保留在第 ${retainedPage} 页，列表内容与已选数量未更改`
    : `分页结果摘要：加载失败。无法加载第 ${requestedPage} 页：${message}；尚未取得列表结果，仍停留在第 ${retainedPage} 页`;

  const merged = hasLastGood
    ? [
        pageClause(state),
        `筛选命中 ${Number(state.total) || 0} 条${filterClause(state)}`,
        selectedClause(state),
        focusClause(state),
      ]
    : [selectedClause(state), focusClause(state)];

  return head + "；" + ending(merged);
}

// buildAnnouncement 是会话层唯一的文案分派入口。
// 返回 { tone, kind, text }；tone 决定进入 polite 还是 assertive 直播区。
export function buildAnnouncement(state, errorContext = null) {
  if (state.status === "empty") {
    return { tone: TONE.POLITE, kind: "empty", text: buildEmptySummary(state) };
  }
  if (state.status === "error") {
    return {
      tone: TONE.ASSERTIVE,
      kind: "error",
      text: buildErrorSummary(state, errorContext || state.error || {}),
    };
  }
  return { tone: TONE.POLITE, kind: "ok", text: buildSummary(state) };
}
