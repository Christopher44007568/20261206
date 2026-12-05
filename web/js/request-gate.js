import { deepClone, mapConfirmation, mapExternalData } from './state.js';

export class RequestGate {
  constructor() {
    this.nextSequence = 1;
    this.generation = 0;
    this.latestSequence = 0;
    this.tokens = new Map();
  }

  begin(channel) {
    const sequence = this.nextSequence++;
    const token = {
      requestId: `req_${sequence}_${Math.random().toString(36).slice(2, 8)}`,
      sequence,
      channel,
      generation: this.generation,
      canceled: false,
      startedAt: Date.now(),
    };
    this.latestSequence = sequence;
    this.tokens.set(token.requestId, token);
    return token;
  }

  isCurrent(token) {
    if (!token || token.canceled) return false;
    if (token.generation !== this.generation) return false;
    return token.sequence === this.latestSequence;
  }

  invalidateGeneration() {
    this.generation += 1;
    this.latestSequence = 0;
  }

  cancel(token) {
    if (token) token.canceled = true;
  }
}

export function mergeStageResponse(business, response, options = {}) {
  const next = deepClone(business);
  const intent = options.intent ?? response?.request?.intent ?? '';

  if (response?.stage) next.stage = response.stage;
  if (response?.stageLabel) next.stageLabel = response.stageLabel;
  if (response?.dataVersion) next.externalVersion = response.dataVersion;
  if (typeof response?.serverRevision === 'number') next.serverRevision = response.serverRevision;
  if (response?.data) next.externalData = mapExternalData(response.data);

  if (intent === 'confirm' && response?.confirmation) {
    next.confirmation = mapConfirmation(response.confirmation);
    next.stageStatus = 'confirmed';
    next.versionConflict = null;
    next.error = null;
    next.currentResult = {
      requestId: response.request?.requestId ?? next.currentResult?.requestId ?? null,
      status: response.status ?? 'confirmed',
      dataVersion: response.dataVersion,
      message: response.message ?? '确认结果已生成',
      receivedAt: Date.now(),
      kind: 'confirmation',
    };
    return next;
  }

  if (intent === 'recheck' && response?.recheck) {
    next.versionCheck = {
      baseVersion: response.recheck.baseVersion,
      currentVersion: response.recheck.currentVersion,
      changed: response.recheck.changed,
      status: response.recheck.status,
      checkedAt: response.recheck.checkedAt,
    };
    if (response.recheck.changed) {
      next.stageStatus = 'version_changed';
    }
    return next;
  }

  if (intent === 'fetch') {
    next.stageStatus = response?.status === 'version_changed' ? 'version_changed' : 'loaded';
    next.error = null;
    next.currentResult = {
      requestId: response?.request?.requestId ?? null,
      clientSeq: response?.request?.clientSeq ?? null,
      status: response?.status ?? 'loaded',
      dataVersion: response?.dataVersion ?? next.externalVersion,
      message: response?.message ?? '已取得组件状环节数据',
      receivedAt: Date.now(),
      kind: 'fetch',
    };
    // The Go response may echo a server confirmation, but a fetch result is
    // never allowed to manufacture or replace a local confirmation by itself.
    if (options.adoptConfirmation && response?.confirmation) {
      next.confirmation = mapConfirmation(response.confirmation);
    }
    return next;
  }

  if (response?.confirmation && options.adoptConfirmation) {
    next.confirmation = mapConfirmation(response.confirmation);
  }
  return next;
}

export function errorToStagePatch(error, expectedVersion) {
  return {
    stageStatus: 'version_conflict',
    versionConflict: {
      expectedVersion,
      currentVersion: error?.currentVersion ?? error?.response?.dataVersion ?? null,
      code: error?.code ?? 'request_failed',
      message: error?.message ?? '请求失败',
      at: Date.now(),
    },
    error: {
      code: error?.code ?? 'request_failed',
      message: error?.message ?? '请求失败',
      at: Date.now(),
    },
  };
}
