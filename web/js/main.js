// 应用引导：装配状态、依赖图、向导与批量面板。
import { STEP_MAP } from './schema.js';
import { loadState, saveState } from './store.js';
import { initGraph, depsSatisfied } from './graph.js';
import { createWizard } from './form.js';
import { createBatchPanel } from './batch.js';

const state = loadState();
const graph = initGraph();

const toastEl = document.getElementById('toast');
let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
}

function persist() {
  saveState(state);
}

function renderGraph() {
  const el = document.getElementById('graph-body');
  el.innerHTML = '';
  const ul = document.createElement('ul');
  for (const edge of graph.edges) {
    const li = document.createElement('li');
    const names = edge.targets.map((t) => STEP_MAP[t]?.title || t).join('、');
    li.innerHTML = `<span class="src">${edge.source}</span> → ${names}<br><small>${edge.note}</small>`;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

function renderRecovery() {
  const el = document.getElementById('recovery-body');
  el.innerHTML = '';
  const ids = Object.keys(state.recovery);
  if (ids.length === 0) {
    el.innerHTML = '<p class="empty">暂无失效内容。前置变更时，真实受影响步骤的内容会进入此处。</p>';
    return;
  }
  for (const stepId of ids) {
    const snap = state.recovery[stepId];
    const div = document.createElement('div');
    const ok = depsSatisfied(graph, stepId, state);
    div.innerHTML = `<p><strong>${STEP_MAP[stepId]?.title || stepId}</strong>
      <span class="badge ${ok ? 'recoverable' : 'invalidated'}">${ok ? '条件已满足' : '待补齐前置'}</span><br>
      <small>失效源：${snap.invalidatedBy} · ${new Date(snap.at).toLocaleTimeString()}</small></p>`;
    el.appendChild(div);
  }
}

function refreshSide() {
  renderGraph();
  renderRecovery();
}

const wizard = createWizard({ state, graph, persist, toast, refreshSide });
createBatchPanel({ state, persist, toast });

wizard.renderAll();
refreshSide();
