// Thin client for the Go interface simulator. HTTP error statuses are returned
// as envelopes (fetch only rejects on transport/abort failures).

export class ApiError extends Error {
  constructor(message, { code = 'API_ERROR', status = 0, cause } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (cause) this.cause = cause;
  }
}

export class SimulatorApi {
  constructor(base = '', { fetchImpl, timeoutMs = 20000 } = {}) {
    this.base = base.replace(/\/$/, '');
    this.fetchImpl = fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
    this.timeoutMs = timeoutMs;
  }

  async #request(path, options = {}) {
    if (!this.fetchImpl) throw new ApiError('当前环境没有可用的 fetch', { code: 'NO_FETCH' });
    const url = `${this.base}${path}`;
    const signals = [];
    if (options.signal) signals.push(options.signal);
    let timeoutSignal = null;
    if (this.timeoutMs > 0 && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      signals.push(timeoutSignal);
    }
    let signal;
    if (signals.length === 0) signal = undefined;
    else if (signals.length === 1) signal = signals[0];
    else if (AbortSignal.any) signal = AbortSignal.any(signals);
    else {
      signal = signals[0];
    }
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: options.method || 'GET',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(options.headers || {}) },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        const abortedByUser = options.signal?.aborted === true;
        throw new ApiError(abortedByUser ? '请求已被用户取消' : '请求超时', {
          code: abortedByUser ? 'ABORTED' : 'TIMEOUT', cause: err,
        });
      }
      throw new ApiError(err?.message || '网络请求失败', { code: 'NETWORK_ERROR', cause: err });
    }
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
    }
    if (!res.ok && json?.error) {
      throw new ApiError(json.error.message || `HTTP ${res.status}`, {
        code: json.error.code || 'HTTP_ERROR', status: res.status,
      });
    }
    return { status: res.status, json, headers: res.headers };
  }

  health() { return this.#request('/api/health').then((r) => r.json); }
  listSamples() { return this.#request('/api/samples').then((r) => r.json); }
  listRequests() { return this.#request('/api/requests').then((r) => r.json); }
  lookupAttempt(attemptKey) {
    return this.#request(`/api/attempts/by-key/${encodeURIComponent(attemptKey)}`).then((r) => r.json);
  }
  reset() { return this.#request('/api/admin/reset', { method: 'POST' }).then((r) => r.json); }

  /** Execute one scripted attempt; resolves with the simulator envelope. */
  invoke(sampleId, body, { signal } = {}) {
    return this.#request(`/api/scenarios/${encodeURIComponent(sampleId)}/invoke`, {
      method: 'POST', body, signal,
    }).then((r) => ({ httpStatus: r.status, envelope: r.json }));
  }
}
