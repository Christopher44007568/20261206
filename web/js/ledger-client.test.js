import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LedgerClient, findRealOutcome, reconcileView, orderRows } from './ledger-client.js';

const records = [
  { seq: 1, module: 'drill-a', phase: 'plan', state: 'done', cycleToken: 'cycle-a-1', requestId: 'req-old', status: 200, kind: 'ok' },
  { seq: 2, module: 'drill-a', phase: 'content', state: 'done', cycleToken: 'cycle-a-1', requestId: 'req-late', status: 200, kind: 'ok', resultToken: 'REAL-OK-3f2e9995', clientCanceled: true },
  { seq: 3, module: 'drill-b', phase: 'content', state: 'done', cycleToken: 'cycle-b-1', requestId: 'req-b', status: 200, kind: 'ok', resultToken: 'REAL-drill-b-0004' },
  { seq: 4, module: 'drill-a', phase: 'content', state: 'pending', cycleToken: 'cycle-a-2', requestId: 'req-new', status: 0 },
];

test('findRealOutcome pairs by cycle token and returns the completed real result', () => {
  const rec = findRealOutcome(records, { cycleToken: 'cycle-a-1', module: 'drill-a' });
  assert.equal(rec.resultToken, 'REAL-OK-3f2e9995');
  assert.equal(rec.clientCanceled, true);
});

test('findRealOutcome falls back to requestId and ignores pending records', () => {
  assert.equal(findRealOutcome(records, { requestId: 'req-b' }).resultToken, 'REAL-drill-b-0004');
  assert.equal(findRealOutcome(records, { cycleToken: 'cycle-a-2' }), null);
  assert.equal(findRealOutcome(records, { cycleToken: 'missing' }), null);
});

test('reconcileView renders the same real token and cancel suffix', () => {
  const view = reconcileView(records[1]);
  assert.equal(view.token, 'REAL-OK-3f2e9995');
  assert.equal(view.canceled, true);
  assert.match(view.statusText, /成功 · REAL-OK-3f2e9995（请求被取消）/);
  const empty = reconcileView(null);
  assert.equal(empty.statusText, '暂无');
  assert.equal(orderRows({ order: [{ seq: 9, label: 'x', status: 502 }] })[0].seq, 9);
});

test('LedgerClient builds filtered URLs and parses JSON', async () => {
  let capturedUrl = '';
  const fetchImpl = async (url) => {
    capturedUrl = url;
    return { ok: true, json: async () => ({ records: [] }) };
  };
  const client = new LedgerClient('http://127.0.0.1:1', fetchImpl);
  await client.ledger({ script: 'auto-fail', module: 'drill-a' });
  assert.match(capturedUrl, /\/api\/ledger\?/);
  assert.match(capturedUrl, /script=auto-fail/);
  assert.match(capturedUrl, /module=drill-a/);
});
