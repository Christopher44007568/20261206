import { escapeHtml, formatTime, taskStatusLabel } from './view-helpers.js';
import { taskProgress, taskPendingIds, activeTask } from './task-core.js';

export const ACTION_LABELS = {
  'mark-review': '标记复核',
  prioritize: '提升优先级',
  'tag-cross-route': '添加跨路由标签',
};

export function actionLabel(action) {
  return ACTION_LABELS[action] ?? action;
}

function renderSelectionBasket(state) {
  if (state.selection.ids.length === 0) {
    return `<div class="empty-state compact"><p>选择篮为空。回到列表勾选稳定记录 ID，或从详情加入选择。</p><a class="btn primary" href="#/list">前往列表</a></div>`;
  }
  return `<ul class="basket-list" data-testid="selection-basket">
    ${state.selection.ids.map((id) => {
      const record = state.catalog[id];
      return `<li data-testid="basket-item-${escapeHtml(id)}">
        <a href="#/records/${encodeURIComponent(id)}?from=batch"><strong>${escapeHtml(record?.title ?? id)}</strong><small>${escapeHtml(id)}</small></a>
        <button type="button" class="btn tiny ghost" data-action="remove-selection" data-id="${escapeHtml(id)}" data-testid="remove-selection-${escapeHtml(id)}" aria-label="从选择集移除 ${escapeHtml(id)}">移除</button>
      </li>`;
    }).join('')}
  </ul>`;
}

function renderTaskResult(task, id) {
  const result = task.results[id];
  if (!result) return `<li class="result-pending"><code>${escapeHtml(id)}</code><span>待处理</span></li>`;
  const operation = result.operation === 'updated' ? '更新已有对象' : result.operation === 'created' ? '创建对象' : escapeHtml(result.operation ?? '完成');
  const outcomeClass = result.outcome === 'failed' ? 'result-failed' : 'result-success';
  return `<li class="${outcomeClass}" data-testid="task-result-${escapeHtml(id)}">
    <a href="#/records/${encodeURIComponent(id)}?from=batch"><code>${escapeHtml(id)}</code></a>
    <span class="result-operation">${operation} · r${escapeHtml(result.revision ?? 0)}</span>
    ${result.error ? `<span class="result-error">${escapeHtml(result.error)}</span>` : ''}
  </li>`;
}

function renderTaskCard(state, task) {
  const progress = taskProgress(task);
  const pending = taskPendingIds(task);
  const active = ['queued', 'running', 'cancel_requested'].includes(task.status);
  const cancelButton = active
    ? `<button type="button" class="btn warning" data-action="cancel-task" data-task-id="${escapeHtml(task.id)}" data-testid="cancel-task-${escapeHtml(task.id)}">取消任务</button>`
    : '';
  const resumeButton = !active && pending.length > 0
    ? `<button type="button" class="btn" data-action="resume-task" data-task-id="${escapeHtml(task.id)}" data-testid="resume-task-${escapeHtml(task.id)}">继续未完成（${pending.length}）</button>`
    : '';
  return `<article class="task-card ${active ? 'task-active' : ''}" data-testid="task-card-${escapeHtml(task.id)}" data-task-id="${escapeHtml(task.id)}">
    <header class="task-card-head">
      <div>
        <h3>${escapeHtml(actionLabel(task.action))}</h3>
        <p><code>${escapeHtml(task.id)}</code> · 创建于 ${escapeHtml(formatTime(task.createdAt))}${task.finishedAt ? ` · 结束 ${escapeHtml(formatTime(task.finishedAt))}` : ''}</p>
      </div>
      <span class="task-status status-${escapeHtml(task.status)}" data-testid="task-status-${escapeHtml(task.id)}">${escapeHtml(taskStatusLabel(task.status))}</span>
    </header>
    <div class="task-progress-line">
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.done}">
        <span class="progress-fill" style="width:${progress.percent}%"></span>
      </div>
      <span data-testid="task-progress-text-${escapeHtml(task.id)}">${progress.done}/${progress.total} 完成${progress.failed ? ` · ${progress.failed} 失败` : ''}</span>
    </div>
    <ul class="task-results" data-testid="task-results-${escapeHtml(task.id)}">
      ${task.targetIds.map((id) => renderTaskResult(task, id)).join('')}
    </ul>
    <footer class="task-actions">
      ${cancelButton}
      ${resumeButton}
      <button type="button" class="btn primary" data-action="rerun-task" data-task-id="${escapeHtml(task.id)}" data-testid="rerun-task-${escapeHtml(task.id)}">再次执行同类动作</button>
      <a class="btn ghost" href="#/compare">查看结果对比</a>
    </footer>
  </article>`;
}

export function renderBatchView(state) {
  const current = activeTask(state);
  const tasks = [...state.tasks].reverse();
  return `
  <section class="route-page batch-page" data-route="batch" data-testid="batch-view">
    <div class="route-heading">
      <div><h1>批量任务工作台</h1><p>任务可取消；重试同一动作时按稳定记录 ID 更新已有结果对象，不会复制对象。</p></div>
      <div class="route-actions"><a class="btn primary" href="#/compare">比较执行结果</a></div>
    </div>

    <div class="batch-grid">
      <section class="panel">
        <h2>当前选择集合</h2>
        <p class="panel-note">集合只保存稳定 ID；清空选择不会删除 Go 台账中的业务记录。</p>
        ${renderSelectionBasket(state)}
      </section>
      <section class="panel">
        <h2>活动任务</h2>
        ${current ? renderTaskCard(state, current) : `<div class="empty-state compact" data-testid="no-active-task"><p>没有运行中的任务。使用底部操作栏选择动作并执行。</p></div>`}
      </section>
    </div>

    <section class="panel task-history">
      <h2>任务历史与幂等结果</h2>
      ${tasks.length ? tasks.map((task) => renderTaskCard(state, task)).join('') : `<div class="empty-state"><p>还没有批量任务。</p></div>`}
    </section>
  </section>`;
}
