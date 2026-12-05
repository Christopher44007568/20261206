// SearchClient hides the data source behind one search() method. It supports:
//
//  - "local": deterministic in-page fake results, including controllable delay
//    so late-result races can be reproduced without a backend,
//  - "stub": the Go interface stub in cmd/server, with the scenario switched
//    per request via X-Search-Scenario.

import { canonicalQuery } from './migrate.js';

export class SearchClient {
  constructor({ mode = 'local', scenario = 'ok', latencyMs = 250 } = {}) {
    this.mode = mode;
    this.scenario = scenario;
    this.latencyMs = latencyMs;
  }

  setMode(mode) {
    this.mode = mode;
  }

  setScenario(scenario) {
    this.scenario = scenario;
  }

  async search(state, requestId) {
    if (this.mode === 'stub') return this.searchViaStub(state, requestId);
    return this.searchLocally(state, requestId);
  }

  async searchLocally(state, requestId) {
    await delay(this.latencyMs);
    if (this.scenario === 'late_result') {
      // Late results resolve extra slowly; the router discards them once the
      // request has been superseded.
      await delay(this.latencyMs * 2);
    }
    if (this.scenario === 'timeout') {
      throw { code: 'timeout', message: '模拟超时', candidates: [
        { id: 'retry', label: '重试当前路由', keepsInput: true },
        { id: 'keep_input', label: '保留输入并暂停', keepsInput: true },
      ] };
    }
    if (this.scenario === 'upstream_502') {
      throw { code: 'upstream_502', message: '模拟 502', candidates: [
        { id: 'retry', label: '重试当前路由', keepsInput: true },
        { id: 'fallback_cache', label: '读取本地缓存', keepsInput: true },
      ] };
    }
    if (this.scenario === 'rate_limited') {
      throw { code: 'rate_limited', message: '模拟限流', candidates: [
        { id: 'backoff_retry', label: '退避后重试', keepsInput: true },
      ] };
    }
    if (this.scenario === 'empty_result') {
      return { requestId, results: [], scenario: this.scenario };
    }
    const start = (state.page - 1) * state.size;
    const results = Array.from({ length: state.size }, (_, i) => ({
      id: `item-${start + i + 1}`,
      title: `${state.keyword || '全部商品'} 结果 ${i + 1}`,
      facets: state.facets.map((f) => `${f.field}:${f.value}`).join(', '),
    }));
    return { requestId, results, scenario: this.scenario };
  }

  async searchViaStub(state, requestId) {
    const query = canonicalQuery(state);
    const res = await fetch(`/api/search/state?${query}`, {
      headers: { 'X-Search-Scenario': this.scenario },
    });
    const payload = await res.json().catch(() => {
      throw { code: 'malformed_json', message: '响应体损坏', candidates: [
        { id: 'partial_accept', label: '只保留有效字段', keepsInput: true },
      ] };
    });
    if (!res.ok || !payload.ok) {
      throw {
        code: payload.error?.code || `http_${res.status}`,
        message: payload.error?.message || `HTTP ${res.status}`,
        candidates: payload.candidates || [],
      };
    }
    return { requestId, results: payload.results || [], scenario: payload.scenario, migrate: payload.migrate };
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
