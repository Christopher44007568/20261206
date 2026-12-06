import { LazyRouteController } from './controller.js';
import { RouteModuleLoader } from './pipeline.js';
import { CardView } from './view.js';
import { BOOK_OPTIONS, optionLabel } from './config.js';

export const ROUTE_KEYS = ['tech', 'literature', 'history'];

const ROUTE_TITLES = {
  tech: '科技前沿 · 延迟阅读',
  literature: '文学阅读 · 延迟阅读',
  history: '历史长卷 · 延迟阅读',
};

// Mounts one hash-routed reading module. The route chunk (web/js/modules/<key>.js)
// is dynamically imported by RouteModuleLoader; the same controller state
// machine provides the cancellable placeholder and typed recovery nodes.
export function mountReader(root, key, deps) {
  const { prefs, ledger, bus } = deps;
  const title = ROUTE_TITLES[key] || key;
  root.innerHTML = `
    <section class="card reader-card" data-testid="reader-view" data-reader-key="${key}">
      <div class="card-head">
        <h2 data-testid="reader-title">${title}</h2>
        <span class="reader-route-tag" data-testid="reader-route">#/read/${key}</span>
      </div>
      <div class="card-body" data-testid="reader-body"></div>
      <div class="reconcile-line" data-testid="reader-reconcile"></div>
    </section>`;

  const body = root.querySelector('[data-testid="reader-body"]');
  const reconcile = root.querySelector('[data-testid="reader-reconcile"]');
  const controller = new LazyRouteController({
    moduleId: key,
    route: `#/read/${key}`,
    loader: new RouteModuleLoader(),
    ledger,
    retryDelays: [200, 500],
    autoRetry: true,
  });
  const view = new CardView(controller, { badge: null, body, reconcile }, prefs);
  controller.on((event, payload) => {
    if (event === 'trace') bus?.emit('trace', payload);
    if (event === 'ready') bus?.emit('ledger-refresh');
  });
  void controller.load({ scenario: 'article' });
  return { controller, view, key, title };
}

export function mountShelf(root, prefs) {
  const state = prefs.get();
  root.innerHTML = `
    <section class="card" data-testid="shelf-view">
      <h2>书架</h2>
      <p class="card-hint">选择任意阅读路由，模块会在首次进入时按路由延迟加载；偏好表单始终保留。</p>
      <div class="shelf-grid">
        <a class="shelf-book" href="#/read/tech" data-testid="shelf-tech">
          <div class="book-cover">🔬</div>
          <h3>科技前沿</h3>
          <p>路由 #/read/tech · 懒加载 tech.js</p>
        </a>
        <a class="shelf-book" href="#/read/literature" data-testid="shelf-literature">
          <div class="book-cover">📖</div>
          <h3>文学选集</h3>
          <p>路由 #/read/literature · 懒加载 literature.js</p>
        </a>
        <a class="shelf-book" href="#/read/history" data-testid="shelf-history">
          <div class="book-cover">🏛️</div>
          <h3>历史长卷</h3>
          <p>路由 #/read/history · 懒加载 history.js</p>
        </a>
        <a class="shelf-book" href="#/lazy-error" data-testid="shelf-lazy-error">
          <div class="book-cover">🧭</div>
          <h3>延迟路由加载错误恢复</h3>
          <p>三类失败区分 · 可取消占位 · 隔离重试核对</p>
        </a>
      </div>
      <p class="prefs-summary" style="margin-top:18px" data-testid="shelf-prefs">${prefs.summary()}</p>
      <p class="card-hint" style="margin-top:8px">当前偏好：${optionLabel(BOOK_OPTIONS, state.book)} · 批注「${state.note}」</p>
    </section>`;
}
