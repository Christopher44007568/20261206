import { EventBus } from './event-bus.js';
import { OptimisticStore } from './store.js';
import { fetchItems, setFaultMode } from './api.js';
import { State, StateLabel } from './state-machine.js';

const bus = new EventBus();
const store = new OptimisticStore(bus);

const els = {
  items: document.querySelector('#items'),
  operations: document.querySelector('#operations'),
  emptyHint: document.querySelector('#empty-hint'),
  channelCount: document.querySelector('#channel-count'),
  listenerCount: document.querySelector('#listener-count'),
  faultControls: document.querySelector('#fault-controls'),
};

store.onChange = render;

function badge(state, reconciling) {
  const label = state === State.ROLLING_BACK && reconciling
    ? '回滚中·重新核对'
    : StateLabel[state];
  const pulse = state === State.PENDING || state === State.ROLLING_BACK ? ' pulse' : '';
  return `<span class="badge ${state}${pulse}">${label}</span>`;
}

function renderItems() {
  els.items.innerHTML = '';
  for (const item of store.items.values()) {
    const view = store.displayItem(item.id);
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <h3>${item.name}</h3>
      <div class="item-values">
        <span>展示值<b>${view.displayValue}</b></span>
        <span>服务端值<b>${item.value}</b></span>
        <span>版本<b>v${item.version}</b></span>
      </div>
      <div class="item-actions">
        <button data-act="add" data-id="${item.id}">+1 乐观更新</button>
        <button data-act="sub" data-id="${item.id}">-1 乐观更新</button>
        <button data-act="burst" data-id="${item.id}">连发 5 次 +1</button>
      </div>`;
    els.items.appendChild(card);
  }
}

function opActions(op) {
  if (op.state === State.PENDING) {
    return `<button data-op="undo" data-rid="${op.requestId}">撤销</button>`;
  }
  if (op.state === State.CONFLICT) {
    return `
      <button data-op="retry" data-rid="${op.requestId}">按服务器版本重试</button>
      <button data-op="discard" data-rid="${op.requestId}">放弃本地更改</button>`;
  }
  return '';
}

function renderOperations() {
  const ops = store.orderedOperations();
  els.emptyHint.style.display = ops.length ? 'none' : 'block';
  els.operations.innerHTML = '';
  for (const op of ops) {
    const item = store.items.get(op.itemId);
    const card = document.createElement('div');
    card.className = 'op-card';
    const sign = op.delta >= 0 ? `+${op.delta}` : `${op.delta}`;
    card.innerHTML = `
      ${badge(op.state, op.fsm.reconciling)}
      <div class="op-info">
        <div>${item?.name || op.itemId}：本地增量 ${sign}（基准版本 v${op.baseVersion}）</div>
        <div class="rid">请求身份：${op.requestId}</div>
        ${op.lastError ? `<div class="error">${op.lastError}</div>` : ''}
      </div>
      <div class="op-actions">${opActions(op)}</div>`;
    els.operations.appendChild(card);
  }
}

function render() {
  renderItems();
  renderOperations();
  els.channelCount.textContent = bus.activeChannelCount();
  els.listenerCount.textContent = bus.activeListenerCount();
}

function handleItemClick(event) {
  const btn = event.target.closest('button[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  if (act === 'add') store.start(id, 1);
  if (act === 'sub') store.start(id, -1);
  if (act === 'burst') {
    // 快速叠加：每条都是独立事务，单条失败不影响其他成功结果。
    for (let i = 0; i < 5; i += 1) store.start(id, 1);
  }
}

function handleOpClick(event) {
  const btn = event.target.closest('button[data-op]');
  if (!btn) return;
  const { op, rid } = btn.dataset;
  if (op === 'undo') store.undo(rid);
  if (op === 'retry') store.resolve(rid, 'retry');
  if (op === 'discard') store.resolve(rid, 'discard');
}

async function boot() {
  const items = await fetchItems();
  await store.rehydrate(items);
  render();
}

els.items.addEventListener('click', handleItemClick);
els.operations.addEventListener('click', handleOpClick);

els.faultControls.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-mode]');
  if (!btn) return;
  els.faultControls.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  await setFaultMode(btn.dataset.mode);
});

document.querySelector('#reload-btn').addEventListener('click', () => window.location.reload());
document.querySelector('#clear-btn').addEventListener('click', () => {
  store.clearPersisted();
  window.location.reload();
});

boot().catch((err) => {
  els.emptyHint.textContent = `初始化失败：${err.message}`;
});
