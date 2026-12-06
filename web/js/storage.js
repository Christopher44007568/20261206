const NS = "mtroute.v1";

export function readJSON(key, fallback) {
  try {
    const value = localStorage.getItem(`${NS}.${key}`);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function writeJSON(key, value) {
  localStorage.setItem(`${NS}.${key}`, JSON.stringify(value));
}

export function removeKey(key) {
  localStorage.removeItem(`${NS}.${key}`);
}

function sessionID() {
  let id = sessionStorage.getItem(`${NS}.tabId`);
  if (!id) {
    id = `tab-${crypto.randomUUID()}`;
    sessionStorage.setItem(`${NS}.tabId`, id);
  }
  return id;
}

export const tabId = sessionID();

export function touchPresence() {
  writeJSON(`presence.${tabId}`, {
    tabId,
    at: Date.now(),
    path: location.pathname + location.search,
  });
}

export function isTabAlive(otherTabId, maxAge = 18000) {
  if (!otherTabId || otherTabId === tabId) return otherTabId === tabId;
  const presence = readJSON(`presence.${otherTabId}`, null);
  return Boolean(presence && Date.now() - presence.at < maxAge);
}

export function startPresence() {
  touchPresence();
  setInterval(touchPresence, 5000);
  window.addEventListener("pagehide", touchPresence);
}

export function getFilter(workspaceID) {
  return readJSON(`filter.${workspaceID}`, { search: "", status: "", tag: "" });
}

export function setFilter(workspaceID, filter) {
  writeJSON(`filter.${workspaceID}`, filter);
}

export function getContext(workspaceID, documentID) {
  return listContexts(workspaceID, documentID)[0] || null;
}

export function listContexts(workspaceID, documentID) {
  const value = readJSON(`context.${workspaceID}.${documentID}`, []);
  if (Array.isArray(value)) return value;
  if (value && value.contextId) return [value];
  return [];
}

export function findContext(workspaceID, documentID, contextID) {
  return listContexts(workspaceID, documentID).find((item) => item.contextId === contextID) || null;
}

export function upsertContext(workspaceID, documentID, context) {
  const contexts = listContexts(workspaceID, documentID);
  const next = [context, ...contexts.filter((item) => item.contextId !== context.contextId)].slice(0, 20);
  writeJSON(`context.${workspaceID}.${documentID}`, next);
}

export function setContext(workspaceID, documentID, context) {
  upsertContext(workspaceID, documentID, context);
}

export function forgetContext(workspaceID, documentID, contextID) {
  const next = listContexts(workspaceID, documentID).filter((item) => item.contextId !== contextID);
  writeJSON(`context.${workspaceID}.${documentID}`, next);
}

export function clearContext(workspaceID, documentID, ownerTabId) {
  const contexts = listContexts(workspaceID, documentID);
  const next = contexts.filter((item) => item.ownerTabId !== ownerTabId);
  if (next.length === 0) {
    removeKey(`context.${workspaceID}.${documentID}`);
  } else {
    writeJSON(`context.${workspaceID}.${documentID}`, next);
  }
}

export function cacheDraft(draft) {
  if (!draft?.id) return;
  writeJSON(`draft.${draft.id}`, draft);
}

export function cachedDraft(id) {
  return readJSON(`draft.${id}`, null);
}

export function allCachedDrafts() {
  const out = [];
  const prefix = `${NS}.draft.`;
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    try {
      const draft = JSON.parse(localStorage.getItem(key));
      if (draft?.id) out.push(draft);
    } catch {
      // Ignore a corrupt local cache entry.
    }
  }
  return out;
}

export function saveRouteSnapshot(workspaceID, documentID, data) {
  const key = `route.${tabId}.${workspaceID}.${documentID || "none"}`;
  writeJSON(key, { ...data, savedAt: Date.now(), tabId });
}

export function getRouteSnapshot(workspaceID, documentID) {
  return readJSON(`route.${tabId}.${workspaceID}.${documentID || "none"}`, null);
}

export function rememberRecovery(workspaceID, record) {
  const all = readJSON(`recovery.${workspaceID}`, []);
  const next = all.filter((item) => item.id !== record.id);
  next.unshift({ ...record, savedAt: Date.now(), tabId });
  writeJSON(`recovery.${workspaceID}`, next.slice(0, 80));
}

export function listRecovery(workspaceID) {
  return readJSON(`recovery.${workspaceID}`, []);
}

export function channelFor(workspaceID) {
  if (typeof BroadcastChannel === "undefined") return null;
  return new BroadcastChannel(`mtroute-${workspaceID}`);
}
