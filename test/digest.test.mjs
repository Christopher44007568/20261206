import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  fnv1a32,
  hashHex,
  computeChunk,
  planChunks,
  planInput,
  inputFingerprint,
  diffInputs,
  defaultInput,
  formatUnitId,
} from '../web/js/digest.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(
  readFileSync(path.join(here, 'fixtures', 'fixed-cases.golden.json'), 'utf8'),
);

test('FNV-1a 32 matches known vectors', () => {
  assert.equal(hashHex(fnv1a32('')), '811c9dc5');
  assert.equal(hashHex(fnv1a32('a')), 'e40c292c');
  assert.equal(hashHex(fnv1a32('foobar')), 'bf9cf968');
});

test('JS splitter reproduces every Go golden fixed case', () => {
  assert.equal(golden.algo, 'LTS1');
  assert.ok(golden.cases.length >= 3);
  for (const gc of golden.cases) {
    const input = gc.input;
    assert.equal(input.caseId, gc.id);
    // Fingerprint parity with the Go service.
    assert.equal(
      inputFingerprint(input),
      gc.inputFingerprint,
      `fingerprint mismatch for ${gc.id}`,
    );
    const planned = planInput(input, gc.chunkWeight);
    assert.equal(planned.length, gc.chunks.length, `${gc.id} chunk count`);
    for (let i = 0; i < gc.chunks.length; i += 1) {
      const want = gc.chunks[i];
      const got = computeChunk(input, planned[i], gc.workRounds);
      assert.equal(got.id, want.id, `${gc.id} chunk id ${i}`);
      assert.equal(got.index, want.index);
      assert.equal(got.count, want.count);
      assert.equal(got.span, want.span);
      assert.equal(got.digest, want.digest, `digest divergence at ${want.id}`);
    }
  }
});

test('chunk spans follow remainder rule', () => {
  const chunks = planChunks({ id: 'u', weight: 10 }, 4);
  assert.deepEqual(chunks.map((c) => c.span), [4, 4, 2]);
  assert.deepEqual(chunks.map((c) => c.id), ['u#c0', 'u#c1', 'u#c2']);
  const minimal = planChunks({ id: 'z', weight: 0 }, 120);
  assert.equal(minimal.length, 1);
  assert.equal(minimal[0].span, 1);
});

test('diff isolates only affected units', () => {
  const oldInput = {
    version: 1,
    units: [
      { id: 'a', weight: 10 },
      { id: 'b', weight: 20 },
      { id: 'c', weight: 30 },
    ],
  };
  const nextInput = {
    version: 2,
    units: [
      { id: 'a', weight: 10 },
      { id: 'b', weight: 21 },
      { id: 'd', weight: 5 },
    ],
  };
  const changes = diffInputs(oldInput, nextInput);
  assert.deepEqual(changes.added, ['d']);
  assert.deepEqual(changes.changed, ['b']);
  assert.deepEqual(changes.removed, ['c']);
  assert.deepEqual(changes.same, ['a']);
});

test('default dataset is deterministic and matches Go id formula', () => {
  const a = defaultInput();
  const b = defaultInput();
  assert.equal(a.units.length, 360);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.units[0].id, 't-001');
  assert.equal(a.units[9].id, 't-010');
  assert.equal(a.units[99].id, 't-100');
  assert.equal(a.units[0].weight, 40 + (1 % 9) * 30 + ((1 * 23) % 71));
  assert.deepEqual(a.units.filter((u) => u.fault).map((u) => u.id), [
    't-017',
    't-142',
    't-301',
  ]);
  assert.equal(formatUnitId('g', 13), 'g-013');
});
