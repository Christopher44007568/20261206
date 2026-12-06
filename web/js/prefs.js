import {
  PREFS_STORAGE_KEY, BOOK_OPTIONS, CATEGORY_OPTIONS, THEME_OPTIONS, optionLabel,
} from './config.js';

export const DEFAULT_PREFS = Object.freeze({
  fontSize: '20',
  theme: 'dark',
  lineHeight: '1.8',
  book: 'history',
  category: 'tech',
  note: '保留批注-UID5-0034',
  keepScroll: true,
});

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

// ReaderPrefs owns the persistent shell form state. It lives outside every
// lazy module controller, so rebuilding a module or changing routes never clears
// the user's selections.
export class ReaderPrefs {
  constructor(storage) {
    this.storage = storage === undefined ? (globalThis.localStorage || memoryStorage()) : storage;
    this.listeners = new Set();
    this.state = this.#load();
  }

  #load() {
    try {
      const raw = this.storage?.getItem(PREFS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_PREFS };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_PREFS, ...parsed, keepScroll: parsed.keepScroll !== false };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  #persist() {
    try {
      this.storage?.setItem(PREFS_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Storage may be unavailable (private mode / Node tests); state still works.
    }
  }

  get() {
    return { ...this.state };
  }

  update(patch) {
    this.state = { ...this.state, ...patch };
    this.#persist();
    for (const fn of this.listeners) {
      try { fn(this.get()); } catch { /* listener errors must not break binding */ }
    }
  }

  reset() {
    this.state = { ...DEFAULT_PREFS };
    this.#persist();
    for (const fn of this.listeners) fn(this.get());
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Human-readable snapshot rendered in the form summary and used by E2E checks.
  summary() {
    const s = this.state;
    const theme = optionLabel(THEME_OPTIONS, s.theme);
    const book = optionLabel(BOOK_OPTIONS, s.book);
    const category = optionLabel(CATEGORY_OPTIONS, s.category);
    return `字号 ${s.fontSize}px · 主题 ${theme} · 行距 ${s.lineHeight} / ` +
      `当前书 ${book} · 分类 ${category} / ` +
      `批注 ${String(s.note || '').length} 字：「${s.note || ''}」 · ` +
      `记住滚动 ${s.keepScroll ? '是' : '否'}（模块重建不影响）`;
  }

  // CSS variables applied to article/reader roots so preferences reach lazy
  // module content without the module owning the values.
  applyTo(element) {
    if (!element) return;
    element.style.setProperty('--reader-font-size', `${this.state.fontSize}px`);
    element.style.setProperty('--reader-line-height', String(this.state.lineHeight));
    element.dataset.theme = this.state.theme;
  }
}
