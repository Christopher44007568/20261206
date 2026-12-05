import { initCompareView, loadDrafts } from "./compare-view.js";
import { initBatchView, loadStage } from "./batch-view.js";
import { uiState } from "./state.js";

async function refreshAll() {
	await loadDrafts();
	await loadStage();
}

document.addEventListener("DOMContentLoaded", async () => {
	initCompareView(refreshAll);
	initBatchView(refreshAll);

	document.getElementById("reset-session").addEventListener("click", () => {
		localStorage.removeItem("multi-version-draft-compare:v1");
		window.location.reload();
	});

	document.getElementById("category-filter").value = uiState.categoryFilter;

	try {
		await refreshAll();
	} catch (error) {
		const toastElement = document.getElementById("toast");
		toastElement.textContent = `初始化失败：${error.message}`;
		toastElement.className = "toast error";
		toastElement.hidden = false;
	}
});
