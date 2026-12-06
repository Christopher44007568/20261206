import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialState,
  addSelectionIds,
  toggleSelection,
  clearSelection,
  setFilter,
  setPage,
  setScrollPosition,
  upsertCatalog,
  reconcileAvailability,
  restoreInvalidToSelection,
  dismissInvalid,
  createMemoryStorage,
  loadState,
  saveState,
  STORAGE_KEY,
} from '../web/js/state-core.js';
import {
  createTask,
  markTaskRunning,
  recordTaskResult,
  requestCancelTask,
  finishTask,
  resumeTask,
  taskPendingIds,
  taskProgress,
  toRunItem,
  createRun,
  compareRuns,
} from '../web/js/task-core.js';

test('selection uses stable IDs and repeated round trips do not duplicate', () => {
  let state = createInitialState(1000);
  state = addSelectionIds(state, ['REC-002', 'REC-001', 'REC-002', '  '], 1001);
  assert.deepEqual(state.selection.ids, ['REC-002', 'REC-001']);

  state = toggleSelection(state, 'REC-001', 1002);
  assert.deepEqual(state.selection.ids, ['REC-002']);
  state = toggleSelection(state, 'REC-001', 1003);
  state = addSelectionIds(state, ['REC-001', 'REC-002'], 1004);
  assert.deepEqual(state.selection.ids, ['REC-002', 'REC-001']);
  assert.equal(new Set(state.selection.ids).size, 2);
});

test('filters reset page while scroll checkpoints are route scoped', () => {
  let state = createInitialState();
  state = setFilter(state, 'category', 'order');
  state = setPage(state, 4);
  assert.equal(state.filters.page, 4);
  state = setFilter(state, 'query', '订单');
  assert.equal(state.filters.page, 1);
  assert.equal(state.filters.category, 'order');
  state = setScrollPosition(state, 'list', 1280, 'REC-012', 123);
  assert.equal(state.scroll.routes.list.top, 1280);
  assert.equal(state.scroll.routes.list.anchorId, 'REC-012');
});

test('deleted selected records move to invalid list without cancelling other selections', () => {
  let state = createInitialState();
  state = upsertCatalog(state, [
    { id: 'REC-001', title: '存活记录' },
    { id: 'REC-002', title: '途中删除二' },
    { id: 'REC-003', title: '途中删除三' },
  ]);
  state = addSelectionIds(state, ['REC-001', 'REC-002', 'REC-003']);

  const first = reconcileAvailability(state, ['REC-001'], 2000, '#/list');
  state = first.state;
  assert.deepEqual(first.moved, ['REC-002', 'REC-003']);
  assert.deepEqual(state.selection.ids, ['REC-001']);
  assert.deepEqual(state.invalid.map((entry) => entry.id).sort(), ['REC-002', 'REC-003']);
  assert.equal(state.invalid[0].reason, 'record_deleted');

  const second = reconcileAvailability(state, ['REC-001'], 2001, '#/list');
  assert.equal(second.state.invalid.length, 2);

  const restoredAvailability = reconcileAvailability(state, ['REC-001', 'REC-002'], 2002);
  state = restoredAvailability.state;
  const recordTwo = state.invalid.find((entry) => entry.id === 'REC-002');
  assert.equal(recordTwo.status, 'available_again');
  state = restoreInvalidToSelection(state, 'REC-002', 2003);
  assert.ok(state.selection.ids.includes('REC-002'));
  assert.ok(!state.invalid.some((entry) => entry.id === 'REC-002'));
  state = dismissInvalid(state, 'REC-003');
  assert.equal(state.invalid.length, 0);
});

test('clearing selection only clears local IDs and preserves invalid history', () => {
  let state = createInitialState();
  state = addSelectionIds(state, ['REC-001']);
  state = reconcileAvailability(state, [], 1).state;
  assert.equal(state.invalid.length, 1);
  state = clearSelection(state, 2);
  assert.deepEqual(state.selection.ids, []);
  assert.equal(state.invalid.length, 1);
  assert.equal(state.invalid[0].id, 'REC-001');
});

test('local storage round trip preserves versioned cross-route state and tolerates corruption', () => {
  const storage = createMemoryStorage();
  let state = createInitialState(10);
  state = addSelectionIds(state, ['REC-009']);
  state = setFilter(state, 'category', 'ticket');
  state = setScrollPosition(state, 'list', 900, 'REC-009');
  assert.equal(saveState(storage, state), true);
  const restored = loadState(storage, 11);
  assert.deepEqual(restored.selection.ids, ['REC-009']);
  assert.equal(restored.filters.category, 'ticket');
  assert.equal(restored.scroll.routes.list.top, 900);

  storage.setItem(STORAGE_KEY, '{not-json');
  const fallback = loadState(storage, 12);
  assert.deepEqual(fallback.selection.ids, []);
  assert.equal(fallback.schemaVersion, 1);
});

test('canceled task resumes only pending IDs and result maps upsert by record ID', () => {
  let state = createInitialState();
  const created = createTask(state, {
    action: 'mark-review',
    targetIds: ['REC-001', 'REC-002', 'REC-003'],
    now: 100,
    id: 'task-cancel-test',
  });
  state = created.state;
  const taskId = created.task.id;
  state = markTaskRunning(state, taskId, 'REC-001', 101);
  state = recordTaskResult(state, taskId, toRunItem({
    recordId: 'REC-001', operation: 'created', revision: 1, outcome: 'success',
    sourceRoute: '#/records/REC-001',
  }), 102);
  state = recordTaskResult(state, taskId, toRunItem({
    recordId: 'REC-001', operation: 'updated', revision: 2, outcome: 'success',
    sourceRoute: '#/records/REC-001',
  }), 103);
  state = requestCancelTask(state, taskId, 104);
  state = finishTask(state, taskId, 105);
  let task = state.tasks[0];
  assert.equal(task.status, 'canceled');
  assert.equal(Object.keys(task.results).length, 1);
  assert.equal(task.results['REC-001'].revision, 2);
  assert.deepEqual(taskPendingIds(task), ['REC-002', 'REC-003']);
  assert.deepEqual(taskProgress(task), { done: 1, total: 3, failed: 0, percent: 33 });

  state = resumeTask(state, taskId, 106);
  task = state.tasks[0];
  assert.equal(task.status, 'queued');
  assert.equal(task.cancelRequested, false);
  assert.deepEqual(taskPendingIds(task), ['REC-002', 'REC-003']);
});

test('repeated action runs compare results and every diff carries a source route', () => {
  let state = createInitialState();
  const first = createRun(state, {
    action: 'mark-review',
    now: 1,
    id: 'run-a',
    items: [
      toRunItem({ recordId: 'REC-001', operation: 'created', revision: 1, outcome: 'success' }),
      toRunItem({ recordId: 'REC-002', operation: 'created', revision: 1, outcome: 'success' }),
    ],
  });
  state = first.state;
  const second = createRun(state, {
    action: 'mark-review',
    now: 2,
    id: 'run-b',
    items: [
      toRunItem({ recordId: 'REC-001', operation: 'updated', revision: 2, outcome: 'success' }),
      toRunItem({ recordId: 'REC-002', operation: 'updated', revision: 2, outcome: 'success' }),
      toRunItem({ recordId: 'REC-003', operation: 'created', revision: 1, outcome: 'success' }),
    ],
  });
  state = second.state;
  const comparison = compareRuns(first.run, second.run);
  assert.equal(comparison.summary.changed, 2);
  assert.equal(comparison.summary.added, 1);
  const ids = comparison.diffs.map((diff) => diff.recordId).sort();
  assert.deepEqual(ids, ['REC-001', 'REC-002', 'REC-003']);
  for (const diff of comparison.diffs) {
    assert.match(diff.sourceRoute, new RegExp(`#/records/${diff.recordId}$`));
    assert.ok(diff.reasons.length > 0);
  }
  assert.equal(state.runs.length, 2);
});
