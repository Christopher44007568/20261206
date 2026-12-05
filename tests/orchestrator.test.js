import { test } from "node:test";
import assert from "node:assert/strict";

import { JsonStorage, MemoryBackend } from "../web/js/storage.js";
import { ManifestOrchestrator, ManifestError } from "../web/js/orchestrator.js";
import { POLICY, KIND } from "../web/js/policies.js";

function makeOrchestrator(entryId = "entry-a") {
  const storage = new JsonStorage(new MemoryBackend());
  const orchestrator = new ManifestOrchestrator(storage, { entryId });
  orchestrator.seedManifest(
    [
      { id: "page-home", kind: KIND.PAGE, name: "Home", policy: POLICY.VIEWABLE },
      { id: "page-profile", kind: KIND.PAGE, name: "Profile", policy: POLICY.EDITABLE },
      { id: "op-pay", kind: KIND.OPERATION, name: "Pay", policy: POLICY.DEFERRED },
      { id: "op-tag", kind: KIND.OPERATION, name: "Tag", policy: POLICY.EDITABLE },
    ],
    { cachedVersion: 3 },
  );
  return { storage, orchestrator };
}

test("capabilities are declared separately for pages and operations", () => {
  const { orchestrator } = makeOrchestrator();
  const manifest = orchestrator.loadManifest();
  assert.equal(manifest.capabilities.filter((c) => c.kind === KIND.PAGE).length, 2);
  assert.equal(manifest.capabilities.filter((c) => c.kind === KIND.OPERATION).length, 2);
});

test("editing the manifest never deletes existing offline drafts", () => {
  const { orchestrator, storage } = makeOrchestrator();
  orchestrator.saveDraft("page-profile", { bio: "offline edit" });
  const draftKeysBefore = storage.keys("ocm:draft:");

  for (let i = 0; i < 10; i += 1) {
    orchestrator.setPolicies([
      { id: "page-profile", policy: i % 2 ? POLICY.VIEWABLE : POLICY.EDITABLE },
      { id: "op-tag", policy: i % 2 ? POLICY.DEFERRED : POLICY.EDITABLE },
    ]);
  }

  assert.deepEqual(storage.keys("ocm:draft:"), draftKeysBefore);
  const draft = orchestrator.getDraft("page-profile");
  assert.equal(draft.payload.bio, "offline edit");
  assert.equal(draft.revision, 1);
});

test("drafts are rejected for view-only and deferred capabilities", () => {
  const { orchestrator } = makeOrchestrator();
  assert.throws(() => orchestrator.saveDraft("page-home", {}), ManifestError);
  assert.throws(() => orchestrator.saveDraft("op-pay", {}), ManifestError);
});

test("deferred operations stay pending and cannot be marked completed", () => {
  const { orchestrator } = makeOrchestrator();
  const op = orchestrator.enqueueOperation("op-pay", { amount: 100 });
  assert.equal(op.status, "pending");
  assert.equal(op.requiresNetwork, true);
  assert.equal(op.blockingReason, "deferred-policy");
  assert.throws(() => orchestrator.markCompleted(op.id), ManifestError);
  assert.equal(orchestrator.listQueue()[0].status, "pending");
});

test("rollback lists every change made after the old revision", () => {
  const { orchestrator } = makeOrchestrator();
  const oldVersion = orchestrator.loadManifest().version;
  orchestrator.setPolicies([{ id: "op-tag", policy: POLICY.DEFERRED }], {
    entryId: "entry-b",
  });
  const changes = orchestrator.changesSince(oldVersion);
  assert.deepEqual(changes, [
    {
      id: "op-tag",
      kind: KIND.OPERATION,
      type: "changed",
      from: POLICY.EDITABLE,
      to: POLICY.DEFERRED,
    },
  ]);
  const result = orchestrator.rollback(oldVersion);
  assert.equal(result.changes.length, 1);
  assert.equal(
    orchestrator.loadManifest().capabilities.find((c) => c.id === "op-tag").policy,
    POLICY.EDITABLE,
  );
});

test("cache version mismatch localizes every affected capability", () => {
  const { orchestrator } = makeOrchestrator();
  const report = orchestrator.locateVersionMismatch(5, [
    { id: "page-home", kind: KIND.PAGE, policy: POLICY.EDITABLE },
    { id: "page-profile", kind: KIND.PAGE, policy: POLICY.EDITABLE },
    { id: "op-pay", kind: KIND.OPERATION, policy: POLICY.DEFERRED },
    { id: "op-tag", kind: KIND.OPERATION, policy: POLICY.EDITABLE },
  ]);
  assert.equal(report.mismatched, true);
  assert.deepEqual(report.affected.map((a) => a.id).sort(), [
    "op-pay",
    "op-tag",
    "page-home",
    "page-profile",
  ]);
  const home = report.affected.find((a) => a.id === "page-home");
  assert.equal(home.reason, "policy-diverged");
  assert.equal(home.localPolicy, POLICY.VIEWABLE);
  assert.equal(home.serverPolicy, POLICY.EDITABLE);
});

test("matching cache versions report no mismatch and no affected capabilities", () => {
  const { orchestrator } = makeOrchestrator();
  const report = orchestrator.locateVersionMismatch(3, []);
  assert.equal(report.mismatched, false);
  assert.deepEqual(report.affected, []);
});

test("recovery preview stays within the allowed scope after network resumes", () => {
  const { orchestrator } = makeOrchestrator();
  orchestrator.saveDraft("page-profile", { bio: "hello" });
  orchestrator.enqueueOperation("op-pay", { amount: 5 });
  orchestrator.enqueueOperation("op-tag", { label: "x" });

  const result = orchestrator.resumeOnline();
  assert.deepEqual(result.resumed, result.resumed.filter((id) => id !== undefined));
  const queue = orchestrator.listQueue();
  const pay = queue.find((q) => q.capabilityId === "op-pay");
  const tag = queue.find((q) => q.capabilityId === "op-tag");
  assert.equal(pay.status, "pending");
  assert.equal(tag.status, "ready-to-sync");

  const preview = orchestrator.recoveryPreview();
  assert.equal(preview.summary.editablePages, 1);
  assert.equal(preview.summary.deferredOperations, 1);
  assert.equal(preview.draftsToSync, 1);
  const payPreview = preview.queuedOperations.find((q) => q.capabilityId === "op-pay");
  assert.equal(payPreview.allowed, false);
  const tagPreview = preview.queuedOperations.find((q) => q.capabilityId === "op-tag");
  assert.equal(tagPreview.allowed, true);
});

test("parallel entries share one manifest and rollback preserves each entry's drafts", () => {
  const storage = new JsonStorage(new MemoryBackend());
  const entryA = new ManifestOrchestrator(storage, { entryId: "entry-a" });
  entryA.seedManifest(
    [
      { id: "page-profile", kind: KIND.PAGE, name: "Profile", policy: POLICY.EDITABLE },
      { id: "op-tag", kind: KIND.OPERATION, name: "Tag", policy: POLICY.EDITABLE },
    ],
    { cachedVersion: 1, entryId: "entry-a" },
  );
  entryA.saveDraft("page-profile", { bio: "from-a" });

  const entryB = new ManifestOrchestrator(storage, { entryId: "entry-b" });
  const beforeB = entryB.loadManifest().version;
  entryB.saveDraft("op-tag", { label: "from-b" });
  entryB.setPolicies([{ id: "op-tag", policy: POLICY.DEFERRED }]);

  const changes = entryA.changesSince(beforeB);
  assert.equal(changes[0].id, "op-tag");
  const rollback = entryA.rollback(beforeB);
  assert.equal(rollback.changes[0].type, "changed");

  assert.equal(entryA.getDraft("page-profile").payload.bio, "from-a");
  assert.equal(entryB.getDraft("op-tag").payload.label, "from-b");
  assert.equal(entryA.listDrafts().length, 2);
});

test("contradictory write-back keeps both local and remote sources", () => {
  const { orchestrator } = makeOrchestrator();
  orchestrator.saveDraft("op-tag", { label: "local" });
  const result = orchestrator.writeBack({
    capabilityId: "op-tag",
    accepted: false,
    serverPolicy: POLICY.DEFERRED,
    message: "server rejected edit",
  });
  assert.equal(result.status, "conflict");
  const conflicts = orchestrator.listConflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].localSource.payload.label, "local");
  assert.equal(conflicts[0].remoteSource.message, "server rejected edit");
  assert.equal(conflicts[0].resolution, "unresolved");
  assert.equal(orchestrator.getDraft("op-tag").payload.label, "local");

  const resolved = orchestrator.resolveConflict(conflicts[0].id, "local");
  assert.equal(resolved.resolution, "local");
});

test("accepted write-back clears the local draft and completes the queued operation", () => {
  const { orchestrator } = makeOrchestrator();
  orchestrator.saveDraft("op-tag", { label: "sync me" });
  const op = orchestrator.enqueueOperation("op-tag", { label: "sync me" });
  orchestrator.resumeOnline();
  const result = orchestrator.writeBack({
    capabilityId: "op-tag",
    accepted: true,
    serverRevision: 42,
  });
  assert.equal(result.status, "accepted");
  assert.equal(orchestrator.getDraft("op-tag"), null);
  const queued = orchestrator.listQueue().find((q) => q.id === op.id);
  assert.equal(queued.status, "completed");
});

test("applyServerVersion keeps drafts while refreshing cache version", () => {
  const { orchestrator } = makeOrchestrator();
  orchestrator.saveDraft("page-profile", { bio: "keep me" });
  const report = orchestrator.applyServerVersion(9, [
    { id: "page-home", kind: KIND.PAGE, policy: POLICY.VIEWABLE },
    { id: "page-profile", kind: KIND.PAGE, policy: POLICY.VIEWABLE },
    { id: "op-pay", kind: KIND.OPERATION, policy: POLICY.DEFERRED },
    { id: "op-tag", kind: KIND.OPERATION, policy: POLICY.EDITABLE },
  ]);
  assert.equal(report.mismatched, true);
  assert.equal(orchestrator.loadManifest().cachedVersion, 9);
  assert.equal(orchestrator.getDraft("page-profile").payload.bio, "keep me");
  const profile = orchestrator
    .loadManifest()
    .capabilities.find((c) => c.id === "page-profile");
  assert.equal(profile.serverPolicy, POLICY.VIEWABLE);
});
