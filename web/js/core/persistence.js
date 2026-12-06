// Storage adapters and a small cross-entry message bus.

export const STATE_KEY = 'retry-console:state:v1';
export const ENTRY_KEY = 'retry-console:entry-id';

export class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear(key) { if (key === undefined) this.map.clear(); else this.map.delete(key); }
  // Adapter interface used by RetryController (mirrors LocalStorageAdapter).
  load(key = STATE_KEY) {
    const raw = this.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }
  save(data, key = STATE_KEY) {
    this.setItem(key, JSON.stringify(data));
    return true;
  }
}

export class LocalStorageAdapter {
  constructor(storage) {
    this.storage = storage ?? (typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined);
    this.available = !!this.storage;
  }
  load(key = STATE_KEY) {
    if (!this.available) return null;
    try {
      const raw = this.storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  save(data, key = STATE_KEY) {
    if (!this.available) return false;
    try {
      this.storage.setItem(key, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }
  clear(key = STATE_KEY) {
    if (!this.available) return;
    try { this.storage.removeItem(key); } catch { /* ignore */ }
  }
  getEntryId() {
    if (!this.available) return null;
    try { return this.storage.getItem(ENTRY_KEY); } catch { return null; }
  }
  setEntryId(id) {
    if (!this.available) return;
    try { this.storage.setItem(ENTRY_KEY, id); } catch { /* ignore */ }
  }
}

/**
 * Cross-tab / cross-entry bus. Uses BroadcastChannel when available and falls
 * back to storage events. Messages are plain JSON-serializable objects.
 */
export class EntryBus {
  constructor(name = 'retry-console', { onMessage, storage } = {}) {
    this.onMessage = onMessage || (() => {});
    this.channel = null;
    this.storage = storage || (typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined);
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(name);
        this.channel.onmessage = (ev) => this.onMessage(ev.data);
      } catch { this.channel = null; }
    }
    if (!this.channel && this.storage && typeof window !== 'undefined') {
      this._storageHandler = (ev) => {
        if (ev.key === `${name}:bus` && ev.newValue) {
          try { this.onMessage(JSON.parse(ev.newValue)); } catch { /* ignore */ }
        }
      };
      window.addEventListener('storage', this._storageHandler);
    }
  }
  post(message) {
    if (this.channel) {
      this.channel.postMessage(message);
      return;
    }
    try {
      this.storage?.setItem('retry-console:bus', JSON.stringify({ ...message, _at: Date.now() }));
    } catch { /* ignore */ }
  }
  /** Register the handler invoked for messages from other entries/tabs. */
  setHandler(handler) {
    this.onMessage = handler || (() => {});
  }
  close() {
    try { this.channel?.close(); } catch { /* ignore */ }
    if (this._storageHandler && typeof window !== 'undefined') {
      window.removeEventListener('storage', this._storageHandler);
    }
  }
}

/** Resolve the identity of the current UI entry from URL param or default. */
export function resolveEntryId(defaultId = 'entry:console') {
  try {
    const params = new URLSearchParams(globalThis.location?.search || '');
    const fromUrl = params.get('entry');
    if (fromUrl) return `entry:${fromUrl}`;
  } catch { /* non-browser */ }
  return defaultId;
}
