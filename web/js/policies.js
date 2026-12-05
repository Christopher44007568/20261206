// Offline capability policy model.
// Capabilities are declared separately for pages and operations.

export const POLICY = Object.freeze({
  VIEWABLE: "viewable",
  EDITABLE: "editable",
  DEFERRED: "deferred",
});

export const KIND = Object.freeze({
  PAGE: "page",
  OPERATION: "operation",
});

export const POLICIES = Object.freeze([
  POLICY.VIEWABLE,
  POLICY.EDITABLE,
  POLICY.DEFERRED,
]);

// A policy only permits reading cached content; editing is blocked.
export function canView(policy) {
  return policy === POLICY.VIEWABLE || policy === POLICY.EDITABLE;
}

// A policy permits creating/modifying offline drafts.
export function canEdit(policy) {
  return policy === POLICY.EDITABLE;
}

// Deferred capabilities must wait for the network and may never be marked done offline.
export function isDeferred(policy) {
  return policy === POLICY.DEFERRED;
}

export function findCapability(manifest, id) {
  return manifest.capabilities.find((capability) => capability.id === id) || null;
}

export function capabilityPolicy(manifest, id) {
  const capability = findCapability(manifest, id);
  return capability ? capability.policy : null;
}

// Keep a stable ordering: pages first, then operations, then declaration order.
export function sortedCapabilities(manifest) {
  const rank = { [KIND.PAGE]: 0, [KIND.OPERATION]: 1 };
  return [...manifest.capabilities].sort(
    (a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9) || a.id.localeCompare(b.id),
  );
}

export function emptyManifest(version = 1) {
  return {
    version,
    baseVersion: 0,
    cachedVersion: 0,
    updatedAt: new Date(0).toISOString(),
    capabilities: [],
  };
}
