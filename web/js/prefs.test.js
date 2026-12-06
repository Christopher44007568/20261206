import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReaderPrefs, DEFAULT_PREFS } from './prefs.js';
import { PREFS_STORAGE_KEY } from './config.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

test('default prefs match the UID5-0034 shell form', () => {
  const prefs = new ReaderPrefs(memoryStorage());
  const state = prefs.get();
  assert.equal(state.fontSize, '20');
  assert.equal(state.theme, 'dark');
  assert.equal(state.book, 'history');
  assert.equal(state.category, 'tech');
  assert.equal(state.note, '保留批注-UID5-0034');
  assert.equal(state.keepScroll, true);
});

test('updates persist to storage and notify subscribers', () => {
  const storage = memoryStorage();
  const prefs = new ReaderPrefs(storage);
  const seen = [];
  prefs.subscribe((state) => seen.push(state.note));
  prefs.update({ fontSize: '24', note: '表单保留断言：重试前后一致' });
  assert.equal(prefs.get().fontSize, '24');
  assert.deepEqual(seen, ['表单保留断言：重试前后一致']);
  const persisted = JSON.parse(storage.getItem(PREFS_STORAGE_KEY));
  assert.equal(persisted.fontSize, '24');
  assert.equal(persisted.note, '表单保留断言：重试前后一致');
  // A new store instance restores the same selections.
  const restored = new ReaderPrefs(storage);
  assert.equal(restored.get().fontSize, '24');
  assert.equal(restored.get().theme, 'dark');
});

test('summary contains every preserved selection with exact note length', () => {
  const prefs = new ReaderPrefs(memoryStorage());
  prefs.update({ fontSize: '24' });
  const summary = prefs.summary();
  assert.match(summary, /字号 24px · 主题 深色 · 行距 1\.8/);
  assert.match(summary, /当前书 《历史长卷》 · 分类 科技/);
  assert.match(summary, /批注 14 字：「保留批注-UID5-0034」/);
  assert.match(summary, /记住滚动 是（模块重建不影响）/);
});

test('reset restores defaults and applyTo sets CSS variables', () => {
  const prefs = new ReaderPrefs(memoryStorage());
  prefs.update({ fontSize: '16', theme: 'light', keepScroll: false });
  prefs.reset();
  assert.deepEqual(prefs.get(), { ...DEFAULT_PREFS });
  const element = { style: { setProperty: () => {} }, dataset: {} };
  let captured = {};
  element.style.setProperty = (name, value) => { captured[name] = value; };
  prefs.applyTo(element);
  assert.equal(captured['--reader-font-size'], '20px');
  assert.equal(captured['--reader-line-height'], '1.8');
  assert.equal(element.dataset.theme, 'dark');
});
