import { api } from "./api.js";
import { uiState, rememberFilter, rememberCheckpoint } from "./state.js";
import { toast } from "./toast.js";

const statusLabel = {
	unconfirmed: "未确认",
	confirmed: "已确认",
	rejected: "已拒绝",
};

export function initBatchView(refresh) {
	const filter = document.getElementById("category-filter");
	filter.value = uiState.categoryFilter;
	filter.addEventListener("change", async () => {
		rememberFilter(filter.value);
		await loadStage();
	});

	document.getElementById("submit-batch").addEventListener("click", () => submitBatch(refresh));
	document.getElementById("receive-receipts").addEventListener("click", () => receiveReceipts(refresh));
	document.getElementById("save-checkpoint").addEventListener("click", saveCheckpoint);
	document.getElementById("restore-checkpoint").addEventListener("click", restoreCheckpoint);
}

export async function loadStage() {
	const category = uiState.categoryFilter;
	const payload = await api(`/api/stage/records?category=${encodeURIComponent(category)}`);
	const tbody = document.querySelector("#stage-table tbody");
	tbody.replaceChildren();

	for (const record of payload.records) {
		const tr = document.createElement("tr");
		const checkbox = document.createElement("input");
		checkbox.type = "checkbox";
		checkbox.dataset.id = record.id;
		checkbox.checked = record.status === "unconfirmed";
		const selectCell = document.createElement("td");
		selectCell.appendChild(checkbox);

		const payloadText = Object.entries(record.payload)
			.map(([key, value]) => `${key}: ${value}`)
			.join(" · ");
		tr.append(
			selectCell,
			td(`<code>${record.id}</code>`),
			td(record.category),
			td(payloadText),
			td(`<span class="pill ${record.status}">${statusLabel[record.status]}</span>`),
			td(record.receiptId ? `<code>${record.receiptId}</code>` : `<span class="muted">等待回执</span>`),
		);
		tbody.appendChild(tr);
	}
}

function selectedIds() {
	return [...document.querySelectorAll("#stage-table input[type=checkbox]:checked")].map(
		(input) => input.dataset.id,
	);
}

async function submitBatch(refresh) {
	const ids = selectedIds();
	if (ids.length === 0) return toast("请先选择要提交的记录", "error");
	try {
		const result = await api("/api/stage/submit", {
			method: "POST",
			body: JSON.stringify({ recordIds: ids }),
		});
		toast(`已提交 ${result.submitted.length} 条；回执到达前全部保持“未确认”`, "success");
		await loadStage();
		await refresh();
	} catch (error) {
		toast(`提交失败：${error.message}`, "error");
	}
}

async function receiveReceipts(refresh) {
	const ids = selectedIds();
	if (ids.length === 0) return toast("请先选择要接收回执的记录", "error");
	for (const recordId of ids) {
		try {
			const receipt = await api("/api/stage/receipts", {
				method: "POST",
				body: JSON.stringify({ recordId, useMock: true }),
			});
			toast(
				`${recordId} 回执 ${receipt.receiptId}：${receipt.accepted ? "确认" : "拒绝"}`,
				receipt.accepted ? "success" : "error",
			);
		} catch (error) {
			toast(`${recordId} 回执失败：${error.message}`, "error");
		}
	}
	await loadStage();
	await refresh();
}

async function saveCheckpoint() {
	const id = `cp-${Date.now()}`;
	try {
		const checkpoint = await api("/api/stage/checkpoints", {
			method: "POST",
			body: JSON.stringify({ id, label: "manual checkpoint" }),
		});
		rememberCheckpoint(checkpoint.id);
		document.getElementById("checkpoint-info").textContent =
			`已保存检查点 ${checkpoint.id}，含 ${checkpoint.records.length} 条完整记录（含筛选外数据）。`;
		toast("检查点已保存，完整数据可随时恢复", "success");
	} catch (error) {
		toast(`保存检查点失败：${error.message}`, "error");
	}
}

async function restoreCheckpoint() {
	const id = uiState.lastCheckpointId;
	if (!id) return toast("还没有保存过检查点", "error");
	try {
		const result = await api(`/api/stage/checkpoints/${encodeURIComponent(id)}/restore`, {
			method: "POST",
			body: "{}",
		});
		toast(`已从检查点恢复 ${result.count} 条完整记录，筛选不会丢失数据`, "success");
		await loadStage();
	} catch (error) {
		toast(`恢复检查点失败：${error.message}`, "error");
	}
}

function td(html) {
	const cell = document.createElement("td");
	cell.innerHTML = html;
	return cell;
}
