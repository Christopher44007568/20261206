// Offline capability manifest orchestrator.
//
// Storage layout (all keys independent so editing the manifest can never
// overwrite offline drafts or the operation queue):
//   ocm:manifest           current manifest
//   ocm:manifest:history   immutable manifest revisions
//   ocm:draft:<capId>      one offline draft per capability
//   ocm:queue              deferred / pending operations
//   ocm:conflicts          contradictory write-back results, both sources kept
//   ocm:remote-version     last known server cache bundle version

import { JsonStorage } from "./storage.js";
import {
  POLICY,
  POLICIES,
  KIND,
  canEdit,
  canView,
  isDeferred,
  findCapability,
  emptyManifest,
} from "./policies.js";

const K = Object.freeze({
  manifest: "ocm:manifest",
  history: "ocm:manifest:history",
  draftPrefix: "ocm:draft:",
  queue: "ocm:queue",
  conflicts: "ocm:conflicts",
  remoteVersion: "ocm:remote-version",
});

const HISTORY_LIMIT = 100;

const clone = (value) => JSON.parse(JSON.stringify(value));

export class ManifestError extends Error {}

export class ManifestOrchestrator {
  constructor(storage, { entryId = "default" } = {}) {
    this.storage = storage instanceof JsonStorage ? storage : new JsonStorage(storage);
    this.entryId = entryId;
  }

  // ---------------------------------------------------------------- manifest

  loadManifest() {
    return this.storage.getJSON(K.manifest, emptyManifest());
  }

  saveManifest(manifest) {
    return this.storage.setJSON(K.manifest, manifest);
  }

  _history() {
    return this.storage.getJSON(K.history, []);
  }

  _appendHistory(manifest, entryId, message) {
    const history = this._history();
    history.push({
      version: manifest.version,
      baseVersion: manifest.baseVersion,
      cachedVersion: manifest.cachedVersion,
      updatedAt: manifest.updatedAt,
      entryId,
      message,
      capabilities: clone(manifest.capabilities),
    });
    this.storage.setJSON(K.history, history.slice(-HISTORY_LIMIT));
  }

  // Initialize or replace the capability catalogue from the server.
  // Existing drafts and queue items are left untouched.
  seedManifest(capabilities, { cachedVersion = 0, entryId = this.entryId } = {}) {
    const manifest = this.loadManifest();
    manifest.capabilities = capabilities.map((capability) => ({
      sinceVersion: 0,
      ...capability,
    }));
    manifest.baseVersion = manifest.version;
    manifest.cachedVersion = cachedVersion;
    manifest.updatedAt = new Date().toISOString();
    this.saveManifest(manifest);
    this._appendHistory(manifest, entryId, "seed");
    this.storage.setJSON(K.remoteVersion, cachedVersion);
    return manifest;
  }

  // Apply policy changes for pages/operations. Only the manifest key is written;
  // draft keys are never read or removed here.
  setPolicies(changes, { entryId = this.entryId, message = "policy-update" } = {}) {
    const manifest = this.loadManifest();
    const known = new Map(manifest.capabilities.map((cap) => [cap.id, cap]));
    for (const change of changes) {
      if (!known.has(change.id)) {
        throw new ManifestError(`unknown capability: ${change.id}`);
      }
      if (!POLICIES.includes(change.policy)) {
        throw new ManifestError(`invalid policy: ${change.policy}`);
      }
    }
    for (const change of changes) {
      known.get(change.id).policy = change.policy;
    }
    manifest.version += 1;
    manifest.updatedAt = new Date().toISOString();
    this.saveManifest(manifest);
    this._appendHistory(manifest, entryId, message);
    this._revalidateQueue();
    return manifest;
  }

  // Structural diff between two capability lists, used for rollback previews.
  static diffCapabilities(fromCapabilities, toCapabilities) {
    const from = new Map(fromCapabilities.map((cap) => [cap.id, cap]));
    const to = new Map(toCapabilities.map((cap) => [cap.id, cap]));
    const changes = [];
    for (const [id, cap] of to) {
      const before = from.get(id);
      if (!before) {
        changes.push({ id, kind: cap.kind, type: "added", from: null, to: cap.policy });
      } else if (before.policy !== cap.policy) {
        changes.push({
          id,
          kind: cap.kind,
          type: "changed",
          from: before.policy,
          to: cap.policy,
        });
      }
    }
    for (const [id, cap] of from) {
      if (!to.has(id)) {
        changes.push({ id, kind: cap.kind, type: "removed", from: cap.policy, to: null });
      }
    }
    return changes;
  }

  // List every change made after the given revision so a parallel entry can
  // review them before rolling back.
  changesSince(version) {
    const history = this._history();
    const target = history.find((entry) => entry.version === version);
    if (!target) throw new ManifestError(`history version not found: ${version}`);
    const current = this.loadManifest();
    return ManifestOrchestrator.diffCapabilities(target.capabilities, current.capabilities);
  }

  listHistory() {
    return this._history();
  }

  // Roll back policies to an older revision. Drafts and queued operations are
  // preserved; the queue is re-validated against the restored policies.
  rollback(version, { entryId = this.entryId } = {}) {
    const history = this._history();
    const target = history.find((entry) => entry.version === version);
    if (!target) throw new ManifestError(`history version not found: ${version}`);
    const manifest = this.loadManifest();
    const changes = ManifestOrchestrator.diffCapabilities(
      target.capabilities,
      manifest.capabilities,
    );
    manifest.capabilities = clone(target.capabilities);
    manifest.version += 1;
    manifest.baseVersion = target.version;
    manifest.updatedAt = new Date().toISOString();
    this.saveManifest(manifest);
    this._appendHistory(manifest, entryId, `rollback-to-v${version}`);
    this._revalidateQueue();
    return { restoredTo: version, changes, manifest: this.loadManifest() };
  }

  // ----------------------------------------------------------------- drafts

  _draftKey(capabilityId) {
    return `${K.draftPrefix}${capabilityId}`;
  }

  listDraftIds() {
    return this.storage
      .keys(K.draftPrefix)
      .map((key) => key.slice(K.draftPrefix.length));
  }

  listDrafts() {
    return this.listDraftIds().map((id) => ({ id, ...this.getDraft(id) }));
  }

  getDraft(capabilityId) {
    return this.storage.getJSON(this._draftKey(capabilityId), null);
  }

  // Drafts require an editable policy. Deferred or view-only capabilities
  // reject writes; deferred work must go through the queue instead.
  saveDraft(capabilityId, payload, { entryId = this.entryId } = {}) {
    const manifest = this.loadManifest();
    const capability = findCapability(manifest, capabilityId);
    if (!capability) throw new ManifestError(`unknown capability: ${capabilityId}`);
    if (!canEdit(capability.policy)) {
      throw new ManifestError(
        `capability ${capabilityId} is ${capability.policy}, draft editing is not allowed`,
      );
    }
    const existing = this.getDraft(capabilityId);
    const draft = {
      id: capabilityId,
      payload: clone(payload),
      revision: existing ? existing.revision + 1 : 1,
      updatedAt: new Date().toISOString(),
      updatedBy: entryId,
    };
    this.storage.setJSON(this._draftKey(capabilityId), draft);
    return draft;
  }

  // ------------------------------------------------------------------ queue

  _loadQueue() {
    return this.storage.getJSON(K.queue, []);
  }

  _saveQueue(queue) {
    this.storage.setJSON(K.queue, queue);
  }

  listQueue() {
    return this._loadQueue();
  }

  // Deferred operations are recorded as pending, never as completed.
  enqueueOperation(capabilityId, detail = {}, { entryId = this.entryId } = {}) {
    const manifest = this.loadManifest();
    const capability = findCapability(manifest, capabilityId);
    if (!capability) throw new ManifestError(`unknown capability: ${capabilityId}`);
    const queue = this._loadQueue();
    const item = {
      id: `op-${Date.now()}-${queue.length + 1}`,
      capabilityId,
      kind: capability.kind,
      detail: clone(detail),
      status: "pending",
      blockingReason: isDeferred(capability.policy)
        ? "deferred-policy"
        : canView(capability.policy)
          ? "offline-network"
          : "blocked-policy",
      createdAt: new Date().toISOString(),
      createdBy: entryId,
    };
    if (isDeferred(capability.policy)) item.requiresNetwork = true;
    queue.push(item);
    this._saveQueue(queue);
    return item;
  }

  // Re-evaluate queued items against current policies after manifest changes.
  // No item is ever dropped; blocked items simply keep an explicit reason.
  _revalidateQueue() {
    const manifest = this.loadManifest();
    const queue = this._loadQueue();
    for (const item of queue) {
      if (item.status === "completed") continue;
      const capability = findCapability(manifest, item.capabilityId);
      if (!capability) {
        item.status = "blocked";
        item.blockingReason = "capability-removed";
      } else if (isDeferred(capability.policy)) {
        item.status = "pending";
        item.blockingReason = "deferred-policy";
        item.requiresNetwork = true;
      } else if (canEdit(capability.policy)) {
        item.status = "pending";
        item.blockingReason = "offline-network";
      } else {
        item.status = "blocked";
        item.blockingReason = `${capability.policy}-policy`;
      }
    }
    this._saveQueue(queue);
  }

  // A deferred operation cannot be marked completed while offline.
  markCompleted(operationId) {
    const queue = this._loadQueue();
    const item = queue.find((op) => op.id === operationId);
    if (!item) throw new ManifestError(`unknown operation: ${operationId}`);
    const capability = findCapability(this.loadManifest(), item.capabilityId);
    if (capability && isDeferred(capability.policy)) {
      throw new ManifestError(
        `operation ${operationId} is deferred until network recovery and cannot be completed now`,
      );
    }
    if (item.requiresNetwork) {
      throw new ManifestError(
        `operation ${operationId} requires network recovery before completion`,
      );
    }
    item.status = "completed";
    item.completedAt = new Date().toISOString();
    this._saveQueue(queue);
    return item;
  }

  // ----------------------------------------------------- recovery & versions

  // Preview what becomes usable after the network returns. The manifest is the
  // allow-list: only capabilities whose policy permits the action are included.
  recoveryPreview() {
    const manifest = this.loadManifest();
    const queue = this._loadQueue();
    const drafts = this.listDrafts();
    const pages = [];
    const operations = [];
    for (const capability of manifest.capabilities) {
      const entry = {
        id: capability.id,
        kind: capability.kind,
        policy: capability.policy,
        viewable: canView(capability.policy),
        editable: canEdit(capability.policy),
        deferred: isDeferred(capability.policy),
        hasDraft: drafts.some((draft) => draft.id === capability.id),
      };
      (capability.kind === KIND.PAGE ? pages : operations).push(entry);
    }
    return {
      pages,
      operations,
      draftsToSync: drafts.length,
      queuedOperations: queue.map((item) => ({
        id: item.id,
        capabilityId: item.capabilityId,
        status: item.status,
        blockingReason: item.blockingReason,
        allowed: item.status !== "blocked" && !isDeferred(
          (findCapability(manifest, item.capabilityId) || {}).policy,
        ),
      })),
      summary: {
        editablePages: pages.filter((entry) => entry.editable).length,
        viewablePages: pages.filter((entry) => entry.viewable).length,
        deferredOperations: operations.filter((entry) => entry.deferred).length,
      },
    };
  }

  // Compare the locally cached bundle version with the server version and
  // localize every capability touched since the cached snapshot.
  locateVersionMismatch(serverVersion, serverCapabilities = null) {
    const manifest = this.loadManifest();
    const cachedVersion = manifest.cachedVersion;
    const mismatched = serverVersion !== cachedVersion;
    const affected = [];
    if (mismatched) {
      const serverPolicies = new Map(
        (serverCapabilities || []).map((capability) => [capability.id, capability.policy]),
      );
      for (const capability of manifest.capabilities) {
        const serverPolicy = serverPolicies.get(capability.id);
        const staleByServer = serverPolicy !== undefined && serverPolicy !== capability.policy;
        affected.push({
          id: capability.id,
          kind: capability.kind,
          localPolicy: capability.policy,
          serverPolicy: serverPolicy ?? null,
          reason: staleByServer
            ? "policy-diverged"
            : capability.sinceVersion > cachedVersion
              ? "added-after-cache"
              : "bundle-version-stale",
        });
      }
    }
    return {
      mismatched,
      cachedVersion,
      serverVersion,
      affected,
    };
  }

  // Record the newer server bundle without discarding local drafts or queue.
  applyServerVersion(serverVersion, serverCapabilities = []) {
    const report = this.locateVersionMismatch(serverVersion, serverCapabilities);
    if (!report.mismatched) return report;
    const manifest = this.loadManifest();
    manifest.cachedVersion = serverVersion;
    const remote = new Map(serverCapabilities.map((capability) => [capability.id, capability]));
    for (const capability of manifest.capabilities) {
      const incoming = remote.get(capability.id);
      if (incoming && incoming.policy !== capability.policy) {
        capability.serverPolicy = incoming.policy;
      }
    }
    manifest.version += 1;
    manifest.updatedAt = new Date().toISOString();
    this.saveManifest(manifest);
    this._appendHistory(manifest, this.entryId, `server-version-${serverVersion}`);
    this.storage.setJSON(K.remoteVersion, serverVersion);
    this._revalidateQueue();
    return report;
  }

  // Resume online work strictly within the manifest's allowed scope.
  // Deferred/blocked queue items remain pending; nothing is force-completed.
  resumeOnline() {
    const manifest = this.loadManifest();
    const queue = this._loadQueue();
    const resumed = [];
    const stillPending = [];
    for (const item of queue) {
      if (item.status === "completed") continue;
      const capability = findCapability(manifest, item.capabilityId);
      if (capability && !isDeferred(capability.policy) && item.status !== "blocked") {
        item.status = "ready-to-sync";
        resumed.push(item.id);
      } else {
        stillPending.push({
          id: item.id,
          reason: !capability
            ? "capability-removed"
            : isDeferred(capability.policy)
              ? "deferred-policy"
              : item.blockingReason,
        });
      }
    }
    this._saveQueue(queue);
    return { resumed, stillPending, allowedScope: this.recoveryPreview() };
  }

  // ----------------------------------------------------------- write-back

  listConflicts() {
    return this.storage.getJSON(K.conflicts, []);
  }

  // Handle a server write-back response. On contradiction, keep BOTH sources
  // instead of overwriting either one.
  writeBack(result, { entryId = this.entryId } = {}) {
    const conflicts = this.listConflicts();
    const localDraft = this.getDraft(result.capabilityId);
    const contradiction =
      !result.accepted ||
      (result.serverPolicy &&
        localDraft &&
        !canEdit(result.serverPolicy));
    if (contradiction) {
      conflicts.push({
        id: `conflict-${Date.now()}-${conflicts.length + 1}`,
        capabilityId: result.capabilityId,
        localSource: localDraft ? clone(localDraft) : null,
        remoteSource: clone(result),
        detectedAt: new Date().toISOString(),
        detectedBy: entryId,
        resolution: "unresolved",
      });
      this.storage.setJSON(K.conflicts, conflicts);
      return { status: "conflict", conflict: conflicts[conflicts.length - 1] };
    }
    if (localDraft && result.accepted) {
      this.storage.remove(this._draftKey(result.capabilityId));
      const queue = this._loadQueue();
      for (const item of queue) {
        if (item.capabilityId === result.capabilityId && item.status === "ready-to-sync") {
          item.status = "completed";
          item.completedAt = new Date().toISOString();
        }
      }
      this._saveQueue(queue);
    }
    return { status: "accepted", result };
  }

  // Resolve a conflict only after a human picks the winning source.
  resolveConflict(conflictId, winner) {
    if (!["local", "remote"].includes(winner)) {
      throw new ManifestError(`conflict winner must be "local" or "remote"`);
    }
    const conflicts = this.listConflicts();
    const conflict = conflicts.find((entry) => entry.id === conflictId);
    if (!conflict) throw new ManifestError(`unknown conflict: ${conflictId}`);
    conflict.resolution = winner;
    conflict.resolvedAt = new Date().toISOString();
    this.storage.setJSON(K.conflicts, conflicts);
    return conflict;
  }
}

export { K as STORAGE_KEYS, POLICY, KIND };
