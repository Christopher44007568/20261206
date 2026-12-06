export class ApiError extends Error {
  constructor(message, { code = "NETWORK_ERROR", status = 0, payload = null, cause } = {}) {
    super(message, { cause });
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.payload = payload;
  }
}

export class SessionTimeoutApi {
  constructor({ baseUrl = "", fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
    this.forcedOffline = false;
  }

  setForcedOffline(value) {
    this.forcedOffline = Boolean(value);
  }

  isOffline() {
    return this.forcedOffline;
  }

  async bootstrap({ sessionId, durationMs, warningMs, signal } = {}) {
    return this.#request("/api/session/bootstrap", {
      method: "POST",
      signal,
      body: { sessionId, durationMs, warningMs },
    });
  }

  async getPrompt(version, { sessionId, signal } = {}) {
    const query = new URLSearchParams();
    if (sessionId) query.set("sessionId", sessionId);
    if (version) query.set("version", String(version));
    return this.#request(`/api/session/timeout?${query.toString()}`, { signal });
  }

  async action(action, { sessionId, version, signal } = {}) {
    return this.#request("/api/session/timeout", {
      method: "POST",
      signal,
      body: { sessionId, version, action },
    });
  }

  async debugReset({ sessionId, durationMs, warningMs, signal } = {}) {
    return this.#request("/api/debug/session/reset", {
      method: "POST",
      signal,
      body: { sessionId, durationMs, warningMs },
    });
  }

  async debugAdvance({ sessionId, advanceMs, signal } = {}) {
    return this.#request("/api/debug/session/advance", {
      method: "POST",
      signal,
      body: { sessionId, advanceMs },
    });
  }

  async #request(path, { method = "GET", body, signal } = {}) {
    if (this.forcedOffline) {
      throw new ApiError("已启用离线模拟，等待恢复网络后核对会话", {
        code: "OFFLINE_SIMULATION",
      });
    }
    if (typeof this.fetchImpl !== "function") {
      throw new ApiError("当前环境不支持 fetch", { code: "NO_FETCH" });
    }
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        signal,
        headers: {
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
          "X-Request-ID": `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new ApiError("无法连接会话服务，已保留本地草稿与待办", {
        code: "NETWORK_ERROR",
        cause: error,
      });
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new ApiError(`会话接口返回非 JSON 响应 (${response.status})`, {
        code: "BAD_RESPONSE",
        status: response.status,
        cause: error,
      });
    }
    if (!response.ok) {
      throw new ApiError(payload?.message || `会话接口失败 (${response.status})`, {
        code: payload?.code || "HTTP_ERROR",
        status: response.status,
        payload,
      });
    }
    return payload;
  }
}
