import path from 'node:path';
import { ARTIFACTS, sleep, waitFor } from './e2e-lib.mjs';

const api = (base, suffix) => fetch(`${base}${suffix}`).then((r) => r.json());

export async function runScenarioChecks({ page, reporter, base }) {
  const cssFromSpec = (spec) => spec.split(/\s+/).map((token) => {
    if (/^[a-zA-Z0-9_-]+$/.test(token)) return `[data-testid="${token}"]`;
    return token.replace(/^([a-zA-Z0-9_-]+)(\[)/, '[data-testid="$1"]$2');
  }).join(' ');
  const $ = (spec, scope = page) => scope.locator(cssFromSpec(spec));
  const text = async (testid) => (await $(testid).first().textContent())?.trim() || '';

  await reporter.check('Go mock server health', async () => {
    const health = await api(base, '/api/health');
    if (!health.ok || health.name !== 'lazy-route-error-recovery-mock') throw new Error(JSON.stringify(health));
    return base;
  });

  await page.goto(`${base}/#/lazy-error`, { waitUntil: 'domcontentloaded' });
  await waitFor(async () => (await $('view-lazy-error').count()) > 0, { label: 'lab view' });

  await reporter.check('drill A/B auto-load via lazy pipeline', async () => {
    const aToken = await waitFor(
      async () => (await $('module-a-body [data-testid="result-token"]').textContent())?.trim(),
      { label: 'A token' },
    );
    const bToken = await waitFor(
      async () => (await $('module-b-body [data-testid="result-token"]').textContent())?.trim(),
      { label: 'B token' },
    );
    if (!/^REAL-drill-a-\d{4}$/.test(aToken) || !/^REAL-drill-b-\d{4}$/.test(bToken)) {
      throw new Error(`bad tokens A=${aToken} B=${bToken}`);
    }
    globalThis.__E2E_TOKENS__ = { A0: aToken, B0: bToken };
    return `A=${aToken} B=${bToken}`;
  });

  await reporter.check('feature title present', async () => {
    const title = await page.locator('.lab-header h2').textContent();
    if (!title.includes('延迟路由加载错误恢复')) throw new Error(title);
    return title.trim();
  });

  await reporter.check('form selections bind to document and summary', async () => {
    await $('font-size').selectOption('24');
    await $('theme').selectOption('dark');
    await $('line-height').selectOption('1.8');
    await $('book').selectOption('history');
    await $('category').selectOption('tech');
    await $('note').fill('保留批注-UID5-0034');
    await $('keep-scroll').check();
    await sleep(120);
    const summary = await text('prefs-summary');
    for (const fragment of ['字号 24px', '主题 深色', '行距 1.8', '《历史长卷》', '分类 科技',
      '批注 14 字：「保留批注-UID5-0034」', '记住滚动 是']) {
      if (!summary.includes(fragment)) throw new Error(`summary missing ${fragment}: ${summary}`);
    }
    const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('uid5-0034-reader-prefs-v1')));
    if (stored.note !== '保留批注-UID5-0034' || stored.fontSize !== '24') throw new Error('prefs not persisted');
    return summary.replace(/\s+/g, ' ').slice(0, 120);
  });

  const applyScenario = async (scenario, target = 'a') => {
    await $('scenario-select').selectOption(scenario);
    await $('target-select').selectOption(target);
    await $('apply-scenario').click();
  };

  await reporter.check('version mismatch shows dedicated kind + refresh CTA', async () => {
    await applyScenario('version');
    const panel = await waitFor(
      () => $('module-a-body [data-testid="error-panel"]').getAttribute('data-kind'),
      { label: 'version panel' },
    );
    if (panel !== 'version') throw new Error(`kind=${panel}`);
    const kind = await text('error-kind');
    const code = await text('error-code');
    const http = await text('error-http');
    const pageV = await text('error-page-version');
    const serverV = await text('error-server-version');
    if (!kind.includes('版本不匹配') || code !== 'MODULE_VERSION_MISMATCH' || http !== '409') {
      throw new Error(`version detail ${kind}|${code}|${http}`);
    }
    if (pageV !== 'v3' || serverV !== 'v9') throw new Error(`versions ${pageV}/${serverV}`);
    await waitFor(async () => (await $('refresh-page').count()) > 0, { label: 'refresh CTA' });
    const retryButtonCount = await $('module-a-body [data-testid="retry-module"]').count();
    if (retryButtonCount !== 0) {
      throw new Error('version panel must not offer old-code module retry');
    }
    await page.screenshot({ path: path.join(ARTIFACTS, 'e2e-version-mismatch.png'), fullPage: true });
    return '409 v9 vs v3 + 刷新按钮';
  });

  await reporter.check('network failure classified as resource', async () => {
    await applyScenario('resource-502');
    const kind = await waitFor(
      () => $('module-a-body [data-testid="error-panel"]').getAttribute('data-kind'),
      { label: 'resource panel', timeout: 9000 },
    );
    if (kind !== 'resource') throw new Error(`kind=${kind}`);
    const code = await text('error-code');
    if (code !== 'RESOURCE_BAD_GATEWAY') throw new Error(`code=${code}`);
    return code;
  });

  await reporter.check('module evaluation throw classified as code', async () => {
    await applyScenario('code-fault');
    const kind = await waitFor(
      () => $('module-a-body [data-testid="error-panel"]').getAttribute('data-kind'),
      { label: 'code panel', timeout: 9000 },
    );
    if (kind !== 'code') throw new Error(`kind=${kind}`);
    const code = await text('error-code');
    if (code !== 'CODE_MODULE_EVAL_THREW') throw new Error(`code=${code}`);
    return code;
  });

  await reporter.check('missing lazy chunk classified as resource', async () => {
    await applyScenario('chunk-404');
    const kind = await waitFor(
      () => $('module-a-body [data-testid="error-panel"]').getAttribute('data-kind'),
      { label: 'chunk panel', timeout: 9000 },
    );
    if (kind !== 'resource') throw new Error(`kind=${kind}`);
    const code = await text('error-code');
    if (code !== 'CHUNK_LOAD_FAILED') throw new Error(`code=${code}`);
    return code;
  });

  await reporter.check('auto retry stops after 3 consecutive failures', async () => {
    await applyScenario('auto-fail');
    const note = await waitFor(async () => {
      const value = await $('module-a-body [data-testid="circuit-note"]').textContent();
      return value && value.includes('已连续失败 3 次') ? value : null;
    }, { label: 'circuit note', timeout: 9000 });
    return note.trim();
  });

  await reporter.check('mock server recorded exactly 3 plan attempts (initial + 2 auto)', async () => {
    const ledger = await api(base, '/api/ledger?scenario=auto-fail');
    const plans = ledger.records.filter((r) => r.phase === 'plan');
    if (plans.length !== 3) throw new Error(`plan requests=${plans.length}`);
    const labels = plans.map((r) => r.label).join(',');
    if (labels !== 'auto-fail-1,auto-fail-2,auto-fail-3') throw new Error(labels);
    if (plans.every((r) => r.status === 502) !== true) throw new Error('statuses not all 502');
    return `plan requests=${plans.length}`;
  });

  await reporter.check('retry rebuilds failed module A with a fresh token', async () => {
    await applyScenario('normal');
    const token = await waitFor(
      async () => (await $('module-a-body [data-testid="result-token"]').textContent())?.trim(),
      { label: 'A rebuilt token', timeout: 9000 },
    );
    if (!/^REAL-drill-a-\d{4}$/.test(token)) throw new Error(`token=${token}`);
    if (token === globalThis.__E2E_TOKENS__.A0) throw new Error('A token was not refreshed');
    globalThis.__E2E_TOKENS__.A1 = token;
    return `A=${token}`;
  });

  await reporter.check('other module B is not rebuilt', async () => {
    const bToken = (await $('module-b-body [data-testid="result-token"]').textContent())?.trim();
    const bCycle = await page.evaluate(() => window.__LRR__.lab.controllers.b.state.cycleToken);
    if (bToken !== globalThis.__E2E_TOKENS__.B0) throw new Error(`B token changed ${globalThis.__E2E_TOKENS__.B0} -> ${bToken}`);
    if (!bCycle) throw new Error('B cycle missing');
    return `B before=${globalThis.__E2E_TOKENS__.B0} after=${bToken}`;
  });

  await reporter.check('form selections and note preserved across retry', async () => {
    const snapshot = await page.evaluate(() => JSON.stringify(window.__LRR__.prefs.get()));
    const prefs = JSON.parse(snapshot);
    if (prefs.fontSize !== '24' || prefs.theme !== 'dark' || prefs.lineHeight !== '1.8' ||
      prefs.book !== 'history' || prefs.category !== 'tech' || prefs.note !== '保留批注-UID5-0034' ||
      prefs.keepScroll !== true) {
      throw new Error(snapshot);
    }
    const noteValue = await $('note').inputValue();
    if (noteValue !== '保留批注-UID5-0034') throw new Error(`note=${noteValue}`);
    return snapshot;
  });

  return { applyScenario };
}
