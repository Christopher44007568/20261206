// 与 Go 本地服务通信的薄客户端。所有接口响应带 Cache-Control: no-store。

export class ApiError extends Error {
  constructor(code, message, { status = 0, details = null } = {}) {
    super(message || code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function resolveBase() {
  if (typeof globalThis.location !== "undefined" && globalThis.location.origin) {
    return globalThis.location.origin;
  }
  return "http://127.0.0.1:18059";
}

function buildUrl(path, params) {
  const url = new URL(path, resolveBase());
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError("BAD_JSON", "服务返回了无法解析的响应", {
      status: response.status,
    });
  }
}

function ensureEnvelope(response, body, fallbackCode) {
  if (!response.ok || (body && body.ok === false)) {
    const error = (body && body.error) || {};
    throw new ApiError(
      error.code || fallbackCode || `HTTP_${response.status}`,
      error.message || `请求失败（HTTP ${response.status}）`,
      { status: response.status, details: body },
    );
  }
  return body;
}

// fetchRecords 对应 GET /api/records，返回确定性分页信封。
export async function fetchRecords(params = {}, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new ApiError("NO_FETCH", "当前环境没有可用的 fetch");
  }
  const response = await fetchImpl(buildUrl("/api/records", params), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: options.signal,
  });
  const body = await readJson(response);
  return ensureEnvelope(response, body, "RECORDS_FAILED");
}

// postWriteback 对应 POST /api/writeback；成功响应含 persisted/fsynced/sha256 回执。
export async function postWriteback(payload, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const url = buildUrl("/api/writeback", options.query || {});
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await readJson(response);
  return ensureEnvelope(response, body, "WRITEBACK_FAILED");
}

// postAuditEvents 对应 POST /api/audit。
export async function postAuditEvents(events, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const response = await fetchImpl(buildUrl("/api/audit", {}), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ events }),
  });
  const body = await readJson(response);
  return ensureEnvelope(response, body, "AUDIT_FAILED");
}

// fetchAudit 对应 GET /api/audit。
export async function fetchAudit(limit = 100, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const response = await fetchImpl(buildUrl("/api/audit", { limit }), {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  const body = await readJson(response);
  return ensureEnvelope(response, body, "AUDIT_READ_FAILED");
}

// fetchHealth 对应 GET /api/health。
export async function fetchHealth(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const response = await fetchImpl(buildUrl("/api/health", {}), {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  const body = await readJson(response);
  return ensureEnvelope(response, body, "HEALTH_FAILED");
}
