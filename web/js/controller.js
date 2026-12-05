import { ComponentStageApi } from './api.js';
import { RequestGate, errorToStagePatch, mergeStageResponse } from './request-gate.js';
import { TimerRegistry, defaultRuntime } from './runtime.js';

export class TimelineController {
  constructor({ store, api, view, runtime, now = () => Date.now(), clockIntervalMs = 1000 }) {
    if (!store) throw new Error('TimelineController 需要 TimelineStore');
    if (!view) throw new Error('TimelineController 需要 View');
    this.store = store;
    this.api = api ?? new ComponentStageApi();
    this.view = view;
    this.now = now;
    this.clockIntervalMs = clockIntervalMs;
    this.runtime = runtime ?? defaultRuntime;
    this.timers = new TimerRegistry(this.runtime);
    this.gate = new RequestGate();
    this.mounted = false;
    this.unsubscribe = null;
    this.busyToken = null;
    this.ui = { busyAction: null, lastError: null, notice: null, clock: this.now() };
    this.diagnostics = {
      mounts: 0,
      actionCalls: 0,
      restoreCalls: 0,
      acceptedResponses: 0,
      rejectedResponses: 0,
      listenerBindings: 0,
    };
  }

  mount() {
    if (this.mounted) return;
    this.mounted = true;
    this.diagnostics.mounts += 1;
    this.unsubscribe = this.store.subscribe(() => this.renderView());
    this.view.onAction?.(async (action) => {
      try {
        await this.handleAction(action);
      } catch (error) {
        this.ui.lastError = { message: error?.message ?? String(error), at: this.now() };
        this.renderView();
      }
    });
    this.timers.interval('clock', () => {
      this.ui.clock = this.now();
      this.view.tick?.(this.ui.clock);
    }, this.clockIntervalMs);
    this.renderView();
  }

  destroy() {
    this.timers.clearAll();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.mounted = false;
  }

  renderView() {
    this.view.render?.(this.getSnapshot());
  }

  getSnapshot() {
    return {
      ...this.store.getSnapshot(),
      ui: { ...this.ui },
      diagnostics: { ...this.diagnostics, timerCount: this.timers.count },
      gate: { generation: this.gate.generation, latestSequence: this.gate.latestSequence },
    };
  }

  async handleAction(action) {
    if (!action || typeof action.type !== 'string') return;
    this.diagnostics.actionCalls += 1;
    this.ui.lastError = null;
    switch (action.type) {
      case 'draft-input':
        this.store.updateDraftField(action.field, action.value);
        break;
      case 'save-draft':
        await this.saveDraft();
        break;
      case 'fetch-stage':
        await this.fetchStage({ slow: Boolean(action.slow) });
        break;
      case 'recheck-current':
        await this.recheckCurrent();
        break;
      case 'restore-node':
        await this.restoreNode(action.nodeId);
        break;
      case 'confirm-stage':
        await this.confirmStage();
        break;
      case 'external-update':
        await this.simulateExternalUpdate(action.kind ?? 'full');
        break;
      case 'sync-external':
        await this.syncExternal();
        break;
      case 'clear-history':
        this.clearHistory();
        break;
      case 'reset-demo':
        await this.resetDemo();
        break;
      case 'set-tab':
        this.store.updateRenderPatch({ activeTab: action.tab });
        break;
      case 'set-filter':
        this.store.updateRenderPatch({ timelineFilter: action.filter });
        break;
      case 'toggle-expanded':
        this.toggleExpanded(action.panel);
        break;
      default:
        this.ui.notice = `未知操作：${action.type}`;
        this.renderView();
    }
  }

  toggleExpanded(panel) {
    const expanded = { ...this.store.render.expanded };
    expanded[panel] = !expanded[panel];
    this.store.updateRenderPatch({ expanded });
  }

  async saveDraft() {
    const draft = { ...this.store.render.draft };
    if (!draft.title?.trim()) throw new Error('组件标题不能为空');
    this.store.commitAction({
      type: 'draft_commit',
      actionType: 'save_draft',
      label: '保存未提交草稿并记录节点',
      title: `草稿节点 · ${draft.title.trim()}`,
      detail: `负责人=${draft.owner || '未填写'}；优先级=${draft.priority || '未设置'}`,
    });
    this.ui.notice = '草稿已保存为新的时间线节点';
    this.renderView();
  }

  requestPayload(token, extra = {}) {
    return {
      requestId: token.requestId,
      clientSeq: token.sequence,
      nodeId: this.store.getCurrentNode()?.id ?? null,
      ...extra,
    };
  }

  beginBusy(action, channel) {
    const token = this.gate.begin(channel);
    this.busyToken = token;
    this.ui.busyAction = action;
    this.renderView();
    return token;
  }

  endBusy(token) {
    if (this.busyToken === token) {
      this.busyToken = null;
      this.ui.busyAction = null;
    }
    this.renderView();
  }

  async fetchStage({ slow = false } = {}) {
    const token = this.beginBusy('fetch-stage', 'fetch');
    try {
      const response = await this.api.fetchStage(this.requestPayload(token, {
        intent: 'fetch',
        baseVersion: this.store.business.externalVersion,
        delayMs: slow ? 1200 : 0,
      }));
      if (!this.gate.isCurrent(token)) {
        this.diagnostics.rejectedResponses += 1;
        return { accepted: false, reason: 'stale_request' };
      }
      const next = mergeStageResponse(this.store.business, response, { intent: 'fetch' });
      this.store.replaceBusiness(next);
      this.store.commitAction({
        type: 'stage_fetch',
        actionType: 'fetch_stage',
        label: slow ? '发起慢速旧请求并记录结果' : '拉取组件状环节数据',
        title: `请求结果 · ${response.dataVersion}`,
        detail: response.message ?? 'Go 处理器返回约定字段',
      });
      this.diagnostics.acceptedResponses += 1;
      this.ui.notice = slow ? '慢速请求已返回；若已恢复旧节点，该结果会被世代守卫丢弃' : '组件状环节数据已写入当前节点';
      return { accepted: true, response };
    } catch (error) {
      if (this.gate.isCurrent(token)) this.recordRequestFailure('fetch_stage', error);
      throw error;
    } finally {
      this.endBusy(token);
    }
  }

  async recheckCurrent() {
    const node = this.store.getCurrentNode();
    if (!node) throw new Error('没有当前节点可核对');
    return this.recheckNode(node);
  }

  async recheckNode(node) {
    const token = this.beginBusy('version-recheck', 'recheck');
    try {
      const response = await this.api.recheckVersion(this.requestPayload(token, {
        intent: 'recheck',
        baseVersion: node.business.externalVersion,
      }));
      if (!this.gate.isCurrent(token)) {
        this.diagnostics.rejectedResponses += 1;
        return { accepted: false, reason: 'stale_recheck' };
      }
      this.store.attachRestoreRecheck(node.id, response.recheck);
      this.diagnostics.acceptedResponses += 1;
      return { accepted: true, response };
    } catch (error) {
      if (this.gate.isCurrent(token)) {
        this.store.replaceBusiness({
          ...this.store.business,
          error: { code: error.code ?? 'recheck_failed', message: error.message, at: this.now() },
        });
      }
      throw error;
    } finally {
      this.endBusy(token);
    }
  }

  async restoreNode(nodeId) {
    this.diagnostics.restoreCalls += 1;
    const target = this.store.restoreNode(nodeId);
    this.gate.invalidateGeneration();
    this.ui.notice = `已恢复节点 ${target.seq}：${target.title}`;
    try {
      await this.recheckNode(target);
    } catch (error) {
      this.ui.lastError = { message: `版本核对失败：${error.message}`, at: this.now() };
    }
    return target;
  }

  async confirmStage() {
    const draft = { ...this.store.render.draft };
    if (!draft.title?.trim()) throw new Error('组件标题不能为空');
    const expectedVersion = this.store.business.externalVersion;
    const token = this.beginBusy('confirm-stage', 'confirm');
    try {
      const response = await this.api.confirmStage(this.requestPayload(token, {
        intent: 'confirm',
        expectedVersion,
        draft,
      }));
      if (!this.gate.isCurrent(token)) {
        this.diagnostics.rejectedResponses += 1;
        return { accepted: false, reason: 'stale_confirmation' };
      }
      const next = mergeStageResponse(this.store.business, response, { intent: 'confirm' });
      this.store.replaceBusiness(next);
      this.store.commitAction({
        type: 'stage_confirm',
        actionType: 'confirm_stage',
        label: '确认组件状环节结果',
        title: `确认结果 · ${response.confirmation.confirmationId}`,
        detail: `${response.confirmation.summary}；版本=${response.dataVersion}`,
      });
      this.diagnostics.acceptedResponses += 1;
      this.ui.notice = `确认结果 ${response.confirmation.confirmationId} 已成为当前权威结果`;
      return { accepted: true, response };
    } catch (error) {
      if (this.gate.isCurrent(token)) {
        const patch = errorToStagePatch(error, expectedVersion);
        this.store.commitAction({
          type: 'stage_confirm_conflict',
          actionType: 'confirm_stage',
          label: '确认被版本核对拒绝',
          title: '确认冲突 · 未生成确认结果',
          detail: error.message,
          businessPatch: patch,
        });
        this.ui.lastError = { message: error.message, at: this.now() };
      }
      return { accepted: false, error };
    } finally {
      this.endBusy(token);
    }
  }

  async simulateExternalUpdate(kind = 'full') {
    const token = this.beginBusy('external-update', 'external-update');
    try {
      const response = await this.api.externalUpdate(kind);
      if (!this.gate.isCurrent(token)) {
        this.diagnostics.rejectedResponses += 1;
        return { accepted: false, reason: 'stale_update' };
      }
      const next = mergeStageResponse(this.store.business, response, { intent: 'fetch' });
      this.store.replaceBusiness(next);
      this.store.commitAction({
        type: 'external_update',
        actionType: 'external-update',
        label: '模拟 Go 外部数据版本推进',
        title: `外部更新 · ${response.dataVersion}`,
        detail: response.message,
      });
      this.diagnostics.acceptedResponses += 1;
      this.ui.notice = `外部数据已推进到 ${response.dataVersion}`;
      return { accepted: true, response };
    } catch (error) {
      this.recordRequestFailure('external-update', error);
      throw error;
    } finally {
      this.endBusy(token);
    }
  }

  async syncExternal() {
    const token = this.beginBusy('sync-external', 'sync');
    try {
      const response = await this.api.getStage();
      if (!this.gate.isCurrent(token)) {
        this.diagnostics.rejectedResponses += 1;
        return { accepted: false, reason: 'stale_sync' };
      }
      const next = mergeStageResponse(this.store.business, response, { intent: 'fetch', adoptConfirmation: true });
      this.store.replaceBusiness(next);
      this.store.commitAction({
        type: 'external_sync',
        actionType: 'sync_external',
        label: '核对后载入 Go 当前外部数据',
        title: `载入最新版本 · ${response.dataVersion}`,
        detail: '该操作从恢复节点继续，因此写入新分支',
      });
      this.diagnostics.acceptedResponses += 1;
      this.ui.notice = `已载入 Go 当前版本 ${response.dataVersion}，并写入新分支`;
      return { accepted: true, response };
    } catch (error) {
      this.recordRequestFailure('sync-external', error);
      throw error;
    } finally {
      this.endBusy(token);
    }
  }

  clearHistory() {
    const result = this.store.clearHistory();
    this.gate.invalidateGeneration();
    this.ui.notice = `已清理历史，保留当前节点 ${result.retainedNodeId} 和未提交草稿`;
    this.renderView();
    return result;
  }

  async resetDemo() {
    const token = this.beginBusy('reset-demo', 'reset');
    try {
      await this.api.reset();
      this.store.reset();
      this.gate.invalidateGeneration();
      this.ui.lastError = null;
      this.ui.notice = '演示数据与时间线已重置';
      return true;
    } catch (error) {
      this.recordRequestFailure('reset-demo', error);
      throw error;
    } finally {
      this.endBusy(token);
    }
  }

  recordRequestFailure(action, error) {
    this.store.replaceBusiness({
      ...this.store.business,
      stageStatus: 'failed',
      error: { code: error?.code ?? 'request_failed', message: error?.message ?? String(error), at: this.now() },
    });
    this.ui.lastError = { message: error?.message ?? String(error), at: this.now() };
    this.renderView();
  }
}
