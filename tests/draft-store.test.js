import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryStorage, STORAGE_KEYS } from "../web/js/coordinator.js";
import { DraftStore } from "../web/js/draft-store.js";

test("DraftStore saves under an isolated key and exposes no session-clear operation", () => {
  const storage = createMemoryStorage();
  const store = new DraftStore({ storage, clock: () => 12345 });
  const saved = store.save("草稿内容", { source: "test" });
  assert.equal(saved.content, "草稿内容");
  assert.equal(saved.savedAt, 12345);
  assert.equal(typeof store.clear, "undefined");
  assert.deepEqual(store.load(), saved);
  assert.equal(storage.getItem(STORAGE_KEYS.draft), JSON.stringify(saved));
  assert.equal(storage.getItem(STORAGE_KEYS.pending), null);
  assert.equal(storage.getItem(STORAGE_KEYS.session), null);
});
