// UI state survives closing the comparison panel (and page reloads) via
// localStorage. Server-side draft and session state remains authoritative;
// this only remembers which view the user was looking at.
const STORAGE_KEY = "multi-version-draft-compare:v1";

const defaults = {
	compareDraftId: null,
	compareOpen: false,
	lastFocusKey: null,
	hideUnchanged: false,
	categoryFilter: "",
	lastCheckpointId: null,
};

export const uiState = {
	...load(),
};

function load() {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return { ...defaults };
		return { ...defaults, ...JSON.parse(raw) };
	} catch {
		return { ...defaults };
	}
}

export function persist() {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(uiState));
	} catch {
	// Storage may be unavailable (private mode); the in-memory state still
	// keeps the current draft and focus for the lifetime of the tab.
	}
}

export function setCompare(draftId, open) {
	uiState.compareDraftId = draftId;
	uiState.compareOpen = open;
	persist();
}

export function rememberFocus(key) {
	uiState.lastFocusKey = key;
	persist();
}

export function rememberFilter(category) {
	uiState.categoryFilter = category;
	persist();
}

export function rememberCheckpoint(id) {
	uiState.lastCheckpointId = id;
	persist();
}
