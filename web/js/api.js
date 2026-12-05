// Thin client for the Go mock API. The X-Fault header drives the server-side
// exception-path simulator used by the forward/backward navigation flow.

let activeFault = "";

export function setFault(code) {
  activeFault = code || "";
}

export function getFault() {
  return activeFault;
}

async function request(method, path, body) {
  const init = {
    method,
    headers: { "Content-Type": "application/json" },
  };
  if (activeFault) init.headers["X-Fault"] = activeFault;
  if (body !== undefined) init.body = JSON.stringify(body);

	let resp;
  try {
    resp = await fetch(path, init);
  } catch (networkError) {
    // Network failure is treated like a timeout: retryable local reconcile.
    throw {
      code: "NETWORK",
      message: networkError.message,
      retryable: true,
      fallback: "local-reconcile",
      status: 0,
    };
  }

  const payload = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw {
      code: payload.code || "HTTP_" + resp.status,
      message: payload.message || "request failed",
      retryable: Boolean(payload.retryable),
      fallback: payload.fallback || "local-reconcile",
      context: payload.context || {},
      status: resp.status,
    };
  }
  return payload;
}

export const api = {
  createFlow: () => request("POST", "/api/flows"),
  getFlow: (id) => request("GET", `/api/flows/${id}`),
  navigate: (id, step) =>
    request("POST", `/api/flows/${id}/navigate`, { step }),
  saveStep: (id, step, fields, valid) =>
    request("POST", `/api/flows/${id}/steps`, { step, fields, valid }),
  save: (id, step, fields, valid) =>
    request("POST", `/api/flows/${id}/save`, { step, fields, valid }),
  clear: (id, step) => request("POST", `/api/flows/${id}/clear`, { step }),
  cancel: (id) => request("POST", `/api/flows/${id}/cancel`, {}),
  assignBatch: (id, rows) =>
    request("POST", `/api/flows/${id}/assign/batch`, rows),
};
