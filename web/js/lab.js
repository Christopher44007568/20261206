import { LazyRouteController } from './controller.js';
import { BrowserPipelineLoader } from './pipeline.js';
import { CardView, appendTraceLine } from './view.js';
import { SCENARIO_OPTIONS } from './config.js';

export const LAB_TEMPLATE = `
  <section class="card lab-header" data-testid="view-lazy-error">
    <h2>延迟路由加载错误恢复</h2>
    <p class="lab-desc">
      按路由由延迟加载阅读模块，显示可取消的加载占位；区分<strong>网络型资源失败</strong>、
      <strong>代码异常</strong>与<strong>版本不匹配</strong>；用户重试只重建失败模块，
      当前页面表单和选择始终保留；连续失败停止自动重试；版本不匹配时提示刷新而非继续使用旧代码；
      迟到结果的展示状态与 Go mock server 的真实结果一致；取消后任一分支异常都停在明确节点。
    </p>

    <div class="scenario-bar" data-testid="scenario-bar">
      <label class="field" for="scenario-select"><span>故障场景</span>
        <select id="scenario-select" data-testid="scenario-select">
          ${SCENARIO_OPTIONS.map((o) => `<option value="${o.value}">${o.label}</option>`).join('')}
        </select>
      </label>
      <label class="field" for="target-select"><span>目标模块</span>
        <select id="target-select" data-testid="target-select">
          <option value="a">模块 A（主演练）</option>
          <option value="b">模块 B（对照）</option>
        </select>
      </label>
      <label class="fast-retry" for="fast-retry">
        <input type="checkbox" id="fast-retry" data-testid="fast-retry" checked>
        <span>快速自动重试（测试）</span>
      </label>
      <button type="button" class="btn btn-primary scenario-apply" data-testid="apply-scenario">应用场景并加载</button>
    </div>

    <div class="modules-grid">
      <article class="card module-card" data-testid="module-a-card">
        <div class="card-head">
          <div>
            <h3>延迟阅读模块 A</h3>
            <div class="module-route">route drill-a</div>
          </div>
          <span class="state-badge" data-testid="module-a-badge" data-status="idle">待加载</span>
        </div>
        <div class="card-body" data-testid="module-a-body"></div>
        <div class="reconcile-line" data-testid="module-a-reconcile"></div>
      </article>

      <article class="card module-card" data-testid="module-b-card">
        <div class="card-head">
          <div>
            <h3>延迟阅读模块 B（对照）</h3>
            <div class="module-route">route drill-b</div>
          </div>
          <span class="state-badge" data-testid="module-b-badge" data-status="idle">待加载</span>
        </div>
        <div class="card-body" data-testid="module-b-body"></div>
        <div class="reconcile-line" data-testid="module-b-reconcile"></div>
      </article>
    </div>

    <div class="drill-actions">
      <button type="button" class="btn" data-drill="late-ok" data-testid="drill-late-ok">一键演练：迟到成功核对</button>
      <button type="button" class="btn" data-drill="cancel-race" data-testid="drill-cancel-race">一键演练：取消后迟到结果</button>
      <button type="button" class="btn" data-drill="isolated-retry" data-testid="drill-isolated-retry">一键演练：只重试 A，保留 B 与表单</button>
    </div>
  </section>

  <section class="card trace-card" aria-label="状态节点轨迹">
    <h2>状态节点轨迹</h2>
    <div class="trace-log" data-testid="trace-log"></div>
  </section>`;

function delaysFor(fast) {
  return fast ? [70, 140] : [600, 1200];
}

export function mountLab(root, deps) {
  const { prefs, ledger, bus } = deps;
  root.innerHTML = LAB_TEMPLATE;

  const scenarioSelect = root.querySelector('[data-testid="scenario-select"]');
  const targetSelect = root.querySelector('[data-testid="target-select"]');
  const fastChk = root.querySelector('[data-testid="fast-retry"]');
  const applyBtn = root.querySelector('[data-testid="apply-scenario"]');
  const traceLog = root.querySelector('[data-testid="trace-log"]');

  const trace = (entry) => appendTraceLine(traceLog, entry);
  bus?.on('trace', trace);

  const makeController = (moduleId) => new LazyRouteController({
    moduleId,
    route: moduleId,
    loader: new BrowserPipelineLoader(),
    ledger,
    retryDelays: delaysFor(fastChk.checked),
    autoRetry: true,
  });

  const controllers = { a: makeController('drill-a'), b: makeController('drill-b') };
  const views = {
    a: new CardView(controllers.a, {
      badge: root.querySelector('[data-testid="module-a-badge"]'),
      body: root.querySelector('[data-testid="module-a-body"]'),
      reconcile: root.querySelector('[data-testid="module-a-reconcile"]'),
    }, prefs),
    b: new CardView(controllers.b, {
      badge: root.querySelector('[data-testid="module-b-badge"]'),
      body: root.querySelector('[data-testid="module-b-body"]'),
      reconcile: root.querySelector('[data-testid="module-b-reconcile"]'),
    }, prefs),
  };

  for (const controller of [controllers.a, controllers.b]) {
    controller.on((event, payload) => {
      if (event === 'trace') trace(payload);
      // Only cycle transitions pull a fresh ledger; 'reconcile' is itself the
      // result of applying ledger records and must not trigger another pull.
      if (event === 'ready' || event === 'error' || event === 'cancel') {
        bus?.emit('ledger-refresh');
      }
    });
  }

  const targetController = () => (targetSelect.value === 'b' ? controllers.b : controllers.a);

  const applyScenario = async (scenario, target = targetSelect.value) => {
    const controller = target === 'b' ? controllers.b : controllers.a;
    controller.retryDelays = delaysFor(fastChk.checked);
    return controller.load({ scenario });
  };

  applyBtn.addEventListener('click', () => {
    bus?.emit('interaction', `点击操作「应用场景并加载」→ ${targetSelect.value === 'b' ? 'drill-b' : 'drill-a'}（场景 ${scenarioSelect.value}）`);
    void applyScenario(scenarioSelect.value);
  });

  fastChk.addEventListener('change', () => {
    controllers.a.retryDelays = delaysFor(fastChk.checked);
    controllers.b.retryDelays = delaysFor(fastChk.checked);
  });

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function runDrill(name) {
    root.dataset.lastDrill = name;
    root.dataset.drillOk = 'running';
    try {
      if (name === 'late-ok') {
        scenarioSelect.value = 'late-ok';
        targetSelect.value = 'a';
        await applyScenario('late-ok', 'a');
        const token = controllers.a.state.resultToken;
        root.dataset.drillOk = token ? 'true' : 'false';
        return { ok: Boolean(token), token };
      }
      if (name === 'cancel-race') {
        scenarioSelect.value = 'cancel-race';
        targetSelect.value = 'a';
        const loadPromise = applyScenario('cancel-race', 'a');
        await wait(320);
        const canceled = controllers.a.cancel('【交互】点击操作「取消加载」→ drill-a');
        await loadPromise.catch(() => {});
        await wait(1700); // let the server's real 1.4s late outcome land in the ledger
        await controllers.a.refreshLedgerOnce().catch(() => {});
        const state = controllers.a.state.status;
        root.dataset.drillOk = canceled && state === 'canceled' ? 'true' : 'false';
        return { ok: canceled && state === 'canceled', state, reconcile: controllers.a.state.reconcile?.statusText };
      }
      if (name === 'isolated-retry') {
        scenarioSelect.value = 'auto-fail';
        targetSelect.value = 'a';
        const beforeB = controllers.b.state.resultToken;
        const beforePrefs = prefs.get();
        await applyScenario('auto-fail', 'a');
        const circuit = controllers.a.state.circuitOpen && /已连续失败 3 次/.test(controllers.a.state.circuitNote);
        scenarioSelect.value = 'normal';
        await applyScenario('normal', 'a');
        const afterA = controllers.a.state.resultToken;
        const afterB = controllers.b.state.resultToken;
        const afterPrefs = prefs.get();
        const prefsKept = JSON.stringify(beforePrefs) === JSON.stringify(afterPrefs);
        const bKept = beforeB === afterB && Boolean(afterB);
        const ok = circuit && Boolean(afterA) && afterA !== beforeB && bKept && prefsKept;
        root.dataset.drillOk = ok ? 'true' : 'false';
        return { ok, circuit, afterA, afterB, prefsKept, bKept };
      }
      root.dataset.drillOk = 'false';
      return { ok: false, error: `unknown drill ${name}` };
    } catch (error) {
      root.dataset.drillOk = 'false';
      trace({ at: Date.now(), tone: 'error', text: `演练 ${name} 异常：${error.message}` });
      return { ok: false, error: error.message };
    }
  }

  root.querySelectorAll('[data-drill]').forEach((button) => {
    button.addEventListener('click', () => {
      void runDrill(button.dataset.drill);
    });
  });

  // Initial auto-load: both drill modules load through the lazy pipeline.
  void controllers.a.load({ scenario: 'normal' });
  void controllers.b.load({ scenario: 'normal' });

  return { controllers, views, runDrill, applyScenario, trace };
}
