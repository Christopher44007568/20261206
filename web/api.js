// Thin fetch wrapper for the local Go API. The server sleeps on
// every response so the UI can surface real latency for comparison.

export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

async function request(url, options = {}) {
  const started = performance.now();
  let response;
  try {
    response = await fetch(url, options);
  } catch (networkErr) {
    throw new ApiError(`网络错误：${networkErr.message}`, 0, null);
  }
  const elapsed = Math.round(performance.now() - started);
  let envelope = null;
  try {
    envelope = await response.json();
  } catch {
    throw new ApiError(`服务器返回了无法解析的响应 (${response.status})`, response.status, null);
  }
  envelope.clientElapsedMS = elapsed;
  if (!response.ok || envelope.ok === false) {
    throw new ApiError(envelope.error || `请求失败 (${response.status})`, response.status, envelope);
  }
  return envelope;
}

export const api = {
  health(delayMS = 100) {
    return request(`/api/health?delay=${delayMS}`);
  },
  getFields(delayMS = 300) {
    return request(`/api/fields?delay=${delayMS}`);
  },
  getLayout(delayMS = 350) {
    return request(`/api/layout?delay=${delayMS}`);
  },
  saveLayout(device, rev, layout, { fail = false, delayMS = 450 } = {}) {
    const qs = new URLSearchParams({ delay: String(delayMS) });
    if (fail) qs.set("fail", "1");
    return request(`/api/layout?${qs.toString()}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device, rev, layout }),
    });
  },
  simulateRemote(device, delayMS = 300) {
    const qs = new URLSearchParams({ delay: String(delayMS), device });
    return request(`/api/simulate-remote?${qs.toString()}`, { method: "POST" });
  },
};
