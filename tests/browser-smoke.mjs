import assert from 'node:assert/strict';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);

const BASE = process.env.BASE ?? 'http://127.0.0.1:18009';
const EXECUTABLE = process.env.CHROMIUM_EXE || '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const SHOT = process.env.SHOT_PATH || '/tmp/uid5-0009-timeline.png';

const failures = [];
const check = (name, condition, extra = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`);
  if (!condition) failures.push(name);
};

const browser = await chromium.launch({ headless: true, executablePath: EXECUTABLE, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1680, height: 1100 } });
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !message.text().includes('favicon')) consoleErrors.push(message.text());
});
page.on('dialog', (dialog) => dialog.accept());

const storeId = (index = 0) => page.evaluate((i) => window.componentTimeline.store.order[i], index);
const clickRestore = async (id) => page.click(`[data-action="restore-node"][data-node-id="${id}"]`);
const waitForDiagnostic = async (text) => page.waitForFunction((expected) => document.querySelector('#runtime-diagnostics')?.textContent.includes(expected), text, { timeout: 8000 });

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#timeline-list .timeline-item');
  check('页面标题渲染', (await page.textContent('h1')).includes('组件状态时间线'));
  await page.waitForFunction(() => document.querySelector('#api-status')?.dataset.status === 'ok', null, { timeout: 8000 });
  check('Go 健康状态接入', (await page.textContent('#api-status')).includes('component-timeline-api/1.0'));
  check('初始时间线节点', await page.locator('#timeline-list .timeline-item').count() === 1);
  check('初始监听器与定时器诊断', (await page.textContent('#runtime-diagnostics')).includes('DOM 委托键 3') && (await page.textContent('#runtime-diagnostics')).includes('时钟定时器 1'));

  await page.fill('#draft-title', '浏览器草稿标题');
  await page.fill('#draft-note', '用于保存节点的草稿');
  await page.click('[data-action="save-draft"]');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 2);
  check('保存草稿生成节点', (await page.textContent('#node-count')) === '2');
  check('新节点包含草稿标题', (await page.locator('.timeline-item.is-current .node-title').textContent()).includes('浏览器草稿标题'));

  await page.click('[data-action="fetch-stage"]:not([data-slow])');
  await page.waitForSelector('#current-result .result-line');
  check('拉取结果进入当前视图', (await page.textContent('#current-result')).includes('req_'));
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 3);

  await page.click('[data-action="confirm-stage"]');
  await page.waitForSelector('#confirmation-panel .confirmation-card');
  check('确认结果显示约定 ID', (await page.textContent('#confirmation-panel')).includes('CFR-0001'));
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 4);
  check('确认节点为当前节点', (await page.locator('.timeline-item.is-current .node-title').textContent()).includes('确认结果'));

  await page.click('[data-action="external-update"]');
  await page.waitForFunction(() => document.querySelector('#data-version')?.textContent === 'ext-v2');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 5);

  const initialId = await storeId(0);
  await clickRestore(initialId);
  await page.waitForSelector('#version-banner.is-changed');
  check('恢复旧节点触发版本核对', (await page.textContent('#version-banner')).includes('ext-v1') && (await page.textContent('#version-banner')).includes('ext-v2'));
  check('恢复后旧确认不再占据视图', await page.locator('#confirmation-panel .confirmation-card').count() === 0);
  check('恢复后旧请求结果不再占据视图', (await page.textContent('#current-result')).includes('当前节点没有请求结果'));
  check('当前高亮回到初始节点', await page.locator('.timeline-item.is-current[data-node-id]').getAttribute('data-node-id') === initialId);

  await page.click('#sync-external-btn');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 6);
  check('核对后载入写入新分支', (await page.textContent('#branch-summary')).includes('恢复后新分支'));
  check('新分支节点成为当前节点', (await page.locator('.timeline-item.is-current .node-title').textContent()).includes('载入最新版本'));

  await page.evaluate((id) => window.componentTimeline.controller.restoreNode(id), initialId);
  await page.evaluate((id) => window.componentTimeline.controller.restoreNode(id), initialId);
  await waitForDiagnostic('恢复 3 次');
  const runtimeCounts = await page.evaluate(() => ({
    listeners: window.componentTimeline.view.registry.count,
    timers: window.componentTimeline.controller.timers.count,
    restores: window.componentTimeline.controller.diagnostics.restoreCalls,
  }));
  check('重复恢复不增加委托键或定时器', runtimeCounts.listeners === 3 && runtimeCounts.timers === 1 && runtimeCounts.restores === 3, JSON.stringify(runtimeCounts));

  await page.click('[data-action="reset-demo"]');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 1);
  await page.fill('#draft-title', '竞态演练草稿');
  await page.click('[data-action="save-draft"]');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 2);

  await page.click('[data-action="fetch-stage"][data-slow="1"]');
  await page.waitForFunction(() => !document.querySelector('#busy-indicator')?.hidden);
  const raceInitialId = await storeId(0);
  await clickRestore(raceInitialId);
  await page.waitForSelector('#version-banner.is-same');
  await waitForDiagnostic('丢弃旧响应 1');
  await page.waitForTimeout(400);
  check('慢请求被恢复世代丢弃', (await page.textContent('#runtime-diagnostics')).includes('丢弃旧响应 1'));
  check('慢请求没有新增时间线节点', await page.locator('#timeline-list .timeline-item').count() === 2);
  check('恢复后当前结果为空', (await page.textContent('#current-result')).includes('当前节点没有请求结果'));
  check('当前节点仍是恢复目标', await page.locator('.timeline-item.is-current').getAttribute('data-node-id') === raceInitialId);

  await page.fill('#draft-title', '清理后仍保留的草稿');
  await page.click('[data-action="clear-history"]');
  await page.waitForFunction(() => document.querySelectorAll('#timeline-list .timeline-item').length === 1);
  check('清理历史只保留当前节点', await page.locator('#timeline-list .timeline-item').count() === 1);
  check('未提交草稿在清历史后保留', await page.inputValue('#draft-title') === '清理后仍保留的草稿');
  check('事件流记录清理', (await page.textContent('#event-log')).includes('清理历史'));
  await page.screenshot({ path: SHOT, fullPage: true });
  check('浏览器无 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
  check('浏览器无 console error', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (error) {
  failures.push(`异常: ${error.stack}`);
  console.error(error);
  await page.screenshot({ path: '/tmp/uid5-0009-browser-error.png', fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\nBrowser smoke failed: ${failures.length}`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('\nBrowser smoke passed');
