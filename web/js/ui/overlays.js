// Slide-over attempt timeline and the category-specific handling modal.

import { h, clear, toast } from './dom.js';
import { renderTimeline } from './render.js';

function toastStack() { return document.getElementById('toast-stack'); }

export function openAttemptDrawer(controller, state, taskId) {
  const task = controller.state.tasks[taskId];
  if (!task) return;
  state.openTaskId = taskId;
  const drawer = document.getElementById('attempt-drawer');
  document.getElementById('drawer-scrim').hidden = false;
  drawer.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');
  document.getElementById('drawer-title').textContent = `${task.sampleName} · 每次尝试`;
  document.getElementById('drawer-subtitle').textContent =
    `${task.id} · 共 ${task.attempts.length} 条记录 · 代次 g${task.generation}`;
  renderTimeline(document.getElementById('attempt-timeline'), task);
}

export function closeAttemptDrawer(state) {
  if (state) state.openTaskId = null;
  const drawer = document.getElementById('attempt-drawer');
  drawer?.classList.remove('is-open');
  drawer?.setAttribute('aria-hidden', 'true');
  const scrim = document.getElementById('drawer-scrim');
  if (scrim) scrim.hidden = true;
}

export function closeHandlingModal() {
  const scrim = document.getElementById('handling-scrim');
  if (scrim) scrim.hidden = true;
  const body = document.getElementById('handling-body');
  const foot = document.getElementById('handling-foot');
  if (body) body.innerHTML = '';
  if (foot) foot.innerHTML = '';
}

function handlingForm(action, task) {
  if (action === 'fix_params') {
    return h('div', { class: 'form-grid' }, [
      h('label', { class: 'field full' }, [
        h('span', {}, '关键词 q（不能为空）'),
        h('input', { id: 'handling-q', 'data-testid': 'handling-q', value: task.meta?.q ?? 'retry console', placeholder: '例如：retry console' }),
      ]),
      h('label', { class: 'field' }, [
        h('span', {}, '页码 page（≥1）'),
        h('input', { id: 'handling-page', 'data-testid': 'handling-page', type: 'number', min: '1', step: '1', value: String(task.meta?.page ?? 1) }),
      ]),
    ]);
  }
  if (action === 'inspect_resource') {
    return h('div', { class: 'form-grid' }, [
      h('label', { class: 'field full' }, [
        h('span', {}, '资源 ID（有效样例：res-ok-42）'),
        h('input', { id: 'handling-resource', 'data-testid': 'handling-resource', value: task.meta?.resourceId ?? 'res-ok-42' }),
      ]),
    ]);
  }
  if (action === 'support') {
    return h('div', { class: 'handling-preview' }, [
      `最后错误：${task.lastError?.code || '—'}（HTTP ${task.lastError?.httpStatus || '—'}）`,
      `请求 ID：${task.lastError?.requestId || '—'}`,
      '将模拟提交故障工单，并把工单编号作为元数据随新代次请求发送给 Go 模拟器。',
    ].join('\n'));
  }
  const previews = {
    reauth: '将模拟重新登录，获得凭证：authToken=fresh-token',
    payment: '将模拟绑定尾号 4242 的支付方式：paymentReady=true',
    permission: '将模拟管理员批准权限：permissionGranted=true, scope=audit:read',
    conflict: '将模拟合并冲突并保留双方修改：conflictResolved=true',
  };
  return h('div', { class: 'handling-preview' }, previews[action] || '将应用处理元数据并重新发起。');
}

export function openHandlingModal(controller, state, taskId) {
  const task = controller.state.tasks[taskId];
  if (!task) return;
  if (!task.handling || task.handling.action === 'none') {
    toast(toastStack(), '该任务没有可用的处理入口', 'warn');
    return;
  }
  const action = task.handling.action;
  const sample = controller.sample(task.sampleId);
  const remediation = sample?.remediation;
  const body = document.getElementById('handling-body');
  const foot = document.getElementById('handling-foot');
  clear(body);
  clear(foot);
  document.getElementById('handling-title').textContent = remediation?.title || task.handling.label || '处理入口';

  const illustration = {
    reauth: '🔐', payment: '💳', permission: '🛡️', conflict: '🔀',
    fix_params: '🛠️', inspect_resource: '🔍', support: '🎫',
  }[action] || '🧰';
  body.appendChild(h('div', { class: 'handling-illu' }, illustration));
  body.appendChild(h('p', { class: 'handling-desc', dataset: { testid: 'handling-desc' } },
    remediation?.description || task.handling.label || '完成处理后将以新的尝试代次重新发起请求。'));
  body.appendChild(handlingForm(action, task));
  body.appendChild(h('div', { class: 'handling-preview' },
    `当前最后错误：${task.lastError?.code || '—'}｜类别：${task.category}｜已尝试 ${task.generationAttempts} 次`));

  const cancelBtn = h('button', { class: 'btn btn-ghost', onClick: () => closeHandlingModal() }, '稍后处理');
  const confirmBtn = h('button', {
    class: 'btn btn-primary',
    dataset: { testid: 'handling-confirm' },
    onClick: async () => {
      const form = {};
      if (action === 'fix_params') {
        form.q = document.getElementById('handling-q')?.value || '';
        form.page = document.getElementById('handling-page')?.value || '1';
        if (!form.q.trim()) return toast(toastStack(), '关键词不能为空', 'error');
        if (Number(form.page) < 1) return toast(toastStack(), '页码必须 ≥ 1', 'error');
      } else if (action === 'inspect_resource') {
        form.resourceId = document.getElementById('handling-resource')?.value?.trim() || '';
        if (!form.resourceId) return toast(toastStack(), '资源 ID 不能为空', 'error');
      }
      confirmBtn.disabled = true;
      const result = await controller.applyHandling(taskId, {
        action, form, entryId: 'entry:handling-modal',
      });
      closeHandlingModal();
      if (result?.ok) toast(toastStack(), '处理已应用，已生成新代次尝试记录并重新发起', 'success', 4200);
      else toast(toastStack(), `处理失败：${result?.code || '未知错误'}`, 'error');
    },
  }, ['确认处理并重新发起']);
  foot.appendChild(cancelBtn);
  foot.appendChild(confirmBtn);
  document.getElementById('handling-scrim').hidden = false;
}
