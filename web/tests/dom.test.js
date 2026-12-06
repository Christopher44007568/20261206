import test from 'node:test';
import assert from 'node:assert/strict';

import { CompositionController, Phase } from '../js/composition.js';
import { validateForm } from '../js/validator.js';
import { mapToSelection } from '../js/position.js';

// 极简假输入框：实现 app.js 依赖的 EventTarget 与 value/classList/选区接口。
class FakeInput {
  constructor(fieldId) {
    this.dataset = { fieldId };
    this.value = '';
    this.selection = null;
    this.classList = new Set();
    this.target = this;
  }

  addEventListener(type, fn) {
    this[`on:${type}`] = fn;
  }

  dispatch(type, event = {}) {
    const fn = this[`on:${type}`];
    if (!fn) return;
    fn({ target: this, isComposing: false, data: event.data, key: event.key,
      inputType: event.inputType, ...event });
  }

  setSelectionRange(start, end) {
    this.selection = { start, end };
  }

  focus() {}
  removeAttribute() {}
  setAttribute() {}
}

// 复刻 app.js 中与单个输入框相关的事件接线逻辑（无 DOM 渲染部分）。
function wire(input, ime, values, rules, errorsRef) {
  input.addEventListener('focus', () => ime.focusField(input.dataset.fieldId));
  input.addEventListener('compositionstart', () => {
    ime.startComposition(input.dataset.fieldId, input.value);
    input.classList.add('composing');
  });
  input.addEventListener('compositionupdate', (e) => ime.updateComposition(e.data));
  input.addEventListener('compositionend', () => {
    input.classList.delete('composing');
    const committed = ime.commit(input.value);
    if (committed) {
      values[committed.fieldId] = committed.value;
      input.value = committed.value;
    }
    if (!ime.isComposing()) errorsRef.current = validateForm(values, rules);
  });
  input.addEventListener('input', (e) => {
    if (e.isComposing || ime.isComposing()) return;
    values[input.dataset.fieldId] = input.value;
    errorsRef.current = validateForm(values, rules);
  });
  input.addEventListener('blur', () => {
    if (ime.isComposing()) ime.endComposition('blur');
  });
}

const rules = [
  { fieldId: 'title', label: '标题', required: true, minRunes: 2, maxRunes: 5,
    pattern: '[\\p{Script=Han}]*', patternHint: '仅汉字' },
  { fieldId: 'memo', label: '备注', required: false, minRunes: 0, maxRunes: 10 },
];

test('DOM 集成：半截组合不写入值也不产生错误，提交后才校验', () => {
  const ime = new CompositionController();
  const values = { title: '', memo: '' };
  const errorsRef = { current: {} };
  const title = new FakeInput('title');
  wire(title, ime, values, rules, errorsRef);

  title.dispatch('focus');
  title.dispatch('compositionstart');
  title.value = 'n';
  title.dispatch('compositionupdate', { data: 'n' });
  title.dispatch('input', { isComposing: true });

  assert.equal(ime.phase, Phase.COMPOSING);
  assert.equal(values.title, ''); // 半截输入未进入字段值
  assert.deepEqual(errorsRef.current, {}); // 未触发校验
  assert.ok(title.classList.has('composing'));

  title.value = '你好';
  title.dispatch('compositionend');
  assert.equal(values.title, '你好');
  assert.equal(ime.phase, Phase.IDLE);
  assert.deepEqual(errorsRef.current, {}); // 合法提交无错误
});

test('DOM 集成：切字段先结束旧组合且归属正确', () => {
  const ime = new CompositionController();
  const values = { title: '', memo: '' };
  const errorsRef = { current: {} };
  const title = new FakeInput('title');
  const memo = new FakeInput('memo');
  wire(title, ime, values, rules, errorsRef);
  wire(memo, ime, values, rules, errorsRef);

  title.dispatch('focus');
  title.dispatch('compositionstart');
  title.value = 'ni';
  title.dispatch('compositionupdate', { data: 'ni' });

  memo.dispatch('focus'); // focusField 内部结束 title 的组合
  assert.equal(ime.activeField, 'memo');
  assert.equal(ime.phase, Phase.IDLE);
  assert.equal(ime.getDraft('title'), 'ni');
});

test('DOM 集成：错误选区经码点->UTF16 映射定位到正确字符', () => {
  const values = { title: '汉😀字', memo: '' };
  const errors = validateForm(values, rules);
  assert.equal(errors.title.index, 1);
  const domPos = mapToSelection(values.title, errors.title.index);
  assert.equal(domPos, 1); // 码点 1（emoji）的 UTF-16 起始偏移
  assert.equal(mapToSelection(values.title, 2), 3); // 码点 2（字）在代理对之后
});
