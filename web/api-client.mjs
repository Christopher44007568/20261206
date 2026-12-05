const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 12000);
  try {
    const response = await fetch(path, {
      method: options.method ?? "GET",
      headers: JSON_HEADERS,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
    let payload = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { ok: false, error: { code: "invalid_json", message: text.slice(0, 300) } };
      }
    }
    if (!response.ok || payload?.ok === false) {
      const error = new Error(payload?.error?.message ?? `请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      error.code = payload?.error?.code ?? `http_${response.status}`;
      error.details = payload?.error?.details ?? null;
      error.payload = payload;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Mock API 响应超时，请检查 Go 服务是否运行");
      timeoutError.code = "request_timeout";
      throw timeoutError;
    }
    if (error instanceof TypeError) {
      const networkError = new Error("无法连接 Go Mock API，请先运行 `go run .`");
      networkError.code = "network_error";
      networkError.cause = error;
      throw networkError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const api = {
  health: () => request("/api/health"),
  context: () => request("/api/batch/context"),
  plan: (payload) => request("/api/batch/plan", { method: "POST", body: payload }),
  submit: (payload) => request("/api/batch/submit", { method: "POST", body: payload }),
  getConfirmation: (id) => request(`/api/batch/confirmations/${encodeURIComponent(id)}`),
  retry: (id, body = {}) => request(`/api/batch/confirmations/${encodeURIComponent(id)}/retry`, { method: "POST", body }),
  cancel: (id) => request(`/api/batch/confirmations/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }),
  setFaults: (body) => request("/api/batch/mock/faults", { method: "POST", body }),
  advanceVersion: () => request("/api/batch/mock/advance-version", { method: "POST", body: {} }),
  reset: () => request("/api/batch/mock/reset", { method: "POST", body: {} }),
};
