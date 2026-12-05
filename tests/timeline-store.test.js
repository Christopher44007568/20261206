import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TimelineStore } from '../web/js/timeline.js';

function createStore(nowValues = [1000, 2000, 3000, 4000, 5000, 6000]) {
  let index = 0;
  return new TimelineStore({ now: () => nowValues[Math.min(index++, nowValues.length - 1)] });
}

test('initial node stores business state, render state and render result', () => {
  const store = createStore();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.nodes.length, 1);
  const node = snapshot.currentNode;
  assert.equal(node.actionType, 'init');
  assert.equal(node.business.stage, 'component_state');
  assert.equal(node.business.externalVersion, 'ext-v1');
  assert.equal(node.render.draft.title, '组件状态时间线联调单');
  assert.ok(node.renderResult.viewSignature.startsWith('sig_'));
  assert.match(node.renderResult.summary, /环节状态=ready/);
});

test('restoring an old node and continuing writes a new branch', () => {
  const store = createStore();
  const initial = store.getCurrentNode();
  const first = store.commitAction({ type: 'action', actionType: 'edit', label: '第一次操作', title: '节点 A' });
  const second = store.commitAction({ type: 'action', actionType: 'fetch', label: '第二次操作', title: '节点 B' });

  const restored = store.restoreNode(initial.id);
  assert.equal(restored.id, initial.id);
  assert.equal(store.getSnapshot().currentNodeId, initial.id);

  const branched = store.commitAction({ type: 'action', actionType: 'draft_commit', label: '恢复后继续', title: '新分支节点 C' });
  assert.equal(branched.parentId, initial.id);
  assert.notEqual(branched.branchId, initial.branchId);
  assert.equal(first.branchId, initial.branchId);
  assert.equal(second.branchId, initial.branchId);
  assert.equal(store.getTimeline().map((node) => node.id).join(','), [initial.id, first.id, second.id, branched.id].join(','));
  assert.equal(store.getSnapshot().branches.length, 2);

  store.restoreNode(initial.id);
  store.restoreNode(initial.id);
  assert.equal(store.restoreCount, 3);
  assert.equal(store.getTimeline().length, 4);
});

test('clearing history keeps current node and live uncommitted draft', () => {
  const store = createStore();
  const current = store.commitAction({
    type: 'draft_commit',
    actionType: 'save_draft',
    label: '已提交节点',
    title: '当前节点',
    draftPatch: { note: '节点保存时的草稿备注' },
  });

  store.updateDraftField('note', '尚未提交的草稿，清理历史必须保留');
  const result = store.clearHistory();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.nodes.length, 1);
  assert.equal(snapshot.currentNodeId, current.id);
  assert.equal(result.retainedNodeId, current.id);
  assert.equal(store.render.draft.note, '尚未提交的草稿，清理历史必须保留');
  assert.equal(snapshot.draft.note, '尚未提交的草稿，清理历史必须保留');
  assert.equal(snapshot.currentNode.render.draft.note, '节点保存时的草稿备注');
  assert.equal(snapshot.clearCount, 1);
});

test('restore reloads the render snapshot saved on that node', () => {
  const store = createStore();
  store.updateDraftField('title', '旧节点里的标题');
  const oldNode = store.commitAction({ type: 'draft_commit', label: '保存旧渲染', title: '旧节点' });

  store.updateDraftField('title', '恢复前临时输入');
  assert.equal(store.render.draft.title, '恢复前临时输入');
  store.restoreNode(oldNode.id);
  assert.equal(store.render.draft.title, '旧节点里的标题');
  assert.equal(store.business.externalVersion, oldNode.business.externalVersion);
});
