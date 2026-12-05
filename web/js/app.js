import { SearchClient } from './client.js';
import { SearchRouter } from './router.js';
import { canonicalQuery } from './migrate.js';

const FACET_OPTIONS = [
  { field: 'color', values: ['red', 'blue', 'green'] },
  { field: 'brand', values: ['acme', 'globex'] },
];

const $ = (id) => document.getElementById(id);

const client = new SearchClient({ mode: 'local', scenario: 'ok', latencyMs: 300 });
const router = new SearchRouter({ client });

function facetsFromForm() {
  const facets = [];
  document.querySelectorAll('input[data-facet]:checked').forEach((input) => {
    const [field, value] = input.dataset.facet.split(':');
    facets.push({ field, value });
  });
  return facets;
}

function bindControls() {
  $('search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    router.update({ keyword: $('keyword').value.trim(), page: 1 }, 'keyword-submit');
  });

  document.querySelectorAll('input[data-facet]').forEach((input) => {
    input.addEventListener('change', () => {
      router.update({ facets: facetsFromForm(), page: 1 }, 'facet-toggle');
    });
  });

  $('size-select').addEventListener('change', (event) => {
    router.update({ size: Number(event.target.value), page: 1 }, 'page-size');
  });

  $('prev-page').addEventListener('click', () => {
    router.update({ page: Math.max(1, router.state.page - 1) }, 'page-prev');
  });
  $('next-page').addEventListener('click', () => {
    router.update({ page: router.state.page + 1 }, 'page-next');
  });

  $('scenario-select').addEventListener('change', (event) => {
    client.setScenario(event.target.value);
    $('scenario-note').textContent = `当前场景：${event.target.value}`;
  });
  $('mode-select').addEventListener('change', (event) => {
    client.setMode(event.target.value);
  });
  $('retry-btn').addEventListener('click', () => {
    router.runSearch({ reason: 'manual-retry' });
  });
  $('bg-btn').addEventListener('click', () => {
    router.noteBackgroundChange({ source: 'inventory', at: new Date().toISOString() });
  });
  $('copy-link').addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}?${canonicalQuery(router.state)}`;
    await navigator.clipboard.writeText(url);
    $('copy-link').textContent = '已复制：链接可复现当前结果';
    setTimeout(() => { $('copy-link').textContent = '复制可复现链接'; }, 1600);
  });

  window.addEventListener('popstate', () => router.onPopState());
}

function syncControls(state) {
  $('keyword').value = state.keyword || '';
  $('size-select').value = String(state.size);
  $('page-label').textContent = `第 ${state.page} 页`;
  document.querySelectorAll('input[data-facet]').forEach((input) => {
    const [field, value] = input.dataset.facet.split(':');
    input.checked = (state.facets || []).some((f) => f.field === field && f.value === value);
  });
  $('canonical-link').textContent = `?${canonicalQuery(state)}`;
}

function renderResults(snapshot) {
  const { state, results = [], loading, error, warnings = [] } = snapshot;
  $('status').textContent = loading ? '加载中…' : `${results.length} 条结果（每页 ${state.size}）`;

  const warnBox = $('warnings');
  warnBox.innerHTML = '';
  for (const w of warnings) {
    const li = document.createElement('li');
    li.textContent = `参数 ${w.param}=${w.value} 已${w.dropped ? '丢弃' : '忽略版本标记'}：${w.reason}`;
    warnBox.appendChild(li);
  }

  const errBox = $('error-box');
  errBox.hidden = !error;
  if (error) {
    $('error-text').textContent = `${error.code}: ${error.message}（已保留输入与当前路由）`;
    const cand = $('candidates');
    cand.innerHTML = '';
    (error.candidates || []).forEach((c) => {
      const li = document.createElement('li');
      li.textContent = `${c.label} — ${c.keepsInput ? '保留查询' : ''}`;
      cand.appendChild(li);
    });
  }

  const list = $('results');
  list.innerHTML = '';
  results.forEach((item, idx) => {
    const li = document.createElement('li');
    li.id = item.id;
    li.textContent = `${item.id} · ${item.title}${item.facets ? ` · ${item.facets}` : ''}`;
    list.appendChild(li);
  });
  if (snapshot.scrollTo) {
    const anchor = document.getElementById(snapshot.scrollTo);
    if (anchor) anchor.scrollIntoView({ block: 'center' });
  }
}

function renderTracker(snapshot) {
  const box = $('trace');
  box.innerHTML = '';
  for (const event of snapshot.events.slice().reverse()) {
    const li = document.createElement('li');
    const detail = event.reason || event.action || event.boundary?.join('|') || event.code || '';
    li.textContent = `#${event.seq} ${event.type} ${detail}`;
    box.appendChild(li);
  }
  const canceled = router.tracker.canceledTraces();
  const skips = router.tracker.skipReasons();
  const boundaries = router.tracker.boundaries();
  $('summary').textContent =
    `取消轨迹 ${canceled.length} 条；跳过原因：${skips.join('、') || '无'}；依赖边界事件 ${boundaries.length} 条`;
}

function renderFacetOptions() {
  const box = $('facet-options');
  for (const group of FACET_OPTIONS) {
    for (const value of group.values) {
      const id = `facet-${group.field}-${value}`;
      const label = document.createElement('label');
      label.htmlFor = id;
      label.innerHTML =
        `<input id="${id}" type="checkbox" data-facet="${group.field}:${value}"> ${group.field}:${value}`;
      box.appendChild(label);
    }
  }
}

renderFacetOptions();
bindControls();
router.subscribe((snapshot) => {
  if (snapshot.state) syncControls(snapshot.state);
  renderResults(snapshot);
  renderTracker(snapshot);
});
router.init();
