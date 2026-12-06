import test from 'node:test';
import assert from 'node:assert/strict';
import { SplitterEngine, PHASE, UNIT_STATUS, VersionConflictError } from '../web/js/core.js';
import { computeChunk } from '../web/js/digest.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function unit(id, weight, extra = {}) {
  return { id, title: `任务 ${id}`, weight, ...extra };
}

function makeInput(units, version = 1) {
  return { version, caseId: 'unit-test', units };
}

// Run an engine and resolve once its current loop settles.
async function settle(engine) {
  if (engine._loopPromise) await engine._loopPromise;
  await sleep(0);
}

test('full run slices work, confirms every chunk and summarizes the batch', async () => {
  const events = [];
  const input = makeInput([unit('a', 10), unit('b', 4), unit('c', 7)]);
  const engine = new SplitterEngine({
    input,
    chunkWeight: 4,
    workRounds: 4,
    sliceMs: 8,
    yield: async () => {},
    onEvent: (type) => events.push(type),
  });
  assert.equal(engine.runId, null);
  const loop = engine.start();
  await loop;

  assert.equal(engine.phase, PHASE.COMPLETED);
  assert.match(engine.runId, /^run-/);
  assert.ok(events.includes('run-started'));
  assert.ok(events.includes('completed'));
  assert.ok(engine.sliceCount >= 1, 'loop should run at least one slice');
  const summary = engine.summary();
  assert.equal(summary.totalUnits, 3);
  assert.equal(summary.completedUnits, 3);
  assert.equal(summary.totalChunks, 6);
  assert.equal(summary.confirmedChunks, 6);
  assert.equal(summary.progress, 1);
  assert.equal(summary.batchId, engine.batchId);
  // Every unit has a deterministic aggregate result.
  for (const id of ['a', 'b', 'c']) {
    assert.ok(engine.units.get(id).resultDigest, `${id} result`);
  }
});

test('pause saves last confirmed progress, freezes work, resume mints new identity', async () => {
  const input = makeInput(Array.from({ length: 12 }, (_, i) => unit(`u${i}`, 100)));
  let confirmedEvents = 0;
  let pausePromise = null;
  const engine = new SplitterEngine({
    input,
    chunkWeight: 30,
    workRounds: 6,
    sliceMs: 16,
    onEvent: (type) => {
      if (type === 'chunk-confirmed') {
        confirmedEvents += 1;
        if (confirmedEvents === 6 && !pausePromise) pausePromise = engine.pause();
      }
    },
  });
  const firstLoop = engine.start();
  await pausePromise;
  await firstLoop.catch(() => {});

  assert.equal(engine.phase, PHASE.PAUSED);
  assert.ok(engine.checkpoint, 'pause must persist a checkpoint');
  assert.ok(engine.checkpoint.confirmedChunkIds.length >= 6);
  assert.equal(engine.checkpoint.reason, 'pause');
  const frozen = engine.summary().confirmedChunks;
  assert.ok(frozen >= 6);

  // No live loop advances progress while paused.
  await sleep(25);
  assert.equal(engine.summary().confirmedChunks, frozen);

  const runBeforeResume = engine.runId;
  const resumeLoop = engine.resume(engine.input);
  assert.notEqual(engine.runId, runBeforeResume, 'recovery uses a new identity');
  assert.equal(engine.previousRunIds.at(-1), runBeforeResume);
  await resumeLoop;

  assert.equal(engine.phase, PHASE.COMPLETED);
  const summary = engine.summary();
  assert.equal(summary.completedUnits, 12);
  assert.equal(summary.confirmedChunks, summary.totalChunks);
  assert.equal(summary.progress, 1);
});

test('cancel persists confirmed progress and leaves no running units; recovery works', async () => {
  const input = makeInput(Array.from({ length: 10 }, (_, i) => unit(`c${i}`, 120)));
  let events = 0;
  let cancelPromise = null;
  const engine = new SplitterEngine({
    input,
    chunkWeight: 40,
    workRounds: 6,
    sliceMs: 16,
    onEvent: (type) => {
      if (type === 'chunk-confirmed') {
        events += 1;
        if (events === 4 && !cancelPromise) cancelPromise = engine.cancel();
      }
    },
  });
  const firstLoop = engine.start();
  await cancelPromise;
  await firstLoop.catch(() => {});

  assert.equal(engine.phase, PHASE.CANCELED);
  assert.equal(engine.checkpoint.reason, 'cancel');
  assert.ok(engine.checkpoint.confirmedChunkIds.length >= 4);
  for (const u of engine.units.values()) {
    assert.ok([UNIT_STATUS.QUEUED, UNIT_STATUS.INTERRUPTED, UNIT_STATUS.DONE].includes(u.status),
      `no unit left live after cancel: ${u.id}=${u.status}`);
  }
  const frozen = engine.summary().confirmedChunks;
  await sleep(20);
  assert.equal(engine.summary().confirmedChunks, frozen);

  const runBefore = engine.runId;
  await engine.resume(engine.input);
  assert.notEqual(engine.runId, runBefore);
  assert.equal(engine.phase, PHASE.COMPLETED);
  assert.equal(engine.summary().completedUnits, 10);
});

test('recovery checks input version and revises only affected units', async () => {
  const input = makeInput([unit('keep', 8), unit('change', 12), unit('remove', 4)]);
  let confirmed = 0;
  let pausePromise = null;
  const engine = new SplitterEngine({
    input,
    chunkWeight: 4,
    workRounds: 4,
    onEvent: (type) => {
      if (type === 'chunk-confirmed') {
        confirmed += 1;
        if (confirmed === 3 && !pausePromise) pausePromise = engine.pause();
      }
    },
  });
  const loop = engine.start();
  await pausePromise;
  await loop.catch(() => {});
  assert.equal(engine.phase, PHASE.PAUSED);
  const keepConfirmedBefore = engine.units.get('keep').doneChunks;
  assert.ok(keepConfirmedBefore >= 1);

  // Stale recovery with a changed input is rejected with the change set.
  const changed = makeInput([
    unit('keep', 8),
    unit('change', 40),
    unit('added', 2),
  ], 2);
  await assert.rejects(() => engine.resume(changed), (err) => err instanceof VersionConflictError
    && err.code === 'version_conflict'
    && err.changes.changed.includes('change')
    && err.changes.added.includes('added')
    && err.changes.removed.includes('remove'));
  assert.equal(engine.phase, PHASE.PAUSED, 'rejected recovery must not mutate phase');

  // Apply the revision: only 'change' is rebuilt; 'keep' retains confirmed chunks.
  const changes = engine.revise(changed);
  assert.deepEqual(changes.changed, ['change']);
  assert.equal(engine.units.get('keep').doneChunks, keepConfirmedBefore);
  assert.equal(engine.units.get('change').doneChunks, 0);
  assert.equal(engine.units.get('change').planned, false);
  assert.ok(engine.units.has('added'));
  assert.ok(!engine.units.has('remove'));

  const runBeforeResume = engine.runId;
  await engine.resume(changed);
  assert.notEqual(engine.runId, runBeforeResume);
  assert.equal(engine.phase, PHASE.COMPLETED);
  const summary = engine.summary();
  assert.equal(summary.totalUnits, 3); // keep, change, added (remove gone)
  assert.equal(summary.completedUnits, 3);
  assert.equal(summary.progress, 1);
});

test('concurrent revision during running recomputes only affected content', async () => {
  const initial = makeInput([unit('a', 20), unit('b', 20), unit('c', 20)]);
  let revised = false;
  const engine = new SplitterEngine({
    input: initial,
    chunkWeight: 10,
    workRounds: 6,
    onEvent: (type) => {
      if (type === 'chunk-confirmed' && !revised) {
        revised = true;
        const next = makeInput([
          unit('a', 20),
          unit('b', 200), // modified -> recompute
          unit('c', 20),
          unit('d', 10), // added
        ], 2);
        engine.revise(next);
      }
    },
  });
  await engine.start();
  assert.equal(engine.phase, PHASE.COMPLETED);
  assert.ok(revised);
  for (const id of ['a', 'b', 'c', 'd']) {
    const u = engine.units.get(id);
    assert.ok(u, `unit ${id} present`);
    assert.equal(u.status, 'done', `unit ${id} done (${u.status})`);
  }
  assert.equal(engine.summary().completedUnits, 4);
});

test('two lists: deterministic failure lands on review; retry is idempotent', async () => {
  const input = makeInput([
    unit('ok1', 8),
    { id: 'flaky', title: '瞬时失败任务', weight: 5, fault: 'transient-once' },
    unit('ok2', 4),
  ]);
  const engine = new SplitterEngine({ input, chunkWeight: 4, workRounds: 4 });
  await engine.start();

  assert.equal(engine.phase, PHASE.REVIEW);
  const review = engine.reviewList();
  assert.equal(review.length, 1);
  assert.equal(review[0].unitId, 'flaky');
  assert.equal(review[0].retryKey, `${engine.batchId}:retry:flaky`);
  assert.equal(engine.summary().reviewUnits, 1);
  assert.equal(engine.summary().failedUnits, 1);
  // The todo list handles the other (completed) units separately.
  assert.equal(engine.todoList().length, 0);

  const entry = review[0];
  const first = engine.retryReview(entry.id);
  assert.equal(first.outcome.applied, true);
  const attemptsAfterFirst = engine.units.get('flaky').attempts;
  // Double retry with the same stable key must not apply a second effect.
  const second = engine.retryReview(entry.id, { retryKey: entry.retryKey });
  assert.equal(second.outcome.applied, false);
  assert.equal(second.outcome.duplicate, true);
  assert.equal(engine.units.get('flaky').attempts, attemptsAfterFirst);

  await engine._loopPromise;
  assert.equal(engine.phase, PHASE.COMPLETED);
  assert.equal(engine.reviewList().length, 0);
  assert.equal(engine.units.get('flaky').status, 'done');
  assert.equal(engine.summary().completedUnits, 3);
  assert.equal(engine.retryKeys.size, 1);

  // Retrying the now-resolved item again is still a no-op.
  const third = engine.retryReview(entry.id);
  assert.equal(third.outcome.duplicate, true);
  assert.equal(engine.retryKeys.size, 1);
});

test('duplicate completion events never recount', () => {
  const input = makeInput([unit('only', 4)]);
  const engine = new SplitterEngine({ input, chunkWeight: 4, workRounds: 2 });
  const chunk = engine.units.get('only');
  // Plan manually through the split loop's planner by calling planChunks path:
  chunk.chunks = [{ id: 'only#c0', unitId: 'only', index: 0, count: 1, span: 4, confirmed: false }];
  chunk.planned = true;
  const digest = computeChunk(input, chunk.chunks[0], 2).digest;
  const event = { unitId: 'only', chunkId: 'only#c0', digest, key: 'evt-1' };
  const r1 = engine.applyCompletionEvent(event);
  const r2 = engine.applyCompletionEvent(event);
  assert.equal(r1.applied, true);
  assert.equal(r2.duplicated, true);
  assert.equal(engine.summary().completedUnits, 1);
  assert.equal(engine.summary().confirmedChunks, 1);
  assert.equal(engine.summary().completionEvents, 1);
});

test('snapshot hydrate recovers with a new identity and version check', async () => {
  const input = makeInput(Array.from({ length: 8 }, (_, i) => unit(`h${i}`, 60)));
  let confirmed = 0;
  let pausePromise = null;
  const engine = new SplitterEngine({
    input,
    chunkWeight: 20,
    workRounds: 6,
    onEvent: (type) => {
      if (type === 'chunk-confirmed') {
        confirmed += 1;
        if (confirmed === 5 && !pausePromise) pausePromise = engine.pause();
      }
    },
  });
  const loop = engine.start();
  await pausePromise;
  await loop.catch(() => {});
  const snap = engine.toJSON();
  assert.equal(snap.kind, 'long-task-splitter-checkpoint');
  assert.ok(snap.checkpoint.confirmedChunkIds.length >= 5);

  // Simulate a fresh page/session: hydrate from the persisted checkpoint.
  const hydrated = SplitterEngine.fromJSON(snap, { workRounds: 6 });
  assert.equal(hydrated.phase, PHASE.PAUSED);
  assert.equal(hydrated.batchId, snap.batchId);
  const oldRun = hydrated.runId;
  await hydrated.resume();
  assert.notEqual(hydrated.runId, oldRun, 'recovery after reload uses a new identity');
  await hydrated._loopPromise;
  assert.equal(hydrated.phase, PHASE.COMPLETED);
  assert.equal(hydrated.summary().completedUnits, 8);

  // A hydrated checkpoint against a edited input must refuse and report diff.
  const stale = SplitterEngine.fromJSON(snap, { workRounds: 6 });
  const edited = makeInput(snap.input.units.map((u, i) => (i === 0 ? { ...u, weight: 999 } : u)), 2);
  await assert.rejects(() => stale.resume(edited), VersionConflictError);
});
