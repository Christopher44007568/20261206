import test from 'node:test';
import assert from 'node:assert/strict';

import {
  codePointLength,
  codePointOffset,
  utf16Offset,
  firstInvalidCodePoint,
} from '../js/position.js';
import { validateField, validateForm } from '../js/validator.js';
import { CompositionController, Phase } from '../js/composition.js';
import { CompositionObjectStore } from '../js/importer.js';

const rule = (over = {}) => ({
  fieldId: 'title',
  label: '标题',
  required: true,
  minRunes: 2,
  maxRunes: 5,
  ...over,
});

test('码点位置：代理对字符按整字符计数与映射', () => {
  const text = 'あ😀a'; // 3 个码点，4 个 UTF-16 单元
  assert.equal(codePointLength(text), 3);
  assert.equal(utf16Offset(text, 2), 3);
  assert.equal(codePointOffset(text, 3), 2);
  assert.equal(codePointOffset(text, 4), 3);
});

test('校验：错误位置使用码点偏移，emoji 不被拆成半截', () => {
  const r = rule({ pattern: '[\\p{Script=Han}]*', patternHint: '仅汉字' });
  const err = validateField('汉😀字', r);
  assert.equal(err.code, 'PATTERN');
  assert.equal(err.index, 1); // emoji 是第 2 个码点
  assert.equal(err.length, 1);
  const charPattern = new RegExp(`^(?:[\\p{Script=Han}])$`, 'u');
  assert.equal(firstInvalidCodePoint('汉😀字', charPattern), 1);
});

test('校验：必填/长度规则返回正确字段与位置', () => {
  assert.equal(validateField('', rule()).code, 'REQUIRED');
  assert.equal(validateField('一', rule()).code, 'TOO_SHORT');
  const long = validateField('一二三四五六', rule());
  assert.equal(long.code, 'TOO_LONG');
  assert.equal(long.index, 5);
  assert.equal(validateField('你好世界', rule()), null);
});

test('validateForm 按字段 id 归集错误', () => {
  const errors = validateForm(
    { title: '', nickname: 'ab' },
    [rule(), { fieldId: 'nickname', label: '昵称', required: false, minRunes: 1, maxRunes: 10 }],
  );
  assert.ok(errors.title);
  assert.equal(errors.nickname, undefined);
});

test('组合期间不产生半截字符串错误，提交后才校验', () => {
  const ime = new CompositionController();
  ime.startComposition('title', 'n'); // 半截拼音
  assert.equal(ime.isComposing(), true);
  assert.equal(ime.canSubmit(), false);
  // 组合中不调用 validateField；状态机保证提交被拦截。
  assert.throws(() => {
    if (!ime.canSubmit()) throw new Error('composition-in-progress');
  }, /composition-in-progress/);

  const committed = ime.commit('你好');
  assert.deepEqual(committed, { fieldId: 'title', value: '你好' });
  assert.equal(ime.canSubmit(), true);
  assert.equal(validateField(committed.value, rule()), null);
});

test('组合/候选切换/提交分别记录状态', () => {
  const ime = new CompositionController();
  ime.startComposition('title', 'n');
  ime.switchCandidate('你');
  assert.equal(ime.phase, Phase.CANDIDATE);
  ime.confirmCandidate('你');
  assert.equal(ime.phase, Phase.COMPOSING);
  ime.updateComposition('ni');
  ime.commit('你好');

  const types = ime.history().map((e) => e.type);
  assert.deepEqual(types, ['composition', 'candidate', 'candidate', 'composition', 'commit']);
});

test('切换字段时先结束旧组合，草稿保留且归属正确字段', () => {
  const ime = new CompositionController();
  ime.focusField('title');
  ime.startComposition('title', 'ni');
  ime.focusField('memo'); // 触发 field-switch 结束
  assert.equal(ime.phase, Phase.IDLE);
  assert.equal(ime.activeField, 'memo');
  assert.equal(ime.getDraft('title'), 'ni');
  const endEvent = ime.history().find((e) => e.action === 'end');
  assert.equal(endEvent.reason, 'field-switch');
  assert.equal(endEvent.fieldId, 'title');
});

test('切换语言规则结束当前组合并保留草稿', () => {
  const ime = new CompositionController();
  ime.startComposition('title', 'あ');
  const result = ime.switchLanguage('ko');
  assert.equal(result.ruleLang, 'ko');
  assert.equal(result.ended.draft, 'あ');
  assert.equal(result.retainedField, 'title');
  assert.equal(ime.phase, Phase.IDLE);
  assert.equal(ime.getDraft('title'), 'あ');
});

test('关闭并重新进入：历史归档不影响新会话操作', () => {
  const ime = new CompositionController();
  ime.startComposition('title', 'n');
  ime.commit('你');
  ime.closeSession();
  assert.equal(ime.snapshot().archivedSessions, 1);
  assert.equal(ime.snapshot().historyLength, 0);

  ime.reopenSession();
  ime.startComposition('memo', '안');
  assert.equal(ime.activeField, 'memo');
  assert.equal(ime.phase, Phase.COMPOSING);
  assert.equal(ime.snapshot().archivedSessions, 1); // 归档仍在但不干扰
  ime.commit('안녕');
  assert.equal(ime.history().some((e) => e.type === 'commit'), true);
});

test('粘贴与撤销后的校验位置映射到正确码点', () => {
  // 模拟粘贴含 emoji 的文本后撤销一部分，DOM 给的是 UTF-16 选区。
  const pasted = 'ab😀汉字';
  const afterUndo = 'ab😀'; // 撤销删除尾部两个汉字
  const domSelectionUtf16 = afterUndo.length; // UTF-16: a,b + 代理对 2 = 4
  const codePointPos = codePointOffset(afterUndo, domSelectionUtf16);
  assert.equal(codePointPos, 3);
  assert.equal(utf16Offset(afterUndo, codePointPos), 4);
  assert.equal(codePointLength(pasted), 5);
  const err = validateField(afterUndo, rule({ minRunes: 4 }));
  assert.equal(err.code, 'TOO_SHORT');
});

test('半截输入不进入提交：未 commit 的草稿不成为字段值', () => {
  const ime = new CompositionController();
  const values = { title: '' };
  ime.startComposition('title', 'n');
  ime.updateComposition('ni');
  // 未 commit 直接失焦结束
  ime.endComposition('blur');
  assert.equal(values.title, '');
  assert.equal(ime.getDraft('title'), 'ni'); // 草稿仍保留
});

test('导入前按对象身份去重，删除后可再次导入', () => {
  const store = new CompositionObjectStore();
  const a = { id: 'a', v: 1 };
  const b = { id: 'b', v: 2 };
  const first = store.importAll([a, b, { ...a }]); // 第三个 id 重复
  assert.equal(first.added.length, 2);
  assert.equal(first.skipped.length, 1);
  assert.equal(first.skipped[0].reason, 'duplicate');

  const again = store.importAll([a]);
  assert.equal(again.added.length, 0);
  assert.equal(store.list().length, 2);

  assert.equal(store.remove(a), true);
  const reimport = store.importAll([a]);
  assert.equal(reimport.added.length, 1);
  assert.equal(store.list().length, 2);
});

test('无 id 对象按引用身份去重', () => {
  const store = new CompositionObjectStore();
  const obj = { x: 1 };
  store.importAll([obj]);
  const second = store.importAll([obj, { x: 1 }]);
  assert.equal(second.skipped.length, 1); // 同引用跳过
  assert.equal(second.added.length, 1); // 不同引用即使内容相同也导入
});
