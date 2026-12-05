// Minimal key-value storage abstraction.
// Works against window.localStorage in the browser and an in-memory map in tests.
// All values are JSON encoded so callers always read/write structured data.

export class JsonStorage {
  constructor(backend) {
    this.backend = backend;
  }

  getJSON(key, fallback = null) {
    const raw = this.backend.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    return JSON.parse(raw);
  }

  setJSON(key, value) {
    this.backend.setItem(key, JSON.stringify(value));
    return value;
  }

  remove(key) {
    this.backend.removeItem(key);
  }

  keys(prefix = "") {
    const all =
      typeof this.backend.keys === "function"
        ? this.backend.keys()
        : Object.keys(this.backend.store ?? {});
    return all.filter((key) => key.startsWith(prefix));
  }
}

export class MemoryBackend {
  constructor() {
    this.store = new Map();
  }

  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }

  setItem(key, value) {
    this.store.set(key, String(value));
  }

  removeItem(key) {
    this.store.delete(key);
  }

  keys() {
    return [...this.store.keys()];
  }
}

export function defaultStorage() {
  if (typeof globalThis !== "undefined" && globalThis.localStorage) {
    return new JsonStorage(globalThis.localStorage);
  }
  return new JsonStorage(new MemoryBackend());
}
