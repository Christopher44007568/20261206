import { escapeHtml, formatTime, DIFF_TYPE_LABELS } from './view-helpers.js';
import { compareRuns } from './task-core.js';
import { actionLabel } from './batch-view.js';

function runOptions(runs, selectedId) {
  if (!runs.length) return '<option value="">暂无执行结果</option>';
  return runs.map((run) => `<option value="${escapeHtml(run.id)}" ${run.id === selectedId ? 'selected' : ''}>${escapeHtml(actionLabel(run.action))} · ${escapeHtml(formatTime(run.finishedAt))} · ${run.items.length} 项</option>`).join('');
}

function sourceHref(diff, baseId, targetId) {
  const route = diff.sourceRoute.startsWith('#') ? diff.sourceRoute : `#/records/${encodeURIComponent(diff.recordId)}`;
  const separator = route.includes('?') ? '&' : '?';
  return `${route}${separator}from=compare&base=${encodeURIComponent(baseId ?? '')}&target=${encodeURIComponent(targetId ?? '')}`;
}

function renderDiff(diff, baseId, targetId) {
  const before = diff.base ? `r${diff.base.revision} · ${diff.base.operation} · ${diff.base.outcome}${diff.base.valueSignature ? ` · ${escapeHtml(diff.base.valueSignature)}` : ''}` : '不存在';
  const after = diff.target ? `r${diff.target.revision} · ${diff.target.operation} · ${diff.target.outcome}${diff.target.valueSignature ? ` · ${escapeHtml(diff.target.valueSignature)}` : ''}` : '不存在';
  return `<article class="diff-row diff-${escapeHtml(diff.type)}" data-testid="diff-row-${escapeHtml(diff.key)}" data-diff-id="${escapeHtml(diff.recordId)}">
    <header class="diff-head">
      <span class="diff-badge">${escapeHtml(DIFF_TYPE_LABELS[diff.type] ?? diff.type)}</span>
      <div><h3>${escapeHtml(diff.title)}</h3><code data-testid="diff-record-${escapeHtml(diff.recordId)}">${escapeHtml(diff.recordId)}</code></div>
      <a class="btn primary tiny" href="${escapeHtml(sourceHref(diff, baseId, targetId))}" data-testid="diff-source-${escapeHtml(diff.recordId)}">回到差异源</a>
    </header>
    <ul class="diff-reasons">${diff.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>
    <div class="diff-values">
      <div class="diff-value before"><span>较早结果</span><code>${before}</code></div>
      <div class="diff-arrow" aria-hidden="true">→</div>
      <div class="diff-value after"><span>较新结果</span><code>${after}</code></div>
    </div>
  </article>`;
}

export function renderCompareView(state) {
  const runs = state.runs;
  let baseRun = runs.find((run) => run.id === state.compare.baseRunId) ?? null;
  let targetRun = runs.find((run) => run.id === state.compare.targetRunId) ?? null;
  if (!baseRun || !targetRun) {
    targetRun = runs[runs.length - 1] ?? null;
    baseRun = runs.length >= 2 ? runs[runs.length - 2] : null;
  }
  const pairReady = Boolean(baseRun && targetRun && baseRun.id !== targetRun.id);
  const comparison = pairReady ? compareRuns(baseRun, targetRun) : { summary: { added: 0, removed: 0, changed: 0, unchanged: 0 }, diffs: [] };

  return `
  <section class="route-page compare-page" data-route="compare" data-testid="compare-view">
    <div class="route-heading">
      <div><h1>批量结果对比与差异源</h1><p>重复执行同类动作后比较两次结果；每个差异都保留稳定记录 ID，并可回到对应详情来源。</p></div>
      <div class="route-actions"><a class="btn primary" href="#/list">回到列表</a></div>
    </div>

    <form class="compare-controls" data-testid="compare-controls">
      <label><span>较早运行 A</span><select data-compare="baseRunId" data-testid="compare-base">${runOptions(runs, baseRun?.id)}</select></label>
      <span class="compare-vs">对比</span>
      <label><span>较新运行 B</span><select data-compare="targetRunId" data-testid="compare-target">${runOptions(runs, targetRun?.id)}</select></label>
      <a class="btn" href="#/batch">执行同类动作</a>
    </form>

    ${!pairReady ? `<div class="empty-state" data-testid="compare-empty">
      <h3>需要至少两次执行结果</h3>
      <p>在列表选择记录后执行批量动作，可取消后再次执行；系统会更新已有对象并生成可比较的运行快照。</p>
      <a class="btn primary" href="#/list">选择记录</a>
    </div>` : `
    <div class="compare-summary" data-testid="compare-summary">
      <span class="summary-card changed"><strong>${comparison.summary.changed}</strong><span>更新差异</span></span>
      <span class="summary-card added"><strong>${comparison.summary.added}</strong><span>新增源</span></span>
      <span class="summary-card removed"><strong>${comparison.summary.removed}</strong><span>缺失源</span></span>
      <span class="summary-card unchanged"><strong>${comparison.summary.unchanged}</strong><span>一致</span></span>
    </div>
    <div class="diff-list" data-testid="diff-list">
      ${comparison.diffs.length ? comparison.diffs.map((diff) => renderDiff(diff, baseRun.id, targetRun.id)).join('') : `<div class="empty-state"><h3>两次结果完全一致</h3><p>稳定对象未产生新的差异；重复动作仍按更新语义写入同一对象。</p></div>`}
    </div>`}
  </section>`;
}
