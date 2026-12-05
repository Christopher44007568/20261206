import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ImeEditorCore } from '../web/ime-core.js';
import { EditorWorkspace } from '../web/ime-workspace.js';
import { convertEastAsianPunctuation, locationFromFrame } from '../web/ime-util.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(path.join(root, 'web/ime-scenes.json'), 'utf8'));
const sceneById = (id) => catalog.scenes.find((scene) => scene.id === id);

function makeWorkspace() {
  const ws = new EditorWorkspace();
  ws.addField({ fieldId: 'note', label: '正文', text: '今天开会，', selection: { start: 5, end: 5 }, maxLength: 200 });
  ws.addField({ fieldId: 'title', label: '标题', text: '东亚输入法编辑器', selection: { start: 8, end: 8 }, maxLength: 24, required: true });
  const view = { last: null, render(viewState) { this.last = viewState; } };
  ws.attachView(view);
  return { ws, view };
}

function payloadFor(scene, overrides = {}) {
  return {
    ...scene,
    schemaVersion: catalog.schemaVersion,
    version: catalog.payloadVersion,
    payloadId: `test-${scene.id}`,
    ...overrides
  };
}

test('东亚标点转换覆盖常见全角符号且可关闭', () => {
  assert.equal(convertEastAsianPunctuation('nihao,').text, 'nihao，');
  assert.equal(convertEastAsianPunctuation('a.b? c! :;()[]').text, 'a。b？ c！ ：；（）【】');
  assert.equal(convertEastAsianPunctuation('a,b', { enabled: false }).text, 'a,b');
  const result = convertEastAsianPunctuation('a,');
  assert.equal(result.changes[0].from, ',');
  assert.equal(result.changes[0].to, '，');
});

test('组合更新保持已提交文本、原选区、历史和校验稳定', () => {
  const core = new ImeEditorCore({ fieldId: 'note', text: 'abc', selection: { start: 1, end: 2 } });
  core.beginComposition({ source: 'unit-test', version: 'v1' });
  core.updateComposition({
    action: 'composition-update',
    frameIndex: 0,
    draft: 'xy',
    displayText: 'xy',
    caret: 2,
    candidates: [{ id: 'c1', text: 'XY', index: 0 }],
    candidateIndex: 0
  });

  assert.equal(core.text, 'abc');
  assert.deepEqual(core.selection, { start: 1, end: 2 });
  assert.equal(core.history.depth, 0);
  assert.equal(core.validation.status, 'paused');

  const view = core.getViewState();
  assert.equal(view.value, 'axyc');
  assert.deepEqual(view.selection, { start: 3, end: 3 });

  core.switchCandidate('c1');
  assert.equal(core.composition.displayText, 'XY');
  assert.equal(core.text, 'abc');
  assert.equal(core.history.depth, 0);

  const committed = core.commitComposition({ text: 'XY' });
  assert.equal(core.text, 'aXYc');
  assert.equal(core.history.depth, 1);
  assert.equal(committed.entry.meta.kind, 'ime-composition');
  assert.equal(core.validation.status, 'valid');

  core.undo();
  assert.equal(core.text, 'abc');
  assert.deepEqual(core.selection, { start: 1, end: 2 });
});

test('取消组合恢复原选区且不产生事务或校验提交', () => {
  const core = new ImeEditorCore({ fieldId: 'note', text: '请输入：', selection: { start: 4, end: 4 } });
  core.beginComposition({ source: 'unit-test', version: 'v1' });
  core.updateComposition({ action: 'candidate-switch', displayText: '试验', caret: 2 });
  const cancelled = core.cancelComposition({ reason: 'escape' });

  assert.equal(cancelled.status, 'cancelled');
  assert.equal(core.text, '请输入：');
  assert.deepEqual(core.selection, { start: 4, end: 4 });
  assert.equal(core.history.depth, 0);
  assert.equal(core.composition, null);
  assert.equal(core.lastComposition.reason, 'escape');
});

test('Go 风格成功载荷可逐帧播放并只提交一次事务', async () => {
  const { ws, view } = makeWorkspace();
  const scene = sceneById('cjk-candidates');
  ws.prepareScene(scene, payloadFor(scene));
  const result = await ws.playPayload(ws.payload, { delay: 0 });
  const core = ws.core('note');

  assert.equal(result.ok, true);
  assert.equal(core.text, '今天开会，你好，');
  assert.deepEqual(core.selection, { start: 8, end: 8 });
  assert.equal(core.history.depth, 1);
  assert.equal(core.history.log[0].meta.compositionId, 'cmp-cjk-001');
  assert.equal(view.last.value, '今天开会，你好，');

  const events = ws.queryTraceEvents({ source: 'go-ime-proxy', version: catalog.payloadVersion });
  assert.ok(events.length >= 6);
  assert.ok(events.some((event) => event.kind === 'candidate.switch'));
  assert.ok(events.some((event) => event.kind === 'punctuation.convert'));
});

test('取消场景通过代理载荷恢复原选区且历史为空', async () => {
  const { ws, view } = makeWorkspace();
  const scene = sceneById('cancel-restore');
  ws.prepareScene(scene, payloadFor(scene));
  const result = await ws.playPayload(ws.payload, { delay: 0 });
  const core = ws.core('note');

  assert.equal(result.ok, true);
  assert.equal(core.text, '请输入：');
  assert.deepEqual(core.selection, { start: 4, end: 4 });
  assert.equal(core.history.depth, 0);
  assert.equal(view.last.value, '请输入：');
  assert.deepEqual(view.last.selection, { start: 4, end: 4 });
});

test('失败步骤冻结带来源版本位置的只读记录，恢复沿用最终确认', async () => {
  const { ws } = makeWorkspace();
  const scene = sceneById('failure-readonly-resume');
  ws.prepareScene(scene, payloadFor(scene));
  const result = await ws.playPayload(ws.payload, { delay: 0 });

  assert.equal(result.ok, false);
  assert.equal(result.failedIndex, 3);
  const records = ws.queryRecords({});
  assert.equal(records.length, 1);
  const record = records[0];
  assert.equal(record.status, 'read-only');
  assert.equal(record.source, 'go-ime-proxy');
  assert.equal(record.version, catalog.payloadVersion);
  assert.match(record.failureLocation.path, /frames\[3\]/);
  assert.equal(Object.isFrozen(record), true);

  const filtered = ws.queryRecords({ source: 'go-ime-proxy', text: 'frames[3]' });
  assert.equal(filtered.length, 1);

  const receipt = ws.resumeRecord(record.recordId);
  const core = ws.core('note');
  assert.equal(core.text, '故障恢复：恢复，');
  assert.deepEqual(core.selection, { start: 8, end: 8 });
  assert.equal(core.history.depth, 1);
  assert.equal(core.history.log[0].meta.kind, 'ime-final-confirmation');
  assert.match(receipt.failureLocation.path, /frames\[3\]/);
  assert.equal(ws.traces.getRecord(record.recordId).status, 'read-only');
  assert.equal(ws.traces.resumes.length, 1);
});

test('粘贴前先结束组合，草稿和粘贴分别进入原子事务', () => {
  const { ws } = makeWorkspace();
  const scene = sceneById('paste-undo-lifecycle');
  ws.prepareScene(scene, payloadFor(scene));
  ws.applyNextFrame();
  assert.equal(ws.core().composition.status, 'active');

  const paste = ws.pasteText('【粘贴】', { source: 'unit-paste' });
  const core = ws.core('note');
  assert.equal(paste.entry.meta.kind, 'paste');
  assert.equal(core.composition, null);
  assert.equal(core.text, '生命周期 临时【粘贴】');
  assert.equal(core.history.depth, 2);
  assert.equal(core.history.log[0].meta.kind, 'ime-composition');
  assert.equal(core.history.log[1].meta.kind, 'paste');
});

test('组合中撤销会把未提交草稿包成一个事务并回退', () => {
  const { ws } = makeWorkspace();
  const core = ws.core('note');
  core.beginComposition({ id: 'undo-cmp', source: 'unit-test', version: 'v1' });
  core.updateComposition({ action: 'update', displayText: '草稿', draft: '草稿', caret: 2 });

  const result = ws.undo({ source: 'unit-undo' });
  assert.equal(result.policy, 'flush-composition-then-undo');
  assert.equal(core.text, '今天开会，');
  assert.equal(core.history.depth, 0);
  assert.equal(core.history.transactionCount, 1);
  assert.equal(core.history.future.length, 1);
  assert.equal(core.history.log[0].meta.kind, 'ime-composition');

  ws.redo();
  assert.equal(core.text, '今天开会，草稿');
});

test('切换字段会密封旧组合，迟到旧帧不能修改新字段', () => {
  const { ws } = makeWorkspace();
  ws.core('note').beginComposition({ id: 'old-field-cmp', source: 'unit-test', version: 'v1' });
  ws.core('note').updateComposition({ action: 'update', displayText: '旧组合', draft: '旧组合', caret: 3 });

  ws.selectField('title', { reason: 'unit-field-switch' });
  assert.equal(ws.activeFieldId, 'title');
  assert.equal(ws.core('note').composition, null);
  assert.equal(ws.core('note').lastComposition.status, 'cancelled');
  assert.equal(ws.core('title').text, '东亚输入法编辑器');

  const stalePayload = ws.normalizePayload({
    fieldId: 'note',
    source: 'stale-late-frame',
    version: 'v1',
    frames: [{ id: 'stale', action: 'composition-update', displayText: 'LATE', draft: 'LATE' }]
  });
  assert.throws(() => ws.applyFrame(stalePayload.frames[0], 0, stalePayload), /COMPOSITION_NOT_ACTIVE/);
  assert.equal(ws.core('title').text, '东亚输入法编辑器');
});

test('locationFromFrame 保留帧索引、动作和路径', () => {
  const location = locationFromFrame({ action: 'commit', fault: { step: 'confirm' } }, 4, 'scene-x');
  assert.equal(location.frameIndex, 4);
  assert.equal(location.path, 'scenes[scene-x].frames[4]');
  assert.equal(location.step, 'confirm');
});
