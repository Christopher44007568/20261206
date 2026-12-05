import test from 'node:test';
import assert from 'node:assert/strict';

import { SearchRouter } from './router.js';
import { canonicalQuery } from './migrate.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeHarness(initialSearch = '', clientOverride) {
  const entries = [];
  const history = {
    pushState: (_state, _title, url) => { entries.push({ kind: 'push', url }); currentSearch = url; },
    replaceState: (_state, _title, url) => { entries.push({ kind: 'replace', url }); currentSearch = url; },
  };
  let currentSearch = initialSearch;
  const location = {
    get search() { return currentSearch; },
    set search(value) { currentSearch = value; },
  };
  const client = clientOverride || {
    search: async (state, requestId) => ({
      requestId,
      results: [{ id: 'item-1', title: state.keyword || 'empty' }],
    }),
  };
  const router = new SearchRouter({ client, historyRef: history, locationRef: location });
  return { router, history, location, entries };
}

test('init normalizes a legacy URL via replaceState only', async () => {
  const { router, entries, location } = makeHarness('?q=shoes&fq=color:red&rows=50');
  await router.init();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'replace');
  assert.ok(entries[0].url.startsWith('?v=2&q=shoes'));
  assert.equal(location.search, entries[0].url);
  assert.equal(router.state.keyword, 'shoes');
});

test('identical canonical updates skip network and history', async () => {
  const { router, entries } = makeHarness('?v=2&q=same&size=20');
  await router.init();
  const before = entries.length;
  await router.update({ keyword: 'same' }, 'keyword-submit');
  assert.equal(entries.length, before);
  assert.deepEqual(router.tracker.skipReasons(), ['identical-canonical-url']);
});

test('user changes push exactly one history entry each', async () => {
  const { router, entries } = makeHarness('?v=2&size=20');
  await router.init();
  await router.update({ keyword: 'phone' }, 'keyword-submit');
  await router.update({ facets: [{ field: 'color', value: 'red' }] }, 'facet-toggle');
  const pushes = entries.filter((e) => e.kind === 'push');
  assert.equal(pushes.length, 2);
});

test('failure keeps the entered query and returns branch candidates', async () => {
  const failingClient = {
    search: async () => {
      throw {
        code: 'timeout',
        message: 'boom',
        candidates: [{ id: 'retry', label: '重试', keepsInput: true }],
      };
    },
  };
  const { router } = makeHarness('?v=2&q=keepme&size=20', failingClient);
  await router.init();
  assert.equal(router.state.keyword, 'keepme');
  const failed = router.tracker.events.find((e) => e.type === 'request_failed');
  assert.ok(failed);
  assert.equal(failed.keepsInput, true);
  assert.equal(failed.candidates.length, 1);
});

test('superseded requests produce cancellation traces', async () => {
  const slowClient = {
    search: (_state, requestId) => new Promise((resolve) =>
      setImmediate(() => resolve({ requestId, results: [] }))),
  };
  const { router } = makeHarness('?v=2&q=a&size=10', slowClient);
  const first = router.init();
  await router.update({ keyword: 'b' }, 'keyword-submit');
  const canceled = router.tracker.canceledTraces();
  assert.equal(canceled.length, 1);
  assert.match(canceled[0].reason, /superseded/);
  await first;
  await flush();
});

test('late results are discarded at the dependency boundary', async () => {
  const inflight = [];
  const racyClient = {
    search: (_state, requestId) => new Promise((resolve) => inflight.push({ requestId, resolve })),
  };
  const { router } = makeHarness('?v=2&q=first&f=color:red&size=10', racyClient);
  router.init();
  await flush();
  const secondRun = router.update({ keyword: 'second' }, 'keyword-submit');
  await flush();
  const first = inflight[0];
  const second = inflight[1];
  second.resolve({ results: [{ id: 'new' }] });
  await flush();
  first.resolve({ results: [{ id: 'stale' }] });
  await secondRun;
  await flush();
  const late = router.tracker.events.find((e) => e.type === 'late_result');
  assert.ok(late);
  assert.equal(late.action, 'discarded');
  assert.ok(late.boundary.includes('keyword'));
});

test('background changes during a request are deferred with a boundary', async () => {
  let resolveReq;
  const client = { search: () => new Promise((resolve) => { resolveReq = resolve; }) };
  const { router } = makeHarness('?v=2&q=bg&size=10', client);
  const initRun = router.init();
  await flush();
  router.noteBackgroundChange({ source: 'inventory' });
  const bg = router.tracker.events.find((e) => e.type === 'background_change');
  assert.equal(bg.action, 'deferred');
  assert.ok(bg.boundary.length > 0);
  resolveReq({ results: [] });
  await initRun;
  await flush();
  assert.ok(router.tracker.events.some((e) => e.type === 'background_applied'));
});

test('popstate re-queries without pushing history', async () => {
  const { router, entries, location } = makeHarness('?v=2&q=old&size=20');
  await router.init();
  location.search = `?${canonicalQuery({ keyword: 'new', facets: [], size: 50, page: 1, scroll: '' })}`;
  await router.onPopState();
  assert.equal(router.state.keyword, 'new');
  assert.equal(router.state.size, 50);
  assert.ok(entries.every((e) => e.kind === 'replace'));
});
