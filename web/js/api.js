async function request(path, options = {}) {
  const init = { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } };
  const response = await fetch(path, init);
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!response.ok) {
    const error = new Error(data.error || `请求失败 (${response.status})`);
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

export const api = {
  bootstrap: () => request("/api/bootstrap"),
  documents: (workspaceID, includeDeleted = false) =>
    request(`/api/workspaces/${workspaceID}/documents?includeDeleted=${includeDeleted}`),
  createDocument: (workspaceID, payload) =>
    request(`/api/workspaces/${workspaceID}/documents`, { method: "POST", body: JSON.stringify(payload) }),
  updateDocument: (id, payload) =>
    request(`/api/documents/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteDocument: (id) => request(`/api/documents/${id}`, { method: "DELETE" }),
  restoreDocument: (id) => request(`/api/documents/${id}/restore`, { method: "POST" }),
  drafts: (workspaceID, documentID = "") =>
    request(`/api/workspaces/${workspaceID}/drafts?documentId=${encodeURIComponent(documentID)}`),
  saveDraft: (payload) => request("/api/drafts", { method: "POST", body: JSON.stringify(payload) }),
  updateDraft: (id, payload) =>
    request(`/api/drafts/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteDraft: (id) => request(`/api/drafts/${id}`, { method: "DELETE" }),
  tasks: (workspaceID) => request(`/api/workspaces/${workspaceID}/tasks`),
  createTask: (workspaceID, payload) =>
    request(`/api/workspaces/${workspaceID}/tasks`, { method: "POST", body: JSON.stringify(payload) }),
  continueTask: (id) => request(`/api/tasks/${id}/continue`, { method: "POST", body: "{}" }),
  conflicts: (workspaceID) => request(`/api/workspaces/${workspaceID}/conflicts`),
  addConflict: (workspaceID, payload) =>
    request(`/api/workspaces/${workspaceID}/conflicts`, { method: "POST", body: JSON.stringify(payload) }),
  deleteConflict: (id) => request(`/api/conflicts/${id}`, { method: "DELETE" }),
  getHealth: () => request("/api/sections/multi-tab/health"),
  setHealth: (state) =>
    request("/api/sections/multi-tab/health", { method: "PUT", body: JSON.stringify({ state }) }),
};
