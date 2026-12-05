import { test } from "node:test";
import assert from "node:assert/strict";

// Minimal browser globals the state module needs.
const storage = new Map();
globalThis.localStorage = {
	getItem: (key) => (storage.has(key) ? storage.get(key) : null),
	setItem: (key, value) => storage.set(key, String(value)),
	removeItem: (key) => storage.delete(key),
};

const { uiState, setCompare, rememberFocus, rememberFilter, persist } = await import(
	"./state.js"
);

test("closing comparison keeps draft selection and focus", () => {
	setCompare("draft-v2", true);
	rememberFocus("owner");
	assert.equal(uiState.compareOpen, true);
	assert.equal(uiState.lastFocusKey, "owner");

	setCompare("draft-v2", false);
	assert.equal(uiState.compareOpen, false);
	assert.equal(uiState.compareDraftId, "draft-v2");
	assert.equal(uiState.lastFocusKey, "owner");

	const raw = JSON.parse(storage.get("multi-version-draft-compare:v1"));
	assert.equal(raw.compareDraftId, "draft-v2");
	assert.equal(raw.lastFocusKey, "owner");
});

test("filter choice is remembered independently of comparison state", () => {
	rememberFilter("migration");
	persist();
	const raw = JSON.parse(storage.get("multi-version-draft-compare:v1"));
	assert.equal(raw.categoryFilter, "migration");
	assert.equal(raw.compareOpen, false);
});

test("defaults survive a corrupted cache entry", () => {
	storage.set("multi-version-draft-compare:v1", "{not-json");
	return import(`./state.js?cacheBust=${Date.now()}`).then((fresh) => {
		assert.equal(fresh.uiState.compareOpen, false);
		assert.equal(fresh.uiState.categoryFilter, "");
	});
});
