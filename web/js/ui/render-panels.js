// Rendering for the right-rail panels: policy editor, version checkpoints,
// conflict basis audit and the Go request log.

import { CATEGORY_META } from '../core/categories.js';
import { BACKOFF } from '../core/policy.js';
import { h, clear, formatTime, prettyJson } from './dom.js';

const CATEGORY_ORDER = ['retryable', 'needs_user', 'non_retryable'];

export function renderPolicyEditor(root, policy) {
  clear(root);
  const global = h('div', { class: 'policy-global' }, [
    numberField('timingScale', '时间缩放（本地测试用，0.05=快）', policy.timingScale, 0, 10, 0.05),
    h('label', { class: 'field checkbox-row' }, [
      h('input', { type: 'checkbox', dataset: { policyField: 'respectRetryAfter' }, checked: policy.respectRetryAfter ? true : undefined }),
      h('span', {}, '尊重服务端 Retry-After'),
    ]),
  ]);
  root.appendChild(global);
  root.appendChild(h('p', { class: 'policy-note', style: 'grid-column:1/-1' }, '策略同时按错误类别与“已失败次数”选择退避档位；暂停期间不会发起新的自动请求。'));

  for (const category of CATEGORY_ORDER) {
    const cfg = policy.categories[category];
    const meta = CATEGORY_META[category];
    const group = h('div', { class: 'policy-group', dataset: { category } }, [
      h('div', { class: 'policy-group-head' }, [
        h('span', { class: `badge badge-${meta.tone}` }, meta.label),
        h('label', { class: 'field checkbox-row', style: 'margin:0' }, [
          h('input', { type: 'checkbox', dataset: { policyCat: category, policyKey: 'enabled' }, checked: cfg.enabled ? true : undefined }),
          h('span', { style: 'font-size:12px' }, '启用自动重试'),
        ]),
      ]),
      h('div', { class: 'policy-grid' }, [
        numberField('maxAttempts', '最大尝试次数（含首次）', cfg.maxAttempts, 1, 20, 1, { cat: category, key: 'maxAttempts' }),
        selectField('backoff', '退避方式', cfg.backoff, Object.values(BACKOFF), { cat: category, key: 'backoff' }),
        numberField('baseDelayMs', '基础延迟 ms', cfg.baseDelayMs, 0, 60000, 50, { cat: category, key: 'baseDelayMs' }),
        numberField('multiplier', '指数倍率', cfg.multiplier, 1, 8, 0.5, { cat: category, key: 'multiplier' }),
        numberField('maxDelayMs', '最大延迟 ms', cfg.maxDelayMs, 0, 120000, 500, { cat: category, key: 'maxDelayMs' }),
        numberField('jitterRatio', '抖动比例 0-1', cfg.jitterRatio, 0, 1, 0.05, { cat: category, key: 'jitterRatio' }),
      ]),
    ]);
    if (category === 'retryable' && Array.isArray(cfg.steps)) {
      const stepsWrap = h('div', { style: 'padding:0 12px 12px;display:flex;flex-direction:column;gap:6px' });
      stepsWrap.appendChild(h('div', { class: 'policy-note' }, '按尝试次数档位（afterFailures = 已失败次数）：'));
      cfg.steps.forEach((step, idx) => {
        stepsWrap.appendChild(h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px' }, [
          h('label', { class: 'field' }, [
            h('span', {}, `第 ${idx + 1} 档 · 失败次数 ≥`),
            h('input', { type: 'number', min: '1', step: '1', value: String(step.afterFailures), dataset: { stepIdx: idx, stepKey: 'afterFailures' } }),
          ]),
          h('label', { class: 'field' }, [
            h('span', {}, '延迟 ms'),
            h('input', { type: 'number', min: '0', step: '50', value: String(step.delayMs), dataset: { stepIdx: idx, stepKey: 'delayMs' } }),
          ]),
        ]));
      });
      group.appendChild(stepsWrap);
    }
    root.appendChild(group);
  }
}

function numberField(name, label, value, min, max, step, ds = {}) {
  return h('label', { class: 'field' }, [
    h('span', {}, label),
    h('input', {
      type: 'number', name, value: String(value), min: String(min), max: String(max), step: String(step),
      dataset: ds,
    }),
  ]);
}

function selectField(name, label, value, options, ds = {}) {
  return h('label', { class: 'field' }, [
    h('span', {}, label),
    h('select', { name, dataset: ds }, options.map((opt) => h('option', { value: opt, selected: opt === value ? true : undefined }, opt))),
  ]);
}

/** Collect the policy form into a partial accepted by mergePolicy. */
export function readPolicyDraft(root) {
  const num = (el) => Number(el?.value);
  const timing = root.querySelector('[data-policy-field="timingScale"]');
  const respect = root.querySelector('[data-policy-field="respectRetryAfter"]');
  const partial = {
    timingScale: Number(timing?.value ?? 1),
    respectRetryAfter: !!respect?.checked,
    categories: {},
  };
  for (const category of CATEGORY_ORDER) {
    const group = root.querySelector(`.policy-group[data-category="${category}"]`);
    if (!group) continue;
    const cat = {};
    group.querySelectorAll('[data-policy-cat]').forEach((el) => {
      const key = el.dataset.policyKey;
      if (el.type === 'checkbox') cat[key] = el.checked;
      else if (el.tagName === 'SELECT') cat[key] = el.value;
      else cat[key] = Number(el.value);
    });
    const steps = [];
    group.querySelectorAll('[data-step-idx]').forEach((el) => {
      const idx = Number(el.dataset.stepIdx);
      steps[idx] = steps[idx] || {};
      steps[idx][el.dataset.stepKey] = Number(el.value);
    });
    const validSteps = steps.filter(Boolean).filter((s) => Number.isFinite(s.afterFailures) && Number.isFinite(s.delayMs));
    if (validSteps.length) cat.steps = validSteps;
    partial.categories[category] = cat;
  }
  return partial;
}

export function renderVersionPanel(root, controller, handlers) {
  clear(root);
  const store = controller.store;
  const checkpoints = store.listCheckpoints();
  const taskOptions = Object.values(controller.state.tasks);

  root.appendChild(h('div', { class: 'version-card' }, [
    h('div', { class: 'version-row' }, [
      h('span', {}, ['当前全局版本 ', h('b', { class: 'version-mono' }, `seq=${store.seq}`)]),
      h('span', { class: 'version-mono' }, `检查点 ${checkpoints.length}`),
    ]),
    h('p', { class: 'policy-note' }, '回滚会恢复检查点时刻的控制状态（暂停/策略等），但检查点之后到达的尝试结果、冲突依据等数据会按版本保留并重新合并。'),
    h('div', { style: 'display:flex;gap:8px' }, [
      h('input', { id: 'cp-label-input', class: 'field-input', placeholder: '检查点标签，如：回滚前基线', value: '基线检查点', style: 'flex:1;padding:7px 9px;border:1px solid var(--border-strong);border-radius:8px;font-size:12.5px' }),
      h('button', { class: 'btn btn-small btn-primary', dataset: { testid: 'create-checkpoint' }, onClick: () => handlers.createCheckpoint() }, '创建检查点'),
    ]),
  ]));

  root.appendChild(h('div', { class: 'version-card' }, [
    h('div', { class: 'version-row' }, [h('b', {}, '迟到结果注入实验室')]),
    h('p', { class: 'policy-note' }, '推荐顺序：① 创建检查点 → ② 注入迟到结果（seq 更新）→ ③ 对检查点回滚；迟到记录应仍在时间线中并标记“回滚保留”。'),
    h('label', { class: 'field' }, [
      h('span', {}, '选择任务'),
      h('select', { id: 'lab-task-select', style: 'padding:7px 9px;border:1px solid var(--border-strong);border-radius:8px;font-size:12.5px' },
        taskOptions.length ? taskOptions.map((t) => h('option', { value: t.id }, `${t.sampleName} · ${t.status}`))
          : [h('option', { value: '' }, '（先发起一个任务）')]),
    ]),
    h('div', { class: 'lab-actions' }, [
      h('button', { class: 'btn btn-small btn-warn', dataset: { testid: 'inject-late' }, onClick: () => handlers.injectLate() }, '📨 注入迟到结果'),
      h('button', { class: 'btn btn-small btn-ghost', dataset: { testid: 'rollback-latest' }, onClick: () => handlers.rollbackLatest() }, '↩ 回滚最新检查点'),
    ]),
  ]));

  if (store.lastRollback) {
    const r = store.lastRollback;
    root.appendChild(h('div', { class: 'rollback-report', dataset: { testid: 'rollback-report' } }, [
      h('b', {}, `回滚报告 → ${r.checkpointLabel}（cp seq=${r.checkpointSeq}）`),
      h('span', {}, `保留比检查点更新的数据 ${r.preserved.length} 条；撤销控制事件 ${r.dropped.length} 条。`),
      r.preserved.length ? h('ul', {}, r.preserved.map((p) => h('li', { class: 'version-mono' }, `seq=${p.seq} ${p.summary}`))) : null,
    ]));
  }

  if (checkpoints.length === 0) {
    root.appendChild(h('p', { class: 'policy-note' }, '尚无检查点。'));
  }
  for (const cp of [...checkpoints].reverse()) {
    root.appendChild(h('div', { class: 'checkpoint-item', dataset: { testid: 'checkpoint-item', checkpointId: cp.id } }, [
      h('div', { class: 'cp-head' }, [
        h('span', { class: 'cp-label' }, cp.label),
        h('button', { class: 'btn btn-small btn-danger', dataset: { testid: 'rollback-checkpoint' }, onClick: () => handlers.rollbackCheckpoint(cp.id) }, '回滚到此点'),
      ]),
      h('div', { class: 'cp-meta' }, `${cp.id} · seq=${cp.seq} · ${formatTime(cp.at)} · 其后事件 ${cp.newerEventCount}`),
    ]));
  }
}

export function renderConflicts(root, conflicts, handlers) {
  clear(root);
  const tasks = handlers ? Object.values(handlers.controller.state.tasks) : [];
  root.appendChild(h('div', { class: 'version-card' }, [
    h('div', { class: 'version-row' }, [h('b', {}, '跨入口修改冲突模拟')]),
    h('p', { class: 'policy-note' }, '用户取消任务后，若其他入口基于旧视图修改同一任务，控制模块拒绝写入并记录完整冲突依据。'),
    h('label', { class: 'field' }, [
      h('span', {}, '目标任务'),
      h('select', { id: 'conflict-task-select', style: 'padding:7px 9px;border:1px solid var(--border-strong);border-radius:8px;font-size:12.5px' },
        tasks.length ? tasks.map((t) => h('option', { value: t.id }, `${t.sampleName} · ${t.status}${t.cancelInfo ? ' · 已取消' : ''}`))
          : [h('option', { value: '' }, '（先发起并取消一个任务）')]),
    ]),
    h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px' }, [
      h('label', { class: 'field' }, [
        h('span', {}, '来向动作'),
        h('select', { id: 'conflict-action-select', style: 'padding:7px 9px;border:1px solid var(--border-strong);border-radius:8px;font-size:12.5px' }, [
          h('option', { value: 'retry-now' }, 'retry-now 立即重试'),
          h('option', { value: 'pause-task' }, 'pause-task 暂停'),
          h('option', { value: 'resume-task' }, 'resume-task 继续'),
        ]),
      ]),
      h('label', { class: 'field' }, [
        h('span', {}, '来向入口'),
        h('select', { id: 'conflict-entry-select', style: 'padding:7px 9px;border:1px solid var(--border-strong);border-radius:8px;font-size:12.5px' }, [
          h('option', { value: 'entry:other-tab' }, 'entry:other-tab 第二标签页'),
          h('option', { value: 'entry:external-api' }, 'entry:external-api 外部 API'),
          h('option', { value: 'entry:keyboard' }, 'entry:keyboard 快捷键'),
        ]),
      ]),
    ]),
    h('button', {
      class: 'btn btn-small btn-danger btn-block', dataset: { testid: 'simulate-conflict' },
      onClick: () => handlers.simulateConflict(),
    }, '记录一次跨入口冲突依据'),
  ]));

  if (conflicts.length === 0) {
    root.appendChild(h('div', { class: 'empty-state', style: 'padding:24px 12px' }, [
      h('div', { class: 'empty-icon' }, '🧾'),
      h('p', {}, '暂无冲突记录。取消任务后，用上方模拟或在第二标签页操作即可产生冲突依据。'),
    ]));
    return;
  }
  for (const record of conflicts) {
    root.appendChild(h('article', { class: 'conflict-item', dataset: { testid: 'conflict-item', conflictId: record.id, kind: record.kind } }, [
      h('div', { class: 'conflict-head' }, [
        h('span', { class: 'conflict-kind' }, record.kind === 'canceled-mutation' ? '取消后跨入口修改' : '乐观版本冲突'),
        h('span', { class: 'conflict-time' }, formatTime(record.at)),
      ]),
      h('div', { class: 'conflict-basis-text', dataset: { testid: 'conflict-basis-text' } }, record.basisText),
      h('ul', { class: 'conflict-basis-list' }, (record.basis || []).map((line) => h('li', {}, line))),
      h('details', { class: 'meta-details' }, [
        h('summary', {}, '结构化冲突依据（incoming / current）'),
        h('pre', { class: 'conflict-grid', style: 'margin-top:6px' }, prettyJson({ incoming: record.incoming, current: record.current, resolution: record.resolution })),
      ]),
      h('div', { class: 'conflict-res' }, `处置：${record.resolutionNote}`),
    ]));
  }
}

export function renderRequestLog(root, entries) {
  clear(root);
  if (!entries.length) {
    root.appendChild(h('p', { class: 'policy-note' }, '模拟器暂无请求记录。'));
    return;
  }
  const reversed = [...entries].reverse();
  for (const entry of reversed) {
    const statusClass = entry.clientAborted ? 'abort'
      : entry.httpStatus < 400 ? 's2xx'
      : entry.httpStatus < 500 ? 's4xx' : 's5xx';
    root.appendChild(h('div', { class: 'log-entry', dataset: { testid: 'log-entry', seq: entry.seq } }, [
      h('div', { class: 'log-line1' }, [
        h('span', { class: 'log-seq' }, `#${entry.seq}`),
        h('span', { class: `log-status ${statusClass}` }, entry.clientAborted ? 'ABORT' : String(entry.httpStatus)),
        h('span', { style: 'font-weight:700' }, entry.sampleId),
        h('span', { class: 'chip' }, entry.code),
        entry.duplicate ? h('span', { class: 'log-flag' }, '幂等重复命中') : null,
        entry.clientAborted ? h('span', { class: 'log-flag', style: 'background:var(--gray-soft);color:var(--gray)' }, '客户端取消') : null,
        entry.remediated ? h('span', { class: 'log-flag' }, '处理放行') : null,
      ]),
      h('div', { class: 'log-key' }, `run=${entry.runKey} attempt=${entry.attemptKey} serverAttempt=${entry.serverAttempt} entry=${entry.entryId || '—'} latency=${entry.latencyMs}ms`),
    ]));
  }
}
