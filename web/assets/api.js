// Thin fetch wrapper. delayMs is appended to mock endpoints so timeouts can
// be reproduced with the exact same request every time.
export function api(path, options = {}) {
	const delay = Number(document.getElementById("delay-ms")?.value ?? 0);
	const url = new URL(path, window.location.origin);
	if (delay > 0 && !url.searchParams.has("delayMs")) {
		url.searchParams.set("delayMs", String(delay));
	}

	const config = {
		headers: { "Content-Type": "application/json" },
		...options,
	};
	return fetch(url, config).then(async (response) => {
		const payload = await response.json().catch(() => ({}));
		if (!response.ok) {
			const error = new Error(payload.error || `HTTP ${response.status}`);
			error.status = response.status;
			error.payload = payload;
			throw error;
		}
		return payload;
	});
}

export const presenceLabel = {
	present: "有值",
	cleared: "显式清空",
	absent: "缺失",
	tombstone: "已删除",
};

export const stateLabel = {
	unchanged: "未变化",
	modified: "已修改",
	missing: "缺失",
	cleared: "已清空",
	deleted: "已删除",
	local_only: "仅当前草稿",
};
