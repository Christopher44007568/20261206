import { ReaderPrefs } from './prefs.js';
import { LedgerClient, orderRows } from './ledger-client.js';
import { renderLedgerPanel } from './view.js';
import { mountLab } from './lab.js';
import { mountReader, mountShelf } from './reader.js';

// Tiny synchronous event bus for trace/refresh fan-out across persistent views.
const bus = {
  listeners: new Set(),
  on(event, fn) {
    const entry = { event, fn };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  },
  emit(event, payload) {
    for (const item of [...this.listeners]) {
      if (item.event === event) {
        try { item.fn(payload); } catch { /* wiring must stay alive */ }
      }
    }
  },
};

const prefs = new ReaderPrefs(globalThis.localStorage);
const ledger = new LedgerClient('');
const root = document.getElementById('view-root');

// ---- Persistent shell form: bindings live outside every lazy module ----
const formControls = {
  fontSize: document.getElementById('pref-font-size'),
  theme: document.getElementById('pref-theme'),
  lineHeight: document.getElementById('pref-line-height'),
  book: document.getElementById('pref-book'),
  category: document.getElementById('pref-category'),
  note: document.getElementById('pref-note'),
  keepScroll: document.getElementById('pref-keep-scroll'),
};
const summaryEl = document.getElementById('prefs-summary');

function syncFormFromPrefs() {
  const state = prefs.get();
  for (const [key, el] of Object.entries(formControls)) {
    if (!el) continue;
    if (key === 'keepScroll') {
      if (el.checked !== state.keepScroll) el.checked = state.keepScroll;
    } else if (el.value !== String(state[key])) {
      el.value = String(state[key]);
    }
  }
  summaryEl.textContent = prefs.summary();
  document.documentElement.dataset.theme = state.theme;
}

function bindField(key, eventName = 'change') {
  const el = formControls[key];
  if (!el) return;
  el.addEventListener(eventName, () => {
    prefs.update({ [key]: key === 'keepScroll' ? el.checked : el.value });
  });
}
bindField('fontSize');
bindField('theme');
bindField('lineHeight');
bindField('book');
bindField('category');
bindField('note', 'input');
bindField('keepScroll');
document.getElementById('reset-prefs').addEventListener('click', () => prefs.reset());
prefs.subscribe(syncFormFromPrefs);
syncFormFromPrefs();

// Scroll memory for the "记住滚动位置" preference.
const SCROLL_KEY = 'uid5-0034-scroll';
let scrollSaveTimer = null;
globalThis.addEventListener('scroll', () => {
  if (!prefs.get().keepScroll) return;
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => {
    try { globalThis.localStorage.setItem(SCROLL_KEY, String(globalThis.scrollY)); } catch { /* ignore */ }
  }, 200);
}, { passive: true });
if (prefs.get().keepScroll) {
  const saved = Number(globalThis.localStorage.getItem(SCROLL_KEY) || 0);
  if (saved > 0) globalThis.requestAnimationFrame(() => globalThis.scrollTo(0, saved));
}
prefs.subscribe((state) => {
  if (!state.keepScroll) {
    try { globalThis.localStorage.removeItem(SCROLL_KEY); } catch { /* ignore */ }
  }
});

// ---- Persistent view containers: the lab survives route round-trips ----
root.innerHTML = '<div id="lab-mount"></div><div id="route-mount" hidden></div>';
const labMount = document.getElementById('lab-mount');
const routeMount = document.getElementById('route-mount');
const lab = mountLab(labMount, { prefs, ledger, bus });

const readerCache = new Map();
let shelfSlot = null;

function ensureReader(key) {
  let entry = readerCache.get(key);
  if (!entry) {
    const slot = document.createElement('div');
    slot.dataset.readerSlot = key;
    routeMount.appendChild(slot);
    const reader = mountReader(slot, key, { prefs, ledger, bus });
    entry = { slot, reader };
    readerCache.set(key, entry);
  }
  return entry;
}

function ensureShelf() {
  if (!shelfSlot) {
    shelfSlot = document.createElement('div');
    shelfSlot.dataset.shelfSlot = '1';
    routeMount.appendChild(shelfSlot);
    mountShelf(shelfSlot, prefs);
  }
  return shelfSlot;
}

const navLinks = [...document.querySelectorAll('.main-nav a')];
function setNavActive(route) {
  for (const link of navLinks) link.classList.toggle('nav-active', link.dataset.route === route);
}

function renderRoute() {
  const hash = globalThis.location.hash || '#/lazy-error';
  const readMatch = hash.match(/^#\/read\/(tech|literature|history)$/);
  if (readMatch) {
    const key = readMatch[1];
    labMount.hidden = true;
    routeMount.hidden = false;
    for (const [slotKey, entry] of readerCache) entry.slot.hidden = slotKey !== key;
    if (shelfSlot) shelfSlot.hidden = true;
    const entry = ensureReader(key);
    entry.slot.hidden = false;
    setNavActive(key);
    bus.emit('trace', { at: Date.now(), tone: 'info', text: `[router] 进入 #/read/${key}，按需加载路由模块` });
    return;
  }
  if (hash === '#/shelf') {
    labMount.hidden = true;
    routeMount.hidden = false;
    for (const entry of readerCache.values()) entry.slot.hidden = true;
    const shelf = ensureShelf();
    shelf.hidden = false;
    setNavActive('shelf');
    return;
  }
  labMount.hidden = false;
  routeMount.hidden = true;
  setNavActive('lazy-error');
}
globalThis.addEventListener('hashchange', renderRoute);
renderRoute();

// ---- Mock server health + ordered ledger polling ----
const serverBadge = document.querySelector('[data-testid="server-status-badge"]');
async function refreshHealth() {
  try {
    const response = await fetch('/api/health', { headers: { Accept: 'application/json' } });
    const health = await response.json();
    serverBadge.textContent = `Mock server 已连接 · ${health.name} · 代码 ${health.codeVersion}`;
    serverBadge.classList.remove('is-offline');
    return true;
  } catch {
    serverBadge.textContent = 'Mock server 未连接（请启动 Go server）';
    serverBadge.classList.add('is-offline');
    return false;
  }
}

const ledgerPanel = document.getElementById('ledger-panel');
async function refreshLedger() {
  let payload;
  try {
    payload = await ledger.ledger();
  } catch {
    ledgerPanel.innerHTML = '<p class="ledger-empty" data-testid="ledger-empty">账本暂时不可用。</p>';
    return;
  }
  renderLedgerPanel(ledgerPanel, { order: orderRows(payload) });
  const records = payload.records || [];
  lab.controllers.a.applyLedgerRecords(records);
  lab.controllers.b.applyLedgerRecords(records);
  for (const entry of readerCache.values()) {
    entry.reader.controller.applyLedgerRecords(records);
  }
}

let healthTicks = 0;
setInterval(() => {
  void refreshLedger();
  healthTicks += 1;
  if (healthTicks % 5 === 0) void refreshHealth();
}, 1200);
bus.on('ledger-refresh', () => { void refreshLedger(); });
void refreshHealth().then(() => void refreshLedger());

// ---- Verification hook used by Playwright E2E and QA tooling ----
globalThis.__LRR__ = {
  uid: '5-0034',
  prefs,
  ledger,
  bus,
  lab,
  readers: readerCache,
  router: { renderRoute, go: (hash) => { globalThis.location.hash = hash; } },
  refreshLedger: () => refreshLedger(),
  refreshHealth: () => refreshHealth(),
};
