const JSON_HEADERS = { "Content-Type": "application/json" };

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...JSON_HEADERS, ...(options.headers || {}) },
  });
  let body = null;
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }
  if (!response.ok) {
    const message = body?.error?.message || `HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.code = body?.error?.code || "http_error";
    error.body = body;
    throw error;
  }
  return body;
}

export const api = {
  bootstrap: () => request("/api/bootstrap"),
  reset: () => request("/api/reset", { method: "POST" }),
  records: (params = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== "" && value != null));
    return request(`/api/records?${query.toString()}`);
  },
  invalidRecords: () => request("/api/invalid-records"),
  listSnapshots: () => request("/api/snapshots"),
  patchFilter: (key, value, source) =>
    request("/api/state/filter", { method: "PATCH", body: JSON.stringify({ key, value, source }) }),
  toggleSelection: (recordId, source) =>
    request("/api/selection/toggle", { method: "POST", body: JSON.stringify({ recordId, source }) }).catch(() => null),
  setSelection: (selection) =>
    request("/api/state/selection", { method: "PUT", body: JSON.stringify({ selection }) }),
  addExclusion: (recordId, reason, source) =>
    request("/api/exclusions", { method: "POST", body: JSON.stringify({ recordId, reason, source }) }),
  removeExclusion: (recordId) =>
    request(`/api/exclusions/${encodeURIComponent(recordId)}`, { method: "DELETE" }),
  deleteRecord: (recordId) =>
    request(`/api/records/${encodeURIComponent(recordId)}/delete`, { method: "POST" }),
  createSnapshot: (name, includeCrossPage) =>
    request("/api/snapshots", { method: "POST", body: JSON.stringify({ name, includeCrossPage }) }),
  compare: (baseSnapshotId, targetSnapshotId) =>
    request("/api/snapshots/compare", { method: "POST", body: JSON.stringify({ baseSnapshotId, targetSnapshotId }) }),
  restore: (payload) =>
    request("/api/snapshots/restore", { method: "POST", body: JSON.stringify(payload) }),
  emptySample: () => request("/api/cross-page/samples/empty"),
  createRun: (payload = {}) =>
    request("/api/cross-page/runs", { method: "POST", body: JSON.stringify(payload) }),
  retryRun: (runId) =>
    request(`/api/cross-page/runs/${encodeURIComponent(runId)}/retry`, { method: "POST" }),
  runFromSnapshot: (snapshotId) =>
    request(`/api/cross-page/snapshots/${encodeURIComponent(snapshotId)}/run`, { method: "POST" }),
  setFault: (stepId, mode) =>
    request("/api/cross-page/faults", { method: "POST", body: JSON.stringify({ stepId, mode }) }),
};
