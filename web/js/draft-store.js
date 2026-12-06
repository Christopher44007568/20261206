import { STORAGE_KEYS } from "./coordinator.js";

function parseDraft(raw) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value === "string") return { content: value, savedAt: 0 };
    if (value && typeof value.content === "string") return value;
  } catch {
    return { content: raw, savedAt: 0 };
  }
  return null;
}

/**
 * Drafts deliberately live under a different storage key from session state
 * and pending operations. Session expiry/logout never calls clear().
 */
export class DraftStore {
  constructor({
    storage,
    key = STORAGE_KEYS.draft,
    clock = () => Date.now(),
  } = {}) {
    this.storage = storage;
    this.key = key;
    this.clock = clock;
  }

  load() {
    return parseDraft(this.storage?.getItem(this.key));
  }

  save(content, { source = "autosave" } = {}) {
    const draft = {
      schemaVersion: "session-timeout-draft.v1",
      content: String(content ?? ""),
      savedAt: this.clock(),
      source,
    };
    this.storage?.setItem(this.key, JSON.stringify(draft));
    return draft;
  }

  exists() {
    return Boolean(this.storage?.getItem(this.key));
  }
}
