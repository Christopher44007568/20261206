import { api, presenceLabel, stateLabel } from "./api.js";
import { uiState, setCompare, rememberFocus, persist } from "./state.js";
import { toast } from "./toast.js";

let snapshot = { current: null, drafts: [], comparison: null };
let onChanged = () => {};

export function initCompareView(refreshCallback) {
	onChanged = refreshCallback;
	document.getElementById("close-compare").addEventListener("click", () => {
		// Closing only hides the panel: current draft selection and the last
		// focused field are restored on reopen.
		setCompare(uiState.compareDraftId, false);
		render(snapshot);
	});
	document.getElementById("hide-unchanged").addEventListener("change", (event) => {
		uiState.hideUnchanged = event.target.checked;
		persist();
		render(snapshot);
	});
}

export async function loadDrafts() {
	const payload = await api("/api/drafts");
	const current = await api("/api/drafts/current");
	snapshot = { ...snapshot, drafts: payload.drafts, current };
	document.getElementById("current-draft-id").textContent =
		`当前草稿：${current.id} · v${current.version}`;
	renderDraftList(payload.currentDraftId);
	renderCurrentTable();
	if (uiState.compareOpen && uiState.compareDraftId &&
		snapshot.drafts.some((draft) => draft.id === uiState.compareDraftId)) {
		await openComparison(uiState.compareDraftId, { restore: true });
	}
	return snapshot;
}

function renderDraftList(currentId) {
	const container = document.getElementById("draft-list");
	container.replaceChildren();
	for (const draft of snapshot.drafts) {
		if (draft.id === currentId) continue;
		const card = document.createElement("div");
		card.className = "draft-card";
		if (draft.id === uiState.compareDraftId) card.classList.add("active");
		card.innerHTML = `<strong>${draft.id} · v${draft.version}</strong>
			<small>${new Date(draft.updatedAt).toLocaleString()}</small>`;
		card.addEventListener("click", () => openComparison(draft.id));
		container.appendChild(card);
	}
}

function renderCurrentTable() {
	const tbody = document.querySelector("#current-table tbody");
	tbody.replaceChildren();
	const keys = Object.keys(snapshot.current.fields).sort();
	for (const key of keys) {
		const field = snapshot.current.fields[key];
		const tr = document.createElement("tr");
		if (key === uiState.lastFocusKey) tr.classList.add("focused");
		const valueCell = document.createElement("td");
		const input = document.createElement("input");
		input.className = "field-edit";
		input.value = field.presence === "present" ? field.value : "";
		input.placeholder = presenceLabel[field.presence];
		input.disabled = field.presence === "tombstone";
		input.addEventListener("focus", () => {
			rememberFocus(key);
			tr.classList.add("focused");
		});
		input.addEventListener("change", () => markEdit(key, input));
		valueCell.appendChild(input);
		tr.append(
			td(`<code>${key}</code>`),
			valueCell,
			td(`<span class="pill ${field.presence}">${presenceLabel[field.presence]}</span>`),
		);
		tbody.appendChild(tr);
	}
}

async function markEdit(key, input) {
	try {
		await api("/api/session/edits", {
			method: "POST",
			body: JSON.stringify({ key }),
		});
		toast(`字段 ${key} 已标记为本会话更新，复制操作将被拒绝`, "success");
		await onChanged();
	} catch (error) {
		toast(`标记失败：${error.message}`, "error");
		input.value = snapshot.current.fields[key]?.value ?? "";
	}
}

export async function openComparison(draftId, options = {}) {
	const comparison = await api(`/api/comparisons?draftId=${encodeURIComponent(draftId)}`);
	snapshot = { ...snapshot, comparison };
	setCompare(draftId, true);
	render(snapshot);
	if (!options.restore) rememberFocus(uiState.lastFocusKey);
}

export function render() {
	const panel = document.getElementById("compare-panel");
	const hideBox = document.getElementById("hide-unchanged");
	hideBox.checked = uiState.hideUnchanged;
	panel.hidden = !uiState.compareOpen || !snapshot.comparison;
	if (panel.hidden) return;

	const comparison = snapshot.comparison;
	document.getElementById("compare-subtitle").textContent =
		`当前 ${comparison.currentDraftId} ↔ ${comparison.otherDraftId}`;
	const tbody = document.querySelector("#compare-table tbody");
	tbody.replaceChildren();

	for (const row of comparison.rows) {
		if (uiState.hideUnchanged && row.state === "unchanged") continue;
		tbody.appendChild(buildRow(row));
	}
	renderDraftList(snapshot.current.id);
}

function buildRow(row) {
	const tr = document.createElement("tr");
	if (row.key === uiState.lastFocusKey) tr.classList.add("focused");

	const actionCell = document.createElement("td");
	if (row.copyAllowed && !row.sessionLocked) {
		const button = document.createElement("button");
		button.textContent = "复制到当前草稿";
		button.addEventListener("click", () => copyField(row, button));
		actionCell.appendChild(button);
	} else if (row.sessionLocked) {
		actionCell.innerHTML = `<span class="lock-flag">本会话已更新，禁止覆盖</span>`;
	} else {
		actionCell.innerHTML = `<span class="muted">不可复制</span>`;
	}

	const lockBadge = row.sessionLocked ? `<span class="lock-flag">会话锁</span>` : "";
	tr.append(
		td(`<code>${row.key}</code>${lockBadge}<br><span class="muted">${row.label}</span>`),
		valueCell(row.currentPresence, row.currentValue),
		valueCell(row.otherPresence, row.otherValue),
		td(`<span class="pill ${row.state}">${stateLabel[row.state]}</span>`),
		actionCell,
	);
	tr.addEventListener("click", () => {
		rememberFocus(row.key);
		document.querySelectorAll("#compare-table tr").forEach((r) => r.classList.remove("focused"));
		tr.classList.add("focused");
	});
	return tr;
}

async function copyField(row, button) {
	// Pre-flight: re-read the current value right before copying. If another
	// edit changed it, the user must re-check the comparison first.
	button.disabled = true;
	try {
		const fresh = await api("/api/drafts/current");
		const live = fresh.fields[row.key] ?? { presence: "absent", value: "" };
		if (live.presence !== row.currentPresence || (live.value ?? "") !== (row.currentValue ?? "")) {
			toast(`字段 ${row.key} 的当前值已变化，请重新打开对比确认后再复制`, "error");
			await onChanged();
			return;
		}
		await api("/api/copy-fields", {
			method: "POST",
			body: JSON.stringify({
				otherDraftId: snapshot.comparison.otherDraftId,
				key: row.key,
				expectedCurrentPresence: row.currentPresence,
				expectedCurrentValue: row.currentValue ?? "",
			}),
		});
		toast(`已复制字段 ${row.key}；该字段在本会话内不再允许被复制覆盖`, "success");
		await onChanged();
	} catch (error) {
		if (error.status === 409) toast(`复制被拒绝：该字段在本会话中已更新`, "error");
		else if (error.status === 412) toast(`复制被拒绝：当前值已变化，请重新对比`, "error");
		else if (error.status === 422) toast(`复制被拒绝：${error.message}`, "error");
		else toast(`复制失败：${error.message}`, "error");
		button.disabled = false;
	}
}

function valueCell(presence, value) {
	if (presence === "tombstone") return td(`<span class="cell-tombstone">墓碑 · 不可重建</span>`);
	if (presence === "absent") return td(`<span class="cell-empty">（从未存在）</span>`);
	if (presence === "cleared") return td(`<span class="cell-empty">（显式清空）</span>`);
	return td(document.createTextNode(value).textContent);
}

function td(htmlOrText) {
	const cell = document.createElement("td");
	if (htmlOrText instanceof Node) cell.appendChild(htmlOrText);
	else cell.innerHTML = htmlOrText;
	return cell;
}
