// Shared constants for the lazy-route error-recovery demo.
export const PAGE_CODE_VERSION = 'v3';
export const MOCK_NAME = 'lazy-route-error-recovery-mock';
export const PREFS_STORAGE_KEY = 'uid5-0034-reader-prefs-v1';

export const KIND = Object.freeze({
  RESOURCE: 'resource',
  CODE: 'code',
  VERSION: 'version',
  CANCELED: 'canceled',
  UNKNOWN: 'unknown',
});

export const KIND_LABEL = Object.freeze({
  resource: '网络型资源失败',
  code: '代码异常',
  version: '版本不匹配',
  canceled: '已取消',
  unknown: '未知异常',
});

// Scenario ids mirrored by the Go mock server (internal/lazyroute/scenarios.go).
export const SCENARIOS = Object.freeze({
  NORMAL: 'normal',
  LATE_OK: 'late-ok',
  CANCEL_RACE: 'cancel-race',
  VERSION: 'version',
  RESOURCE_502: 'resource-502',
  RESOURCE_503: 'resource-503',
  AUTO_FAIL: 'auto-fail',
  CHUNK_404: 'chunk-404',
  CODE_FAULT: 'code-fault',
});

export const SCENARIO_OPTIONS = Object.freeze([
  { value: SCENARIOS.NORMAL, label: '正常加载（成功令牌）' },
  { value: SCENARIOS.LATE_OK, label: '迟到结果：延迟 1.4s 后成功' },
  { value: SCENARIOS.CANCEL_RACE, label: '取消竞态：延迟 1.4s 后成功（可取消）' },
  { value: SCENARIOS.VERSION, label: '版本不匹配（服务器 v9 / 页面 v3）' },
  { value: SCENARIOS.RESOURCE_502, label: '网络资源失败（HTTP 502）' },
  { value: SCENARIOS.RESOURCE_503, label: '网络资源失败（HTTP 503）' },
  { value: SCENARIOS.CHUNK_404, label: '懒加载分块缺失（入口 404）' },
  { value: SCENARIOS.CODE_FAULT, label: '模块代码求值抛错（broken-code）' },
  { value: SCENARIOS.AUTO_FAIL, label: '连续资源失败（自动重试熔断）' },
]);

export const BOOK_OPTIONS = Object.freeze([
  { value: 'tech', label: '《科技前沿》' },
  { value: 'literature', label: '《文学选集》' },
  { value: 'history', label: '《历史长卷》' },
]);

export const CATEGORY_OPTIONS = Object.freeze([
  { value: 'tech', label: '科技' },
  { value: 'literature', label: '文学' },
  { value: 'history', label: '历史' },
]);

export const THEME_OPTIONS = Object.freeze([
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
]);

export const FONT_OPTIONS = ['16', '18', '20', '22', '24'];
export const LINE_HEIGHT_OPTIONS = ['1.4', '1.6', '1.8', '2.0'];

export function optionLabel(options, value) {
  return options.find((item) => item.value === value)?.label ?? String(value ?? '');
}
