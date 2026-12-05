export class ApiError extends Error {
  constructor(message, { status = 0, code = 'network_error', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
    this.currentVersion = data?.error?.currentVersion ?? data?.dataVersion ?? null;
  }
}

export class ComponentStageApi {
  constructor(baseUrl = '', fetchImpl = globalThis.fetch?.bind(globalThis)) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
  }

  async #request(path, payload) {
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      });
    } catch (cause) {
      throw new ApiError('无法连接本地 Go 组件状环节服务', { code: 'network_error', cause });
    }

    const data = await response.json().catch(() => null);
    if (!response.ok || (data && data.ok === false)) {
      throw new ApiError(data?.error?.message ?? `请求失败（HTTP ${response.status}）`, {
        status: response.status,
        code: data?.error?.code ?? `http_${response.status}`,
        data,
      });
    }
    return data;
  }

  health() {
    return this.fetchImpl(`${this.baseUrl}/api/health`, { headers: { Accept: 'application/json' } })
      .then((response) => response.json());
  }

  getStage() {
    return this.fetchImpl(`${this.baseUrl}/api/component-stage`, { headers: { Accept: 'application/json' } })
      .then((response) => response.json());
  }

  fetchStage(payload) {
    return this.#request('/api/component-stage/fetch', payload);
  }

  recheckVersion(payload) {
    return this.#request('/api/component-stage/recheck', payload);
  }

  confirmStage(payload) {
    return this.#request('/api/component-stage/confirm', payload);
  }

  externalUpdate(kind = 'full') {
    return this.#request('/api/component-stage/external-update', { kind });
  }

  reset() {
    return this.#request('/api/component-stage/reset', {});
  }
}
