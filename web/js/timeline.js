import {
  buildRenderResult,
  createId,
  createInitialBusiness,
  createInitialRender,
  deepClone,
} from './state.js';

export class TimelineStore {
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now());
    this.nodes = new Map();
    this.order = [];
    this.branches = new Map();
    this.events = [];
    this.listeners = new Set();
    this.seq = 0;
    this.currentNodeId = null;
    this.business = createInitialBusiness(this.now());
    this.render = createInitialRender();
    this.restoreCount = 0;
    this.clearCount = 0;
    this.lastRestore = null;
    this._seedInitialNode();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of [...this.listeners]) listener(event);
  }

  _seedInitialNode() {
    const node = this._createNode({
      type: 'init',
      label: '初始组件状态快照',
      actionType: 'init',
      title: '初始节点 · ext-v1',
      sourceNodeId: null,
    });
    this.currentNodeId = node.id;
    this._recordEvent({ type: 'init', nodeId: node.id });
  }

  _createNode(descriptor) {
    this.seq += 1;
    const parent = descriptor.parentId ? this.nodes.get(descriptor.parentId) : this.nodes.get(this.currentNodeId);
    const parentId = parent?.id ?? null;
    const branchId = descriptor.branchId ?? this._resolveBranchId(parent);
    const node = {
      id: createId('node'),
      seq: this.seq,
      branchId,
      parentId,
      createdAt: this.now(),
      type: descriptor.type ?? 'checkpoint',
      actionType: descriptor.actionType ?? descriptor.type ?? 'checkpoint',
      label: descriptor.label ?? '状态检查点',
      title: descriptor.title ?? descriptor.label ?? '状态检查点',
      detail: descriptor.detail ?? '',
      sourceNodeId: descriptor.sourceNodeId ?? null,
      externalVersion: this.business.externalVersion,
      business: deepClone(this.business),
      render: deepClone(this.render),
      renderResult: buildRenderResult(this.business, this.render, this.now()),
    };
    this.nodes.set(node.id, node);
    this.order.push(node.id);
    if (!this.branches.has(branchId)) {
      this.branches.set(branchId, {
        id: branchId,
        parentBranchId: parent?.branchId ?? null,
        rootNodeId: parent?.id ?? node.id,
        createdAt: this.now(),
      });
    }
    return node;
  }

  _resolveBranchId(parent) {
    if (!parent) return 'branch_main';
    const hasChild = this.order.some((id) => this.nodes.get(id)?.parentId === parent.id);
    if (!hasChild) return parent.branchId;
    const branchId = createId('branch');
    this.branches.set(branchId, {
      id: branchId,
      parentBranchId: parent.branchId,
      rootNodeId: parent.id,
      createdAt: this.now(),
      reason: 'restore-then-new-operation',
    });
    return branchId;
  }

  commitAction(descriptor) {
    if (!this.currentNodeId || !this.nodes.has(this.currentNodeId)) {
      throw new Error('TimelineStore 没有当前节点，无法记录操作');
    }
    if (descriptor.businessPatch) Object.assign(this.business, deepClone(descriptor.businessPatch));
    if (descriptor.renderPatch) Object.assign(this.render, deepClone(descriptor.renderPatch));
    if (descriptor.draftPatch) Object.assign(this.render.draft, deepClone(descriptor.draftPatch));

    const node = this._createNode(descriptor);
    this.currentNodeId = node.id;
    this._recordEvent({ type: 'commit', nodeId: node.id, actionType: node.actionType });
    this.emit({ type: 'commit', node, snapshot: this.getSnapshot() });
    return node;
  }

  updateDraftField(field, value) {
    if (!['title', 'owner', 'priority', 'note'].includes(field)) {
      throw new Error(`不支持的草稿字段: ${field}`);
    }
    this.render.draft[field] = value;
    this.emit({ type: 'draft', field, value, snapshot: this.getSnapshot() });
  }

  updateRenderPatch(patch) {
    Object.assign(this.render, deepClone(patch));
    this.emit({ type: 'render-update', snapshot: this.getSnapshot() });
  }

  replaceBusiness(business) {
    this.business = deepClone(business);
    this.emit({ type: 'business-update', snapshot: this.getSnapshot() });
  }

  restoreNode(nodeId) {
    const target = this.nodes.get(nodeId);
    if (!target) throw new Error(`时间线节点不存在: ${nodeId}`);
    this.currentNodeId = target.id;
    this.business = deepClone(target.business);
    this.render = deepClone(target.render);
    this.restoreCount += 1;
    this.lastRestore = { nodeId: target.id, at: this.now(), count: this.restoreCount, recheck: null };
    this._recordEvent({ type: 'restore', nodeId: target.id, count: this.restoreCount });
    this.emit({ type: 'restore', node: target, snapshot: this.getSnapshot() });
    return target;
  }

  attachRestoreRecheck(nodeId, recheck) {
    if (this.currentNodeId !== nodeId) return false;
    this.business.versionCheck = deepClone(recheck);
    if (recheck?.changed) this.business.stageStatus = 'version_changed';
    if (this.lastRestore?.nodeId === nodeId) this.lastRestore.recheck = deepClone(recheck);
    this._recordEvent({ type: 'recheck', nodeId, changed: Boolean(recheck?.changed) });
    this.emit({ type: 'recheck', nodeId, recheck, snapshot: this.getSnapshot() });
    return true;
  }

  clearHistory() {
    const current = this.nodes.get(this.currentNodeId);
    if (!current) throw new Error('当前节点缺失，不能清理历史');
    const draft = deepClone(this.render.draft);
    const retained = deepClone(current);
    retained.parentId = null;
    retained.detail = `${retained.detail}；清理历史后保留当前节点`.trim();

    this.nodes.clear();
    this.order = [];
    this.branches.clear();
    this.nodes.set(retained.id, retained);
    this.order.push(retained.id);
    this.branches.set(retained.branchId, {
      id: retained.branchId,
      parentBranchId: null,
      rootNodeId: retained.id,
      createdAt: this.now(),
      cleared: true,
    });
    this.render.draft = draft;
    this.clearCount += 1;
    this._recordEvent({ type: 'clear-history', retainedNodeId: retained.id, draftPreserved: true });
    this.emit({ type: 'clear', node: retained, snapshot: this.getSnapshot() });
    return { retainedNodeId: retained.id, draft };
  }

  reset() {
    this.nodes.clear();
    this.order = [];
    this.branches.clear();
    this.events = [];
    this.seq = 0;
    this.currentNodeId = null;
    this.business = createInitialBusiness(this.now());
    this.render = createInitialRender();
    this.restoreCount = 0;
    this.clearCount = 0;
    this.lastRestore = null;
    this._seedInitialNode();
    this.emit({ type: 'reset', snapshot: this.getSnapshot() });
    return this.getCurrentNode();
  }

  getCurrentNode() {
    return this.nodes.get(this.currentNodeId) ?? null;
  }

  getNode(nodeId) {
    return this.nodes.get(nodeId) ?? null;
  }

  getTimeline() {
    return this.order.map((id) => this.nodes.get(id)).filter(Boolean);
  }

  getSnapshot() {
    return {
      currentNodeId: this.currentNodeId,
      currentNode: this.getCurrentNode() ? deepClone(this.getCurrentNode()) : null,
      nodes: this.getTimeline().map((node) => deepClone(node)),
      branches: [...this.branches.values()].map((branch) => deepClone(branch)),
      business: deepClone(this.business),
      render: deepClone(this.render),
      draft: deepClone(this.render.draft),
      events: deepClone(this.events),
      restoreCount: this.restoreCount,
      clearCount: this.clearCount,
      lastRestore: this.lastRestore ? deepClone(this.lastRestore) : null,
    };
  }

  _recordEvent(event) {
    this.events.push({ id: createId('evt'), at: this.now(), ...event });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }
}
