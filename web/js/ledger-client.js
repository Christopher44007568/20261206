// Thin fetch client for the Go order ledger plus pure reconciliation helpers.
// The helpers are DOM-free so Node tests can lock the late-result truth rules.

export class LedgerClient {
  constructor(baseUrl = '', fetchImpl) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
  }

  async ledger(filter = {}) {
    if (!this.fetchImpl) throw new Error('fetch unavailable');
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    const qs = params.toString();
    const url = `${this.baseUrl}/api/ledger${qs ? `?${qs}` : ''}`;
    const response = await this.fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`ledger HTTP ${response.status}`);
    return response.json();
  }

  async reset() {
    if (!this.fetchImpl) throw new Error('fetch unavailable');
    const response = await this.fetchImpl(`${this.baseUrl}/api/ledger/reset`, { method: 'POST' });
    if (!response.ok) throw new Error(`ledger reset HTTP ${response.status}`);
    return response.json();
  }
}

// Pick the server record that corresponds to a client cycle. Correlation uses
// the cycle token first (end-to-end through plan -> content), then requestId.
// Among matches the latest completed content/article record wins.
export function findRealOutcome(records, correlation = {}) {
  const list = Array.isArray(records) ? records : [];
  const { cycleToken, requestId, module: moduleId } = correlation;
  const matches = list.filter((rec) => {
    if (moduleId && rec.module !== moduleId) return false;
    if (cycleToken && rec.cycleToken && rec.cycleToken === cycleToken) return true;
    if (requestId && rec.requestId && rec.requestId === requestId) return true;
    return false;
  });
  const completed = matches.filter((rec) => rec.state === 'done' && rec.resultToken);
  if (completed.length === 0) return null;
  return completed[completed.length - 1];
}

// Build the human-readable reconcile line shown under a module card. The UI
// module node keeps its own state (often canceled); this line always reports
// the server's real outcome verbatim.
export function reconcileView(record) {
  if (!record) return { statusText: '暂无', token: '', canceled: false, tone: 'muted' };
  const ok = record.kind === 'ok' && record.status >= 200 && record.status < 300;
  const base = ok ? '成功' : `失败（HTTP ${record.status}）`;
  const canceledSuffix = record.clientCanceled ? '（请求被取消）' : '';
  return {
    statusText: `${base} · ${record.resultToken || record.errorCode || '未知结果'}${canceledSuffix}`,
    token: record.resultToken || '',
    canceled: Boolean(record.clientCanceled),
    tone: ok ? (record.clientCanceled ? 'warn' : 'ok') : 'error',
    record,
  };
}

// Order summary used by the "请求返回顺序" panel: seq + label + status.
export function orderRows(ledgerPayload) {
  const order = ledgerPayload?.order;
  if (Array.isArray(order) && order.length) return order;
  return (ledgerPayload?.records || []).map((rec) => ({
    seq: rec.seq, module: rec.module, label: rec.label, status: rec.status, kind: rec.kind,
    phase: rec.phase, resultToken: rec.resultToken,
  }));
}
