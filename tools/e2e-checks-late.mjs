import path from 'node:path';
import { ARTIFACTS, waitFor } from './e2e-lib.mjs';

const api = (base, suffix) => fetch(`${base}${suffix}`).then((r) => r.json());

export async function runLateAndRouteChecks({ page, reporter, base }) {
  const cssFromSpec = (spec) => spec.split(/\s+/).map((token) => {
    if (/^[a-zA-Z0-9_-]+$/.test(token)) return `[data-testid="${token}"]`;
    return token.replace(/^([a-zA-Z0-9_-]+)(\[)/, '[data-testid="$1"]$2');
  }).join(' ');
  const $ = (spec) => page.locator(cssFromSpec(spec));
  const text = async (testid) => (await $(testid).first().textContent())?.trim() || '';
  const applyScenario = async (scenario, target = 'a') => {
    await $('scenario-select').selectOption(scenario);
    await $('target-select').selectOption(target);
    await $('apply-scenario').click();
  };

  await reporter.check('late success display matches real server result', async () => {
    await applyScenario('late-ok');
    const domToken = await waitFor(
      async () => {
        const value = await $('module-a-body [data-testid="result-token"]').textContent();
        return /^REAL-OK-[0-9a-f]{8}$/.test(value?.trim() || '') ? value.trim() : null;
      },
      { label: 'late ok token', timeout: 9000 },
    );
    const ledgerToken = await waitFor(async () => {
      const ledger = await api(base, '/api/ledger?scenario=late-ok');
      const rec = [...ledger.records].reverse().find((r) => r.resultToken === domToken);
      return rec ? rec.resultToken : null;
    }, { label: 'ledger pairing', timeout: 6000 });
    if (ledgerToken !== domToken) throw new Error(`dom=${domToken} ledger=${ledgerToken}`);
    globalThis.__E2E_TOKENS__.lateOk = domToken;
    return `dom=${domToken} ledger=${ledgerToken}`;
  });

  await reporter.check('reconcile readout shows the same real token', async () => {
    const token = globalThis.__E2E_TOKENS__.lateOk;
    const readout = await waitFor(async () => {
      const value = await $('module-a-reconcile [data-testid="reconcile-text"]').textContent();
      return value?.includes(token) ? value.trim() : null;
    }, { label: 'reconcile token', timeout: 5000 });
    return readout;
  });

  await reporter.check('loading placeholder offers a cancel action', async () => {
    await applyScenario('cancel-race');
    await waitFor(() => $('module-a-body [data-testid="cancel-load"]').count().then((n) => n > 0),
      { label: 'cancel button', timeout: 5000 });
    const placeholder = await $('module-a-body [data-testid="loading-placeholder"]').getAttribute('data-phase');
    return `phase=${placeholder}`;
  });

  await reporter.check('cancel commits the explicit canceled node', async () => {
    await $('module-a-body [data-testid="cancel-load"]').click();
    await waitFor(() => $('module-a-body [data-testid="cancel-panel"]').count().then((n) => n > 0),
      { label: 'cancel panel' });
    const title = await text('cancel-title');
    const badge = await $('module-a-badge').textContent();
    const status = await page.evaluate(() => window.__LRR__.lab.controllers.a.state.status);
    if (title !== '已取消加载' || !badge.includes('已取消') || status !== 'canceled') {
      throw new Error(`title=${title} badge=${badge} status=${status}`);
    }
    return `state=${status}`;
  });

  await reporter.check('canceled node stays stable after the late result arrives', async () => {
    await new Promise((r) => setTimeout(r, 2300));
    const panelCount = await $('module-a-body [data-testid="cancel-panel"]').count();
    const tokenCount = await $('module-a-body [data-testid="result-token"]').count();
    const status = await page.evaluate(() => window.__LRR__.lab.controllers.a.state.status);
    if (panelCount !== 1 || tokenCount !== 0 || status !== 'canceled') {
      throw new Error(`panel=${panelCount} tokens=${tokenCount} status=${status}`);
    }
    return `state=${status}`;
  });

  await reporter.check('server ledger records the real late outcome after cancel', async () => {
    const cycleToken = await page.evaluate(
      () => window.__LRR__.lab.controllers.a.state.cancelInfo.cycleToken,
    );
    const record = await waitFor(async () => {
      const ledger = await api(base, '/api/ledger');
      return ledger.records.find((r) => r.cycleToken === cycleToken && r.phase === 'content' && r.state === 'done');
    }, { label: 'canceled cycle ledger record', timeout: 6000 });
    if (!record.clientCanceled || !/^REAL-OK-[0-9a-f]{8}$/.test(record.resultToken)) {
      throw new Error(JSON.stringify(record));
    }
    globalThis.__E2E_TOKENS__.cancelReal = record.resultToken;
    return `ok ${record.resultToken} canceled=${record.clientCanceled}`;
  });

  await reporter.check('UI reconcile status equals the real late result', async () => {
    const token = globalThis.__E2E_TOKENS__.cancelReal;
    const readout = await waitFor(async () => {
      const value = await $('module-a-reconcile [data-testid="reconcile-text"]').textContent();
      return value?.includes(token) && value.includes('请求被取消') ? value.trim() : null;
    }, { label: 'cancel reconcile', timeout: 6000 });
    await page.screenshot({ path: path.join(ARTIFACTS, 'e2e-cancel-race.png'), fullPage: true });
    return readout;
  });

  await reporter.check('tech route lazy-loads its reading module', async () => {
    await page.locator('.main-nav a[data-route="tech"]').click();
    const view = await waitFor(
      () => $('reader-view[data-reader-key="tech"]').count().then((n) => n > 0),
      { label: 'tech reader' },
    );
    if (!view) throw new Error('tech view missing');
    const title = await text('reader-title');
    const paragraphs = await $('reader-view [data-testid="article-paragraph"]').count();
    if (!title.includes('科技前沿') || paragraphs !== 3) throw new Error(`title=${title} paragraphs=${paragraphs}`);
    return `${title} paragraphs=${paragraphs}`;
  });

  await reporter.check('reader preferences apply to the lazy article', async () => {
    await $('font-size').selectOption('20');
    await new Promise((r) => setTimeout(r, 150));
    const fontSize = await page.evaluate(() => {
      const paragraph = document.querySelector('[data-testid="reader-view"] [data-testid="article-paragraph"]');
      return paragraph ? getComputedStyle(paragraph).fontSize : '';
    });
    if (fontSize !== '20px') throw new Error(`computed font-size=${fontSize}`);
    return fontSize;
  });

  await reporter.check('history route loads independently', async () => {
    await page.locator('.main-nav a[data-route="history"]').click();
    await waitFor(() => $('reader-view[data-reader-key="history"]').count().then((n) => n > 0),
      { label: 'history reader' });
    const historyView = page.locator('[data-testid="reader-view"][data-reader-key="history"]');
    const title = (await historyView.locator('[data-testid="reader-title"]').textContent())?.trim() || '';
    const paragraphs = await historyView.locator('[data-testid="article-paragraph"]').count();
    const token = await waitFor(
      async () => (await historyView.locator('[data-testid="result-token"]').textContent())?.trim(),
      { label: 'history token' },
    );
    if (!title.includes('历史长卷') || paragraphs !== 3 || !/^REAL-history-\d{4}$/.test(token)) {
      throw new Error(`${title} p=${paragraphs} token=${token}`);
    }
    return title;
  });

  await reporter.check('returning to feature page preserves form and canceled module node', async () => {
    await page.locator('.main-nav a[data-route="lazy-error"]').click();
    await waitFor(() => $('view-lazy-error').isVisible(), { label: 'lab visible' });
    const status = await page.evaluate(() => window.__LRR__.lab.controllers.a.state.status);
    const badge = await $('module-a-badge').textContent();
    const note = await $('note').inputValue();
    const font = await $('font-size').inputValue();
    if (status !== 'canceled' || !badge.includes('已取消')) throw new Error(`A node drifted: ${status} ${badge}`);
    if (note !== '保留批注-UID5-0034') throw new Error(`note=${note}`);
    if (font !== '20') throw new Error(`font=${font}`);
    await page.screenshot({ path: path.join(ARTIFACTS, 'e2e-final.png'), fullPage: true });
    return `note=${note} hostA=${status} font=${font}`;
  });

  await reporter.check('global verification hook exposes both module controllers', async () => {
    const ok = await page.evaluate(() => Boolean(
      window.__LRR__?.lab?.controllers?.a && window.__LRR__?.lab?.controllers?.b && window.__LRR__.prefs,
    ));
    if (!ok) throw new Error('hook missing controllers/prefs');
    return 'controllers a/b + prefs';
  });

  await reporter.check('no uncaught page errors during all scenarios', async () => {
    if (reporter.pageErrors.length !== 0) {
      throw new Error(`pageErrors: ${reporter.pageErrors.slice(0, 3).join(' | ')}`);
    }
    return 'pageErrors=0';
  });
}
