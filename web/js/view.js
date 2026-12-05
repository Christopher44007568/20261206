import { ListenerRegistry } from './runtime.js';
import {
  createElement,
  formatDateTime,
  itemStateLabel,
  setText,
  statusLabel,
} from './dom-helpers.js';
import { renderBranchSummary, renderDiagnostics, renderEventLog, renderTimelineList } from './timeline-view.js';

const DRAFT_FIELDS = ['title', 'owner', 'priority', 'note'];

export class DomView {
  constructor(root, options = {}) {
    this.root = root;
    this.confirmDialog = options.confirm ?? ((message) => globalThis.confirm(message));
    this.actionHandler = null;
    this.registry = new ListenerRegistry(root);
    this.bindEvents();
  }

  onAction(handler) {
    this.actionHandler = handler;
  }

  bindEvents() {
    this.registry.on('delegated-click', 'click', (event) => this.handleClick(event));
    this.registry.on('delegated-input', 'input', (event) => this.handleFieldInput(event));
    this.registry.on('delegated-change', 'change', (event) => this.handleFieldInput(event));
  }

  handleClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button || !this.root.contains(button)) return;
    const action = button.dataset.action;

    if (action === 'locate-node') {
      const item = this.root.querySelector(`.timeline-item[data-node-id="${CSS.escape(button.dataset.nodeId)}"]`);
      item?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const details = item?.querySelector('details');
      if (details) details.open = true;
      return;
    }

    if (action === 'clear-history' && !this.confirmDialog('清理历史将删除旧时间线节点，但保留当前节点和未提交草稿。是否继续？')) {
      return;
    }

    const payload = { type: action };
    if (button.dataset.nodeId) payload.nodeId = button.dataset.nodeId;
    if (button.dataset.filter) payload.filter = button.dataset.filter;
    if (button.dataset.panel) payload.panel = button.dataset.panel;
    if (button.dataset.kind) payload.kind = button.dataset.kind;
    if (button.dataset.slow === '1') payload.slow = true;
    this.actionHandler?.(payload);
  }

  handleFieldInput(event) {
    const field = event.target.dataset?.draftField;
    if (!field || !DRAFT_FIELDS.includes(field)) return;
    this.actionHandler?.({ type: 'draft-input', field, value: event.target.value });
  }

  tick(now) {
    setText(this.root, '[data-clock]', new Date(now).toLocaleTimeString('zh-CN', { hour12: false }));
  }

  setApiStatus(ok, message) {
    const element = this.root.querySelector('#api-status');
    if (!element) return;
    element.textContent = message;
    element.dataset.status = ok ? 'ok' : 'error';
  }

  render(snapshot) {
    this.renderHeader(snapshot);
    this.renderNotice(snapshot);
    this.renderStatus(snapshot);
    this.renderVersionBanner(snapshot);
    this.renderDraft(snapshot);
    this.renderExternalData(snapshot);
    this.renderCurrentResult(snapshot);
    this.renderConfirmation(snapshot);
    renderTimelineList(this.root, snapshot);
    renderBranchSummary(this.root, snapshot);
    renderEventLog(this.root, snapshot);
    renderDiagnostics(this.root, snapshot, this.registry.count);
    this.renderBusyControls(snapshot);
  }

  renderHeader(snapshot) {
    setText(this.root, '[data-clock]', new Date(snapshot.ui?.clock ?? Date.now()).toLocaleTimeString('zh-CN', { hour12: false }));
    setText(this.root, '#restore-count', String(snapshot.restoreCount ?? 0));
    setText(this.root, '#node-count', String(snapshot.nodes.length));
  }

  renderNotice(snapshot) {
    const bar = this.root.querySelector('#notice-bar');
    if (!bar) return;
    const error = snapshot.ui?.lastError;
    const notice = snapshot.ui?.notice;
    if (error?.message) {
      bar.textContent = `错误：${error.message}`;
      bar.dataset.kind = 'error';
      bar.hidden = false;
    } else if (notice) {
      bar.textContent = notice;
      bar.dataset.kind = 'notice';
      bar.hidden = false;
    } else {
      bar.textContent = '';
      bar.hidden = true;
    }
  }

  renderStatus(snapshot) {
    const business = snapshot.business;
    const badge = this.root.querySelector('#stage-status-badge');
    if (badge) {
      badge.textContent = statusLabel(business.stageStatus);
      badge.dataset.status = business.stageStatus;
    }
    setText(this.root, '#data-version', business.externalVersion);
    setText(this.root, '#server-revision', String(business.serverRevision ?? '—'));
    setText(this.root, '#stage-id', business.stage);
  }

  renderVersionBanner(snapshot) {
    const banner = this.root.querySelector('#version-banner');
    const syncButton = this.root.querySelector('#sync-external-btn');
    if (!banner) return;
    banner.replaceChildren();
    const conflict = snapshot.business.versionConflict;
    const check = snapshot.business.versionCheck;
    if (conflict) {
      banner.className = 'version-banner is-conflict';
      banner.append(createElement('strong', 'banner-title', '版本核对冲突'));
      banner.append(createElement('span', 'banner-text', `${conflict.message}；期望 ${conflict.expectedVersion ?? '—'}，当前 ${conflict.currentVersion ?? '—'}`));
      if (syncButton) syncButton.hidden = false;
      return;
    }
    if (check?.changed) {
      banner.className = 'version-banner is-changed';
      banner.append(createElement('strong', 'banner-title', '恢复节点已重新核对外部版本'));
      banner.append(createElement('span', 'banner-text', `节点保存 ${check.baseVersion}，Go 当前 ${check.currentVersion}；当前视图先显示恢复节点，旧结果不会残留。`));
      if (syncButton) syncButton.hidden = false;
      return;
    }
    if (check) {
      banner.className = 'version-banner is-same';
      banner.append(createElement('strong', 'banner-title', '外部版本一致'));
      banner.append(createElement('span', 'banner-text', `${check.baseVersion} = ${check.currentVersion}（${formatDateTime(check.checkedAt)}）`));
    } else {
      banner.className = 'version-banner is-idle';
      banner.append(createElement('strong', 'banner-title', '等待版本核对'));
      banner.append(createElement('span', 'banner-text', '点击任意时间线节点恢复时，会自动请求 Go 处理器核对外部数据版本。'));
    }
    if (syncButton) syncButton.hidden = true;
  }

  renderDraft(snapshot) {
    for (const field of DRAFT_FIELDS) {
      const input = this.root.querySelector(`[data-draft-field="${field}"]`);
      if (!input) continue;
      const value = snapshot.draft?.[field] ?? '';
      if (document.activeElement !== input && input.value !== value) input.value = value;
    }
  }

  renderExternalData(snapshot) {
    const data = snapshot.business.externalData;
    setText(this.root, '#external-title', data?.title ?? '—');
    setText(this.root, '#external-owner', data?.owner ?? '—');
    setText(this.root, '#external-priority', data?.priority ?? '—');
    setText(this.root, '#external-note', data?.note ?? '—');
    setText(this.root, '#external-updated', formatDateTime(data?.updatedAt));
    const list = this.root.querySelector('#external-items');
    if (list) {
      list.replaceChildren();
      for (const item of data?.items ?? []) {
        const li = createElement('li', 'external-item');
        li.append(createElement('code', 'item-id', item.id));
        li.append(createElement('span', 'item-name', item.name));
        li.append(createElement('span', 'badge badge-ready', itemStateLabel(item.state)));
        list.append(li);
      }
    }
  }

  renderCurrentResult(snapshot) {
    const panel = this.root.querySelector('#current-result');
    if (!panel) return;
    panel.replaceChildren();
    const result = snapshot.business.currentResult;
    if (!result) {
      panel.append(createElement('p', 'empty-state', '当前节点没有请求结果；恢复带结果的节点时会立即显示该节点保存的渲染结果。'));
      return;
    }
    const grid = createElement('div', 'result-grid');
    grid.append(
      createResultLine('请求身份', result.requestId ?? '—'),
      createResultLine('结果状态', statusLabel(result.status)),
      createResultLine('数据版本', result.dataVersion ?? '—'),
      createResultLine('写入时间', formatDateTime(result.receivedAt)),
      createResultLine('说明', result.message ?? '—'),
    );
    panel.append(grid, createElement('p', 'guard-note', '仅最新请求世代的响应可写入；恢复后旧请求响应会被 RequestGate 丢弃。'));
  }

  renderConfirmation(snapshot) {
    const panel = this.root.querySelector('#confirmation-panel');
    if (!panel) return;
    panel.replaceChildren();
    const confirmation = snapshot.business.confirmation;
    if (!confirmation) {
      panel.append(createElement('p', 'empty-state', '尚无确认结果。确认成功后，该结果保存在节点中，旧 fetch 请求不能替换它。'));
      return;
    }
    const card = createElement('div', 'confirmation-card');
    card.append(createElement('div', 'confirmation-head', `✓ ${confirmation.confirmationId}`));
    const grid = createElement('div', 'result-grid');
    grid.append(
      createResultLine('状态', statusLabel(confirmation.status)),
      createResultLine('数据版本', confirmation.dataVersion),
      createResultLine('来源请求', confirmation.requestId),
      createResultLine('载荷哈希', confirmation.payloadHash),
      createResultLine('确认时间', formatDateTime(confirmation.confirmedAt)),
      createResultLine('摘要', confirmation.summary),
    );
    card.append(grid, createElement('p', 'guard-note', '确认结果为当前权威结果；版本冲突时 Go 返回 409，不会生成新确认。'));
    panel.append(card);
  }

  renderBusyControls(snapshot) {
    const busy = Boolean(snapshot.ui?.busyAction);
    const busySelectors = [
      '[data-action="fetch-stage"]',
      '[data-action="confirm-stage"]',
      '[data-action="external-update"]',
      '[data-action="recheck-current"]',
      '#sync-external-btn',
    ];
    for (const selector of busySelectors) {
      for (const button of this.root.querySelectorAll(selector)) {
        button.disabled = busy;
      }
    }
    const indicator = this.root.querySelector('#busy-indicator');
    if (indicator) {
      indicator.hidden = !busy;
      indicator.textContent = busy ? `处理中：${snapshot.ui.busyAction}` : '';
    }
  }
}

function createResultLine(label, value) {
  const line = createElement('div', 'result-line');
  line.append(createElement('span', 'result-label', label), createElement('code', 'result-value', String(value ?? '—')));
  return line;
}
