// 草稿接口客户端：第一轮超时后自动发起第二轮请求，
// 每轮携带 X-Draft-Round 头，便于与 Go 接口模拟器对账。
export function createDraftApiClient(options = {}) {
  const baseUrl = options.baseUrl ?? "http://127.0.0.1:8787";
  const timeoutMs = options.timeoutMs ?? 1000;
  const maxRounds = options.maxRounds ?? 2;
  const fetchImpl = options.fetchImpl ?? fetch;

  async function requestRound(method, path, body, round) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "X-Draft-Round": String(round),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json().catch(() => null);
      return { status: response.status, data, round };
    } finally {
      clearTimeout(timer);
    }
  }

  async function withRetry(method, path, body) {
    const attempts = [];
    for (let round = 1; round <= maxRounds; round += 1) {
      try {
        const result = await requestRound(method, path, body, round);
        attempts.push({ round, outcome: `http-${result.status}` });
        if (result.status >= 200 && result.status < 300) {
          return { ok: true, round, data: result.data, attempts };
        }
        if (result.status !== 504 && result.status !== 502) {
          return { ok: false, round, status: result.status, data: result.data, attempts };
        }
      } catch (error) {
        const timedOut = error?.name === "AbortError";
        attempts.push({ round, outcome: timedOut ? "timeout" : `error:${error}` });
      }
    }
    return { ok: false, attempts };
  }

  return {
    // 保存草稿：第一轮超时/504 后自动第二轮。
    saveDraft(routeKey, draft) {
      return withRetry("PUT", `/api/drafts/${encodeURIComponent(routeKey)}`, draft);
    },
    fetchDraft(routeKey) {
      return withRetry("GET", `/api/drafts/${encodeURIComponent(routeKey)}`);
    },
    discardDraft(routeKey) {
      return withRetry("DELETE", `/api/drafts/${encodeURIComponent(routeKey)}`);
    },
    // 对账：拉取模拟器记录的各轮请求。
    async reconcile() {
      const response = await fetchImpl(`${baseUrl}/api/reconcile`);
      return response.json();
    },
  };
}
