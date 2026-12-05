export const STAGE_ID = 'component_state';
export const STAGE_LABEL = '组件状环节';
export const API_VERSION = 'component-timeline-api/1.0';

export const STAGE_STATUS = {
  READY: 'ready',
  LOADED: 'loaded',
  VERSION_CHANGED: 'version_changed',
  VERSION_CONFLICT: 'version_conflict',
  CONFIRMED: 'confirmed',
  FAILED: 'failed',
};

export function deepClone(value) {
  return structuredClone(value);
}

export function createId(prefix) {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${random}`;
}

export function stableHash(value) {
  const text = JSON.stringify(value, Object.keys(value ?? {}).sort());
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `sig_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function createExternalData(now = Date.now()) {
  return {
    id: 'CST-COMPONENT-0009',
    title: '组件状态时间线联调单',
    owner: '林岚',
    priority: 'high',
    note: '恢复节点后先核对外部版本，再决定是否载入新数据。',
    updatedAt: new Date(now).toISOString(),
    items: [
      { id: 'ITEM-01', name: '状态快照字段', state: 'recorded' },
      { id: 'ITEM-02', name: '渲染结果签名', state: 'rendered' },
      { id: 'ITEM-03', name: '监听器与定时器归属', state: 'guarded' },
      { id: 'ITEM-04', name: '旧请求结果隔离', state: 'protected' },
    ],
  };
}

export function createInitialBusiness(now = Date.now()) {
  return {
    stage: STAGE_ID,
    stageLabel: STAGE_LABEL,
    externalVersion: 'ext-v1',
    serverRevision: 1,
    stageStatus: STAGE_STATUS.READY,
    externalData: createExternalData(now),
    currentResult: null,
    confirmation: null,
    versionCheck: null,
    versionConflict: null,
    error: null,
    updatedAt: now,
  };
}

export function createInitialRender() {
  return {
    activeTab: 'workbench',
    timelineFilter: 'all',
    expanded: {
      details: true,
      timeline: true,
      requestGuard: true,
    },
    scrollTop: 0,
    draft: {
      title: createExternalData().title,
      owner: createExternalData().owner,
      priority: createExternalData().priority,
      note: createExternalData().note,
    },
  };
}

export function mapExternalData(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    id: data.id ?? '',
    title: data.title ?? '',
    owner: data.owner ?? '',
    priority: data.priority ?? '',
    note: data.note ?? '',
    updatedAt: data.updatedAt ?? null,
    items: Array.isArray(data.items)
      ? data.items.map((item) => ({ id: item.id, name: item.name, state: item.state }))
      : [],
  };
}

export function mapConfirmation(confirmation) {
  if (!confirmation) return null;
  return {
    confirmationId: confirmation.confirmationId ?? '',
    requestId: confirmation.requestId ?? '',
    status: confirmation.status ?? STAGE_STATUS.CONFIRMED,
    dataVersion: confirmation.dataVersion ?? '',
    summary: confirmation.summary ?? '',
    payloadHash: confirmation.payloadHash ?? '',
    confirmedAt: confirmation.confirmedAt ?? null,
  };
}

export function buildRenderResult(business, render, now = Date.now()) {
  const result = business.currentResult;
  const confirmation = business.confirmation;
  const versionCheck = business.versionCheck;
  const regions = {
    stageBadge: business.stageStatus,
    draftCard: 'visible',
    externalDataCard: business.externalData ? 'visible' : 'missing',
    loadResultVisible: Boolean(result),
    loadResultKey: result ? `${result.requestId}:${result.dataVersion}` : null,
    confirmationVisible: Boolean(confirmation),
    confirmationKey: confirmation ? `${confirmation.confirmationId}:${confirmation.dataVersion}` : null,
    versionBanner: versionCheck?.status ?? 'none',
    timelinePane: render.activeTab === 'timeline' ? 'active' : 'idle',
  };
  return {
    renderResultId: createId('render'),
    renderedAt: now,
    viewSignature: stableHash(regions),
    regions,
    summary: describeRender(business, regions),
  };
}

function describeRender(business, regions) {
  const parts = [`环节状态=${business.stageStatus}`];
  if (regions.loadResultVisible) parts.push(`旧/新请求结果=${regions.loadResultKey}`);
  if (regions.confirmationVisible) parts.push(`确认=${regions.confirmationKey}`);
  if (regions.versionBanner !== 'none') parts.push(`版本核对=${regions.versionBanner}`);
  return parts.join('；');
}
