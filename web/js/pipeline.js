import { ModuleLoadError, classifyError, httpErrorToModuleError } from './errors.js';

function withCacheBust(url, cycleToken) {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}cycle=${encodeURIComponent(cycleToken || 'cycle')}`;
}

// Browser-side loader used by the drill controllers. Every cycle performs the
// real phases against the Go mock server:
//   plan    -> GET /api/plan (typed 409/502/404 envelopes)
//   entry   -> dynamic import() of a real ES module (missing chunk / throwing code)
//   content -> GET /api/content (scripted latency + real result token)
//   render  -> optional module decoration hook
export class BrowserPipelineLoader {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || '';
    this.fetchImpl = options.fetchImpl || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
    this.importImpl = options.importImpl || ((specifier) => import(specifier));
  }

  async run({ scenario, cycleToken, attempt = 0, signal, onPhase, moduleId = 'drill-a' }) {
    onPhase?.('plan');
    const planQuery = new URLSearchParams({
      module: moduleId, scenario, cycle: cycleToken || '', attempt: String(attempt),
    });
    const planUrl = `${this.baseUrl}/api/plan?${planQuery.toString()}`;
    let plan;
    try {
      const response = await this.fetchImpl(planUrl, { signal, headers: { Accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw httpErrorToModuleError(response.status, body, 'plan');
      plan = body;
    } catch (err) {
      if (err instanceof ModuleLoadError) throw err;
      throw classifyError(err, { phase: 'plan' });
    }

    onPhase?.('entry');
    const entrySpec = withCacheBust(plan.entry, cycleToken);
    const entryURL = new URL(entrySpec, globalThis.location?.href || 'http://localhost/').href;
    let entryModule;
    try {
      entryModule = await this.importImpl(entryURL);
    } catch (err) {
      throw classifyError(err, { phase: 'entry' });
    }

    onPhase?.('content');
    const contentURL = plan.contentUrl.startsWith('http')
      ? plan.contentUrl
      : `${this.baseUrl}${plan.contentUrl}`;
    let content;
    try {
      const response = await this.fetchImpl(contentURL, { signal, headers: { Accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw httpErrorToModuleError(response.status, body, 'content');
      content = body;
    } catch (err) {
      if (err instanceof ModuleLoadError) throw err;
      throw classifyError(err, { phase: 'content' });
    }

    onPhase?.('render');
    if (entryModule && typeof entryModule.decorate === 'function') {
      try {
        content = entryModule.decorate(content, { plan, cycleToken }) || content;
      } catch (err) {
        throw classifyError(err, { phase: 'render' });
      }
    }

    return { ...content, requestId: plan.requestId || content.requestId, seq: plan.seq, entry: plan.entry };
  }
}

// Loader for hash-routed reading modules: dynamically imports the route chunk
// (web/js/modules/<key>.js) and lets it fetch its article from the Go server.
export class RouteModuleLoader {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || '';
    this.fetchImpl = options.fetchImpl || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
    this.importImpl = options.importImpl || ((specifier) => import(specifier));
  }

  async run({ moduleId, cycleToken, signal, onPhase }) {
    const key = moduleId; // tech | literature | history
    onPhase?.('entry');
    const chunkSpec = `/js/modules/${key}.js?cycle=${encodeURIComponent(cycleToken || 'route')}`;
    const chunkURL = new URL(chunkSpec, globalThis.location?.href || 'http://localhost/').href;
    let routeModule;
    try {
      routeModule = await this.importImpl(chunkURL);
    } catch (err) {
      throw classifyError(err, { phase: 'entry' });
    }
    onPhase?.('content');
    try {
      const article = await routeModule.fetchArticle({
        baseUrl: this.baseUrl, fetchImpl: this.fetchImpl, signal,
      });
      return { ...article, routeModule };
    } catch (err) {
      if (err instanceof ModuleLoadError) throw err;
      throw classifyError(err, { phase: 'content' });
    }
  }
}
