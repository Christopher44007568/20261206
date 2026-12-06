import { KIND, KIND_LABEL } from './config.js';
import { NODE } from './controller.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

const PHASE_TEXT = {
  plan: '正在请求模块清单（plan）…',
  entry: '正在延迟加载模块代码（entry）…',
  content: '正在获取阅读内容（content）…',
  render: '正在渲染正文（render）…',
  retry: '正在自动重试该模块…',
  'retry-wait': '自动重试等待中（熔断计数保留）…',
  failed: '模块已停在失败节点',
};

const BADGE_TEXT = {
  [NODE.IDLE]: '待加载',
  [NODE.LOADING]: '加载中',
  [NODE.READY]: '已加载',
  [NODE.ERROR]: '加载失败',
  [NODE.CANCELED]: '已取消',
};

function errorDetails(error) {
  const rows = [];
  if (error.code) rows.push(['错误码', error.code, 'error-code']);
  if (error.httpStatus) rows.push(['HTTP 状态', String(error.httpStatus), 'error-http']);
  if (error.phase) rows.push(['失败阶段', error.phase, 'error-phase']);
  if (error.requestId) rows.push(['请求 ID', error.requestId, 'error-request-id']);
  if (error.pageVersion) rows.push(['页面代码版本', error.pageVersion, 'error-page-version']);
  if (error.serverVersion) rows.push(['服务器模块版本', error.serverVersion, 'error-server-version']);
  return rows;
}

// CardView binds one LazyRouteController to a module card's DOM slots.
export class CardView {
  constructor(controller, slots, prefs = null) {
    this.controller = controller;
    this.badgeEl = slots.badge;
    this.bodyEl = slots.body;
    this.reconcileEl = slots.reconcile;
    this.prefs = prefs;
    this.bodyEl.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'cancel') controller.cancel('用户取消');
      if (action === 'retry') controller.retry();
      if (action === 'recheck-version') controller.recheckVersion();
      if (action === 'refresh-page') globalThis.location?.reload();
    });
    controller.on(() => this.render());
    this.render();
    if (prefs && typeof prefs.subscribe === 'function') {
      prefs.subscribe(() => this.applyPrefs());
    }
  }

  applyPrefs() {
    this.prefs?.applyTo?.(this.bodyEl);
  }

  render() {
    const state = this.controller.snapshot();
    this.#renderBadge(state);
    this.#renderBody(state);
    this.#renderReconcile(state);
    this.applyPrefs();
  }

  #renderBadge(state) {
    if (!this.badgeEl) return;
    this.badgeEl.textContent = BADGE_TEXT[state.status] || state.status;
    this.badgeEl.dataset.status = state.status;
    this.badgeEl.className = `state-badge badge-${state.status}`;
  }

  #renderReconcile(state) {
    if (!this.reconcileEl) return;
    const rec = state.reconcile;
    if (!rec || !rec.statusText || rec.tone === 'muted') {
      this.reconcileEl.innerHTML = '服务器真实结果核对：<span data-testid="reconcile-text" class="reconcile-muted">暂无</span>';
      return;
    }
    this.reconcileEl.innerHTML =
      `服务器真实结果核对：<span data-testid="reconcile-text" class="reconcile-${escapeHtml(rec.tone)}">${escapeHtml(rec.statusText)}</span>`;
  }

  #renderBody(state) {
    if (state.status === NODE.LOADING) {
      this.bodyEl.innerHTML = `
        <div class="loading-placeholder" data-testid="loading-placeholder" data-phase="${escapeHtml(state.phase || '')}">
          <div class="spinner" aria-hidden="true"></div>
          <h4 data-testid="loading-title">正在延迟加载模块…</h4>
          <p class="loading-phase" data-testid="loading-phase">${escapeHtml(PHASE_TEXT[state.phase] || PHASE_TEXT.plan)}</p>
          <p class="loading-hint">占位可随时取消；取消后任务停在明确节点，迟到结果与分支异常都不会改写该节点。</p>
          <button type="button" class="btn btn-danger-soft" data-action="cancel" data-testid="cancel-load">取消加载</button>
          ${state.attempt > 0 ? `<p class="retry-flag" data-testid="retry-flag">自动重试第 ${state.attempt + 1} 次 · 已连续失败 ${state.consecutiveFailures} 次</p>` : ''}
        </div>`;
      return;
    }

    if (state.status === NODE.CANCELED) {
      this.bodyEl.innerHTML = `
        <div class="cancel-panel" data-testid="cancel-panel">
          <div class="state-glyph glyph-cancel" aria-hidden="true"></div>
          <h4 data-testid="cancel-title">已取消加载</h4>
          <p>任务已停止在明确节点「已取消」。取消之后到达的迟到结果或分支异常都不会让界面停在中间态。</p>
          <button type="button" class="btn btn-primary" data-action="retry" data-testid="reload-module">重新加载该模块</button>
        </div>`;
      return;
    }

    if (state.status === NODE.ERROR && state.error) {
      this.#renderError(state);
      return;
    }

    if (state.status === NODE.READY && state.content) {
      this.#renderReady(state);
      return;
    }

    this.bodyEl.innerHTML = `<div class="idle-panel" data-testid="idle-panel"><p>模块尚未加载。</p></div>`;
  }

  #renderReady(state) {
    const content = state.content;
    const paragraphs = Array.isArray(content.paragraphs) ? content.paragraphs : [];
    const token = state.resultToken || content.resultToken || '';
    this.bodyEl.innerHTML = `
      <article class="article-body" data-testid="article-body">
        <h3 class="article-title" data-testid="module-title">${escapeHtml(content.title || state.moduleId)}</h3>
        <p class="article-meta">代码 ${escapeHtml(content.codeVersion || 'v3')} · ${escapeHtml(state.requestId || content.requestId || '')}</p>
        ${token ? `<p class="token-row">真实结果令牌 <code class="token-pill" data-testid="result-token">${escapeHtml(token)}</code></p>` : ''}
        <div class="article-paragraphs">
          ${paragraphs.map((p) => `<p class="article-paragraph" data-testid="article-paragraph">${escapeHtml(p)}</p>`).join('')}
        </div>
        <p class="module-footnote" data-testid="module-footnote">模块 ${escapeHtml(state.moduleId)} 已按需重建；页面表单、选择与其他模块保持不变。</p>
      </article>`;
  }

  #renderError(state) {
    const error = state.error;
    const kind = error.kind || KIND.UNKNOWN;
    const kindTitle = kind === KIND.VERSION ? '版本不匹配'
      : kind === KIND.CODE ? '模块代码异常'
        : kind === KIND.RESOURCE ? '网络型资源失败' : '加载失败';
    const kindBadge = kind === KIND.VERSION ? '版本 · 版本不匹配'
      : kind === KIND.CODE ? '代码 · 代码异常'
        : '资源 · 网络型失败';
    const rows = errorDetails(error);
    const actions = kind === KIND.VERSION
      ? `<button type="button" class="btn btn-version" data-action="refresh-page" data-testid="refresh-page">刷新页面 · 加载新版代码</button>
         <button type="button" class="btn btn-ghost" data-action="recheck-version" data-testid="recheck-version">重新检测版本</button>`
      : `<button type="button" class="btn btn-primary" data-action="retry" data-testid="retry-module">重试该模块</button>`;
    const guidance = kind === KIND.VERSION
      ? '服务器上的模块版本比当前页面代码新。请刷新页面加载最新代码，不要继续使用旧代码。'
      : kind === KIND.CODE
        ? '模块代码在求值或渲染时抛出异常。重试会以新令牌重建该模块；若问题仍在，请检查模块代码。'
        : '资源（清单、分块或内容）请求失败。自动重试仅针对网络型资源错误，且连续失败达到上限后停止。';
    this.bodyEl.innerHTML = `
      <section class="error-panel error-${escapeHtml(kind)}" data-testid="error-panel" data-kind="${escapeHtml(kind)}">
        <span class="kind-badge kind-badge-${escapeHtml(kind)}" data-testid="error-kind">${escapeHtml(kindBadge)}</span>
        <h4 data-testid="error-title">${escapeHtml(kindTitle)}</h4>
        <p class="error-message" data-testid="error-message">${escapeHtml(error.message)}</p>
        ${rows.length ? `<dl class="error-details" data-testid="error-details">${rows.map(([label, value, testid]) =>
          `<dt>${escapeHtml(label)}</dt><dd data-testid="${testid}">${escapeHtml(value)}</dd>`).join('')}</dl>` : ''}
        <p class="error-guidance" data-testid="error-guidance">${escapeHtml(guidance)}</p>
        ${state.circuitNote ? `<p class="circuit-note" data-testid="circuit-note">${escapeHtml(state.circuitNote)}</p>` : ''}
        <div class="error-actions">${actions}</div>
      </section>`;
  }
}

export function appendTraceLine(logEl, entry) {
  if (!logEl) return;
  const line = document.createElement('div');
  line.className = `trace-line trace-${escapeHtml(entry.tone || 'info')}`;
  line.dataset.testid = 'trace-line';
  const time = new Date(entry.at || Date.now());
  const hh = String(time.getHours()).padStart(2, '0');
  const mm = String(time.getMinutes()).padStart(2, '0');
  const ss = String(time.getSeconds()).padStart(2, '0');
  const ms = String(time.getMilliseconds()).padStart(3, '0');
  line.textContent = `${hh}:${mm}:${ss}.${ms} ${entry.text}`;
  logEl.appendChild(line);
  while (logEl.children.length > 200) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

export function renderLedgerPanel(container, payload) {
  if (!container) return;
  const rows = payload?.order || [];
  if (!rows.length) {
    container.innerHTML = '<p class="ledger-empty" data-testid="ledger-empty">暂无请求记录；应用场景后这里按 seq 展示请求与返回顺序。</p>';
    return;
  }
  container.innerHTML = `
    <table class="ledger-table" data-testid="ledger-table">
      <thead><tr><th>#</th><th>模块 / 顺序标签</th><th>阶段</th><th>状态</th><th>结果令牌 / 错误码</th></tr></thead>
      <tbody>
        ${rows.map((row) => `
          <tr data-testid="ledger-row" data-seq="${escapeHtml(row.seq)}">
            <td>${escapeHtml(row.seq)}</td>
            <td class="ledger-label">
              <span class="ledger-module">${escapeHtml(row.module || '')}</span>
              <span class="ledger-label-text">${escapeHtml(row.label)}</span>
            </td>
            <td>${escapeHtml(row.phase || '')}</td>
            <td><span class="ledger-status status-${escapeHtml(row.kind || '')}">${escapeHtml(row.status)}</span></td>
            <td class="ledger-token">${escapeHtml(row.resultToken || row.errorCode || '')}</td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

export { KIND_LABEL };
