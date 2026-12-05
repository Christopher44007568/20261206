import { createElement, formatTime, itemStateLabel, shortId, statusLabel } from './dom-helpers.js';

export function renderTimelineList(root, snapshot) {
  const list = root.querySelector('#timeline-list');
  if (!list) return;
  const filter = snapshot.render.timelineFilter ?? 'all';
  const nodes = snapshot.nodes.filter((node) => {
    if (filter === 'branch') return node.parentId && node.branchId !== snapshot.nodes.find((item) => item.id === node.parentId)?.branchId;
    if (filter === 'actions') return node.actionType !== 'init';
    return true;
  });

  list.replaceChildren();
  if (nodes.length === 0) {
    list.append(createElement('li', 'timeline-empty', '没有符合筛选条件的节点。'));
    return;
  }

  for (const node of [...nodes].reverse()) {
    list.append(createTimelineItem(root, snapshot, node));
  }
}

function createTimelineItem(root, snapshot, node) {
  const item = createElement('li', 'timeline-item');
  item.dataset.nodeId = node.id;
  if (snapshot.currentNodeId === node.id) item.classList.add('is-current');

  const header = createElement('div', 'timeline-item-header');
  const seq = createElement('span', 'node-seq', `#${String(node.seq).padStart(3, '0')}`);
  const title = createElement('strong', 'node-title', node.title);
  const status = createElement('span', `badge badge-${node.business.stageStatus}`, statusLabel(node.business.stageStatus));
  header.append(seq, title, status);

  const meta = createElement('div', 'timeline-meta');
  meta.append(
    createElement('span', 'meta-item', formatTime(node.createdAt)),
    createElement('span', 'meta-item', `操作：${node.label}`),
    createElement('span', 'meta-item', `版本：${node.externalVersion}`),
    createElement('span', 'meta-item', `分支：${shortId(node.branchId)}`),
    createElement('span', 'meta-item', `父节点：${node.parentId ? shortId(node.parentId) : '根'}`),
  );

  const render = createElement('details', 'render-details');
  const summary = createElement('summary', 'render-summary', `渲染结果 ${node.renderResult.viewSignature}`);
  const body = createElement('div', 'render-body');
  body.append(createElement('p', 'render-summary-text', node.renderResult.summary));
  const stateGrid = createElement('div', 'state-grid');
  stateGrid.append(
    createStateLine('业务状态', `${node.business.stageStatus} / ${node.business.externalVersion}`),
    createStateLine('渲染状态', `${node.render.activeTab} / 筛选=${node.render.timelineFilter}`),
    createStateLine('草稿', node.render.draft?.title ?? '—'),
    createStateLine('确认', node.business.confirmation?.confirmationId ?? '无'),
  );
  body.append(stateGrid);
  render.append(summary, body);

  const actions = createElement('div', 'timeline-actions');
  const restore = createElement('button', 'btn btn-primary btn-small', snapshot.currentNodeId === node.id ? '当前节点' : '恢复此节点');
  restore.type = 'button';
  restore.dataset.action = 'restore-node';
  restore.dataset.nodeId = node.id;
  if (snapshot.currentNodeId === node.id) restore.disabled = true;
  const locate = createElement('button', 'btn btn-ghost btn-small', '查看快照');
  locate.type = 'button';
  locate.dataset.action = 'locate-node';
  locate.dataset.nodeId = node.id;
  actions.append(restore, locate);

  item.append(header, meta, render, actions);
  return item;
}

function createStateLine(label, value) {
  const line = createElement('div', 'state-line');
  line.append(createElement('span', 'state-label', label), createElement('code', 'state-value', value));
  return line;
}

export function renderEventLog(root, snapshot) {
  const log = root.querySelector('#event-log');
  if (!log) return;
  const events = [...snapshot.events].slice(-10).reverse();
  log.replaceChildren();
  for (const event of events) {
    const item = createElement('li', 'event-item');
    item.append(createElement('span', 'event-time', formatTime(event.at)));
    item.append(createElement('span', 'event-text', describeEvent(event)));
    log.append(item);
  }
}

function describeEvent(event) {
  switch (event.type) {
    case 'init': return `初始化节点 ${shortId(event.nodeId)}`;
    case 'commit': return `记录操作 ${event.actionType} → ${shortId(event.nodeId)}`;
    case 'restore': return `恢复节点 ${shortId(event.nodeId)}（第 ${event.count} 次，不重复绑定）`;
    case 'recheck': return `恢复后核对外部版本：${event.changed ? '发现变化' : '一致'}`;
    case 'clear-history': return '清理历史：当前节点与草稿已保留';
    default: return event.type;
  }
}

export function renderDiagnostics(root, snapshot, listenerCount) {
  const target = root.querySelector('#runtime-diagnostics');
  if (!target) return;
  const d = snapshot.diagnostics ?? {};
  target.textContent = `DOM 委托键 ${listenerCount} · 时钟定时器 ${d.timerCount ?? 0} · 恢复 ${d.restoreCalls ?? 0} 次 · 接受响应 ${d.acceptedResponses ?? 0} · 丢弃旧响应 ${d.rejectedResponses ?? 0} · 请求世代 ${snapshot.gate?.generation ?? 0}`;
}

export function renderBranchSummary(root, snapshot) {
  const target = root.querySelector('#branch-summary');
  if (!target) return;
  target.replaceChildren();
  for (const branch of snapshot.branches) {
    const chip = createElement('span', 'branch-chip', `${shortId(branch.id)}${branch.reason ? ' · 恢复后新分支' : branch.cleared ? ' · 清理后保留' : ' · 主线'}`);
    target.append(chip);
  }
}

export { itemStateLabel };
