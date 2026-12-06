import {
  Reporter, ensureDirs, findFreePort, launchBrowser, runGoBuild, startServer, waitFor,
} from './e2e-lib.mjs';
import { runScenarioChecks } from './e2e-checks.mjs';
import { runLateAndRouteChecks } from './e2e-checks-late.mjs';

ensureDirs();
console.log('[e2e] building Go server -> .build/e2e');
const { bin } = await runGoBuild();
const port = await findFreePort();
const server = startServer(bin, port);
const base = `http://127.0.0.1:${port}`;

let browser = null;
let exitCode = 0;
try {
  const health = await server.health();
  console.log(`[server] lazy-route mock server listening on 127.0.0.1:${port} (web=web, code=${health.codeVersion})`);

  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const reporter = new Reporter(base);
  reporter.attach(page);

  await runScenarioChecks({ page, reporter, base });
  await runLateAndRouteChecks({ page, reporter, base });

  // The three one-click orchestration buttons must each end with data-ok=true.
  const drillButtons = [
    ['one-click drill: late success reconcile', 'drill-late-ok', 'late-ok'],
    ['one-click drill: cancel races late result', 'drill-cancel-race', 'cancel-race'],
    ['one-click drill: isolated A retry keeps B and form', 'drill-isolated-retry', 'isolated-retry'],
  ];
  for (const [label, testid, drill] of drillButtons) {
    await reporter.check(label, async () => {
      await page.locator(`[data-testid="${testid}"]`).click();
      const ok = await waitFor(async () => page.evaluate((name) => {
        const el = document.getElementById('lab-mount');
        return el?.dataset.lastDrill === name && el?.dataset.drillOk === 'true';
      }, drill), { timeout: 25000, label: `drill ${drill}` });
      if (!ok) {
        const ds = await page.evaluate(() => document.getElementById('lab-mount')?.dataset);
        throw new Error(`drill ${drill} failed: ${JSON.stringify(ds)}`);
      }
      return 'data-ok=true';
    });
  }

  const result = reporter.writeResult();
  await context.close();
  console.log(`[e2e] ${result.passed}/${result.total} checks passed; pageErrors=${result.pageErrors.length}`);
  if (result.failures > 0 || result.pageErrors.length > 0) exitCode = 1;
} catch (fatal) {
  console.error('[e2e] FATAL:', fatal?.stack || fatal);
  exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  server.stop();
  setTimeout(() => process.exit(exitCode), 300);
}
