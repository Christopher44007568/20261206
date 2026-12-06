// Pure-ish rendering functions for the console. All interaction is wired via
// callback handlers supplied by app.js.

import { CATEGORY_META, categoryLabel, categoryTone } from '../core/categories.js';
import { TASK_STATUS } from '../core/controller.js';
import { h, clear, formatTime, formatClock, statusLabel, prettyJson, escapeHtml } from './dom.js';

export function categoryBadge(category) {
  const tone = categoryTone(category);
  const label = category === 'aborted' ? '已取消' : (CATEGORY_META[category]?.label || category);
  return h('span', { class: `badge badge-${tone}`, 'data-testid': 'category-badge' }, label);
}

export function statusPill(status) {
  const spinning = status === TASK_STATUS.RUNNING || status === TASK_STATUS.QUEUED;
  return h('span', { class: `status-pill status-${status}`, 'data-testid': 'status-pill' }, [
    spinning ? h('span', { class: 'spin', 'aria-hidden': 'true' }) : null,
    statusLabel(status),
  ]);
}

export function renderSamples(container, samples, handlers) {
  clear(container);
  for (const sample of samples) {
    const catMeta = CATEGORY_META[sample.category] || CATEGORY_META.retryable;
    const scriptCodes = sample.script.map((s) => `${s.status}:${s.code}`).join(' → ');
    const card = h('article', {
      class: 'sample-card',
      dataset: { sampleId: sample.id, testid: 'sample-card' },
    }, [
      h('div', { class: 'sample-card-head' }, [
        h('div', {}, [
          h('div', { class: 'sample-name' }, sample.name),
          h('div', { class: 'sample-path' }, `${sample.method} ${sample.path}`),
        ]),
        h('span', { class: `badge badge-${catMeta.tone}` }, catMeta.label),
      ]),
      h('p', { class: 'sample-desc' }, sample.description),
      h('div', { class: 'sample-meta' }, [
        h('span', { class: 'chip', title: '固定脚本序列（按服务端执行次数推进）' }, scriptCodes),
        sample.remediation ? h('span', { class: 'chip', title: '处理入口' }, `处理:${sample.action}`) : null,
      ]),
      h('div', { class: 'sample-card-foot' }, [
        h('div', { class: 'tag-row' }, (sample.tags || []).slice(0, 3).map((t) => h('span', { class: 'tag' }, t))),
        h('button', {
          class: 'btn btn-primary btn-small',
          dataset: { launch: sample.id, testid: 'launch-sample' },
          onClick: () => handlers.launchSample(sample.id, 'entry:sample-library'),
        }, ['发起请求']),
      ]),
    ]);
    container.appendChild(card);
  }
}

function actionButton(label, action, opts = {}) {
  return h('button', {
    class: `btn btn-small ${opts.variant || 'btn-ghost'}`,
    dataset: { action, testid: opts.testid || `action-${action}` },
    disabled: opts.disabled ? true : undefined,
    title: opts.title || '',
    onClick: opts.onClick,
  }, [opts.spinner ? h('span', { class: 'spin', 'aria-hidden': 'true' }) : null, label]);
}

function errorBox(task) {
  const err = task.lastError;
  if (!err) return null;
  const tone = categoryTone(err.category) || 'gray';
  const metaParts = [
    err.httpStatus ? `HTTP ${err.httpStatus}` : null,
    err.requestId ? `requestId ${err.requestId}` : null,
    err.retryAfterMs ? `Retry-After ${err.retryAfterMs}ms` : null,
    err.at ? formatTime(err.at) : null,
  ].filter(Boolean);
  return h('div', { class: `error-box ${tone}`, dataset: { testid: 'last-error' } }, [
    h('div', { class: 'error-code' }, `${err.code || 'ERROR'} · ${categoryLabel(err.category)}`),
    h('div', { class: 'error-msg' }, err.message || '请求失败'),
    metaParts.length ? h('div', { class: 'error-meta' }, metaParts.join(' ｜ ')) : null,
    task.lastLateSummary
      ? h('div', { class: 'late-note' }, `📨 已记录迟到结果：${task.lastLateSummary.code || ''}（${task.lastLateSummary.reason || '迟到送达'}）`)
      : null,
  ]);
}

function taskActions(task, handlers) {
  const buttons = [];
  const click = (action) => () => handlers.taskAction(task.id, action);
  const hasAttempts = task.attempts.length > 0;

  if (task.status === TASK_STATUS.RUNNING || task.status === TASK_STATUS.QUEUED) {
    buttons.push(actionButton('请求中…', 'running-locked', { variant: 'btn-primary', disabled: true, spinner: true }));
    buttons.push(actionButton('取消任务', 'cancel', { variant: 'btn-danger', onClick: click('cancel'), testid: 'action-cancel' }));
  } else if (task.status === TASK_STATUS.WAITING) {
    buttons.push(actionButton('立即重试', 'retry-now', { variant: 'btn-primary', onClick: click('retry-now'), testid: 'action-retry-now' }));
    buttons.push(actionButton('暂停', 'pause-task', { onClick: click('pause-task'), testid: 'action-pause' }));
    buttons.push(actionButton('取消', 'cancel', { variant: 'btn-danger', onClick: click('cancel'), testid: 'action-cancel' }));
  } else if (task.status === TASK_STATUS.PAUSED) {
    buttons.push(actionButton('继续自动', 'resume-task', { variant: 'btn-success', onClick: click('resume-task'), testid: 'action-resume' }));
    buttons.push(actionButton('立即重试', 'retry-now', { variant: 'btn-primary', onClick: click('retry-now'), testid: 'action-retry-now' }));
    buttons.push(actionButton('取消', 'cancel', { variant: 'btn-danger', onClick: click('cancel'), testid: 'action-cancel' }));
  } else if (task.status === TASK_STATUS.CANCELED) {
    buttons.push(actionButton('重新发起（新代次）', 'restart', { variant: 'btn-primary', onClick: click('restart'), testid: 'action-restart' }));
  } else if (task.status === TASK_STATUS.SUCCEEDED) {
    buttons.push(actionButton('再次发起', 'restart', { variant: 'btn-primary', onClick: click('restart'), testid: 'action-restart' }));
  } else {
    // exhausted / needs_user / non_retryable
    if (task.handling && task.handling.action && task.handling.action !== 'none') {
      buttons.push(actionButton(`处理入口：${task.handling.label || task.handling.action}`, 'handle', {
        variant: task.status === TASK_STATUS.EXHAUSTED ? 'btn-warn' : 'btn-primary',
        onClick: click('handle'), testid: 'action-handle',
      }));
    }
    buttons.push(actionButton('强制再试一次', 'retry-now-force', {
      variant: 'btn-ghost', onClick: () => handlers.taskAction(task.id, 'retry-now', { force: true }),
      testid: 'action-retry-force', title: '忽略上限与类别策略，发起一次手动尝试并记录',
    }));
  }

  if (hasAttempts) {
    buttons.push(actionButton(`查看每次尝试 (${task.attempts.length})`, 'view-attempts', {
      onClick: () => handlers.viewAttempts(task.id), testid: 'action-view-attempts',
    }));
  }
  return buttons;
}

export function renderTaskList(container, state, handlers) {
  clear(container);
  const tasks = Object.values(state.tasks).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  if (tasks.length === 0) {
    container.appendChild(h('div', { class: 'empty-state', id: 'task-empty' }, [
      h('div', { class: 'empty-icon' }, '📡'),
      h('p', {}, '从上方样例库发起一个请求，这里会展示分类、尝试次数与控制操作。'),
    ]));
    return;
  }
  for (const task of tasks) {
    const policyCfg = state.config.policy.categories[task.category]
      || state.config.policy.categories.retryable;
    const maxAttempts = policyCfg?.maxAttempts || 1;
    const pct = Math.min(100, Math.round((task.generationAttempts / Math.max(1, maxAttempts)) * 100));
    const countdown = task.status === TASK_STATUS.WAITING && task.waitDeadline
      ? h('span', { class: 'countdown', dataset: { countdown: task.id } },
        `⏳ ${Math.max(0, Math.round((task.waitDeadline - handlers.now()) / 100) / 10).toFixed(1)}s 后自动重试`)
      : null;
    const card = h('article', {
      class: `task-card cat-${task.category || 'gray'}`,
      dataset: { taskId: task.id, testid: 'task-card', status: task.status },
    }, [
      h('div', { class: 'task-top' }, [
        h('div', { class: 'task-title-wrap' }, [
          h('div', { class: 'task-title' }, [
            task.sampleName,
            categoryBadge(task.category),
            statusPill(task.status),
          ]),
          h('div', { class: 'task-id' }, `${task.id} · ${task.sampleId} · 代次 g${task.generation} · 入口 ${task.lastMutation?.entryId || task.attempts[0]?.entryId || '—'}`),
        ]),
        h('div', { class: 'task-badges' }, [
          task.conflictCount > 0
            ? h('button', {
              class: 'conflict-flag', dataset: { testid: 'card-conflict-flag' },
              title: '查看冲突依据',
              onClick: () => handlers.openTab('conflicts'),
            }, [`⚠ 冲突 ${task.conflictCount}`])
            : null,
          task.cancelInfo ? h('span', { class: 'badge badge-gray', title: `${task.cancelInfo.entryId} @ ${task.cancelInfo.at}：${task.cancelInfo.reason}` }, '已留取消依据') : null,
        ]),
      ]),
      h('div', { class: 'task-progress' }, [
        h('span', {}, ['尝试 ', h('span', { class: 'attempt-count', dataset: { testid: 'attempt-count' } }, `${task.generationAttempts}/${maxAttempts}`)]),
        h('div', { class: 'progress-track' }, [
          h('div', { class: `progress-fill ${['succeeded', 'exhausted', 'canceled', 'needs_user', 'non_retryable'].includes(task.status) ? 'is-terminal' : ''}`, style: `width:${pct}%` }),
        ]),
        countdown,
        task.status === TASK_STATUS.WAITING && task.delayBasis
          ? h('span', { class: 'policy-note', title: task.delayBasis }, `策略：${task.delayBasis.replace(/；抖动.*/, '')}`)
          : null,
      ]),
      errorBox(task),
      h('div', { class: 'task-actions' }, taskActions(task, handlers)),
    ]);
    container.appendChild(card);
  }
}

export function renderTimeline(container, task) {
  clear(container);
  if (!task) {
    container.appendChild(h('p', { class: 'policy-note' }, '未选择任务。'));
    return;
  }
  const timeline = h('div', { class: 'timeline', dataset: { testid: 'timeline' } });
  const attempts = [...task.attempts].sort((a, b) => (a.startedAt || '').localeCompare(b.startedAt || ''));
  for (const att of attempts) {
    const cls = att.status === 'success' ? 'success'
      : att.status === 'running' ? 'running'
      : att.status === 'aborted' ? 'aborted'
      : att.status === 'late' ? 'late' : 'error';
    const dotLabel = att.ordinal ? `#${att.ordinal}` : '•';
    const kv = [
      ['状态', att.status],
      ['类别', att.category || '—'],
      ['HTTP', att.httpStatus ?? '—'],
      ['错误码', att.code || '—'],
      ['入口', att.entryId || '—'],
      ['尝试键', att.attemptKey || '—'],
      ['服务端尝试', att.serverAttempt ?? '—'],
      ['请求 ID', att.requestId || '—'],
      ['耗时', att.latencyMs != null ? `${att.latencyMs}ms（客户端记录 ${formatClock(att.durationMs ?? 0)}）` : '—'],
      ['开始', formatTime(att.startedAt)],
      ['结束', formatTime(att.endedAt)],
    ];
    const card = h('div', { class: `attempt-card ${att.late ? 'is-late' : ''}`, dataset: { testid: 'attempt-item', attemptId: att.id } }, [
      h('div', { class: 'attempt-head' }, [
        h('span', { class: 'attempt-seq' }, `第 ${att.ordinal ?? '?'} 次尝试${att.manual ? ' · 手动' : ''}${att.recovered ? ' · 恢复核对' : ''}`),
        h('span', { class: 'attempt-time' }, formatTime(att.startedAt)),
      ]),
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, [
        att.late ? h('span', { class: 'late-tag' }, '📨 迟到结果') : null,
        att.preservedByRollback ? h('span', { class: 'rollback-tag' }, '✓ 回滚保留') : null,
        att.duplicate ? h('span', { class: 'late-tag', style: 'background:var(--gray-soft);color:var(--gray);border-color:var(--border)' }, '幂等重放') : null,
        att.remediated ? h('span', { class: 'rollback-tag' }, '处理后成功') : null,
      ]),
      att.message ? h('div', { style: 'font-size:12.5px;color:var(--text-soft)' }, att.message) : null,
      h('dl', { class: 'attempt-kv' }, kv.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])),
      att.fields && Object.keys(att.fields).length
        ? h('div', {}, [h('div', { class: 'policy-note' }, '字段错误：'), h('div', { class: 'conflict-grid' }, prettyJson(att.fields))])
        : null,
      att.data ? h('details', { class: 'meta-details' }, [
        h('summary', {}, '查看响应数据'),
        h('pre', { class: 'conflict-grid', style: 'margin-top:6px;max-height:220px;overflow:auto' }, prettyJson(att.data)),
      ]) : null,
      att.metadata ? h('details', { class: 'meta-details' }, [
        h('summary', {}, '查看保留的元数据'),
        h('pre', { class: 'conflict-grid', style: 'margin-top:6px;max-height:220px;overflow:auto' }, prettyJson(att.metadata)),
      ]) : null,
    ]);
    timeline.appendChild(h('div', { class: `attempt-item ${cls}` }, [
      h('span', { class: 'attempt-dot' }, dotLabel),
      card,
    ]));
  }
  container.appendChild(timeline);
}

export { escapeHtml };
