import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const port = process.env.SMOKE_PORT || '18035';
const base = `http://127.0.0.1:${port}`;
const storageKey = 'cross-route-batch-selection:v1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  checks.push({ name, ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` :: ${detail}` : ''}`);
  return ok;
}

async function waitFor(label, predicate, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

async function loadPlaywright() {
  const requireFrom = (manifest) => {
    try {
      const require = createRequire(manifest);
      return require('playwright');
    } catch {
      return null;
    }
  };
  return requireFrom('/home/hj/userfeedback2/uid5-0043/package.json')
    ?? requireFrom('/home/hj/pwtest/package.json')
    ?? await import('playwright');
}

async function startServer() {
  const binary = join('/tmp', 'uid5-0035-browser-smoke-server');
  execFileSync('go', ['build', '-o', binary, './cmd/server'], { cwd: root, stdio: 'inherit' });
  const logChunks = [];
  const server = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, PORT: port, WEB_DIR: join(root, 'web') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => logChunks.push(chunk));
  server.stderr.on('data', (chunk) => logChunks.push(chunk));

  await waitFor('Go health', async () => {
    try {
      const response = await fetch(`${base}/api/health`);
      return response.ok ? response.json() : null;
    } catch {
      return null;
    }
  }, 30000);
  return {
    server,
    logs: () => Buffer.concat(logChunks).toString('utf8'),
    stop: () => {
      server.kill('SIGTERM');
      try { writeFileSync(join(root, 'artifacts', 'browser-smoke-server.log'), Buffer.concat(logChunks)); } catch {}
    },
  };
}

async function launchBrowser(playwright) {
  const args = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'];
  try {
    return await playwright.chromium.launch({ headless: true, args });
  } catch {
    return await playwright.chromium.launch({
      headless: true,
      executablePath: '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
      args,
    });
  }
}

async function readStorage(page) {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, storageKey);
}

async function runScenario({ page, context, base, check, waitFor, sleep, readStorage }) {
  const api = context.request;
  await api.post(`${base}/api/admin/reset`);
  await page.goto(`${base}/#/list`, { waitUntil: 'networkidle' });
  await waitFor('列表首行', () => page.locator('[data-testid="record-row-REC-001"]').count().then((count) => count > 0));

  await page.selectOption('[data-testid="filter-category"]', 'order');
  await waitFor('分类筛选结果', async () => (await page.locator('[data-testid="list-meta"]').textContent()).includes('共 6 条'));
  await page.waitForSelector('[data-testid="record-row-REC-013"]');

  await page.evaluate(() => window.scrollTo(0, 360));
  await sleep(380);
  const scrollBeforeDetail = await page.evaluate(() => window.scrollY);
  let stored = await readStorage(page);
  check('滚动位置写入 localStorage', stored.scroll.routes.list.top > 0, `top=${stored.scroll.routes.list.top}`);

  for (const id of ['REC-001', 'REC-005']) {
    await page.click(`[data-testid="record-row-${id}"] .record-check`);
    await waitFor(`复选框 ${id} 选中`, () => page.locator(`[data-testid="record-checkbox-${id}"]`).isChecked());
  }
  await waitFor('选择计数为 2', () => page.locator('[data-testid="selection-count"]').textContent().then((text) => text.includes('已选 2 项')));
  stored = await readStorage(page);
  check('选择集合按稳定 ID 保存且有序去重', JSON.stringify(stored.selection.ids) === JSON.stringify(['REC-001', 'REC-005']), JSON.stringify(stored.selection.ids));

  await page.click('[data-testid="record-link-REC-001"]');
  await waitFor('详情路由', () => page.waitForSelector('[data-testid="detail-view"]').then(() => true));
  check('详情显示稳定 ID', (await page.locator('[data-testid="detail-id"]').first().textContent()).includes('REC-001'));
  check('详情恢复该记录选中态', await page.locator('[data-testid="detail-checkbox"]').isChecked());
  check('详情展示 Go 固定字段契约', await page.locator('[data-testid="proxy-contract"]').count() === 1);

  await page.click('[data-testid="detail-back"]');
  await waitFor('返回列表路由', () => page.waitForSelector('[data-testid="list-view"]').then(() => true));
  await waitFor('筛选恢复为 order', async () => (await page.inputValue('[data-testid="filter-category"]')) === 'order');
  await waitFor('选择恢复为 2 项', () => page.locator('[data-testid="selection-count"]').textContent().then((text) => text.includes('已选 2 项')));
  await waitFor('当前页复选框恢复', () => Promise.all(['REC-001', 'REC-005'].map((id) => page.locator(`[data-testid="record-checkbox-${id}"]`).isChecked())).then((values) => values.every(Boolean)));
  await waitFor('滚动位置恢复', async () => Math.abs((await page.evaluate(() => window.scrollY)) - scrollBeforeDetail) < 28);
  const scrollAfterReturn = await page.evaluate(() => window.scrollY);
  check('列表→详情→返回恢复筛选/选择/滚动', Math.abs(scrollAfterReturn - scrollBeforeDetail) < 28, `before=${scrollBeforeDetail} after=${scrollAfterReturn}`);

  await page.click('[data-testid="record-link-REC-005"]');
  await waitFor('第二次详情', () => page.waitForSelector('[data-testid="detail-view"]').then(() => true));
  await page.click('[data-testid="detail-back"]');
  await waitFor('第二次返回列表', () => page.waitForSelector('[data-testid="list-view"]').then(() => true));
  await sleep(250);
  stored = await readStorage(page);
  check('多次往返不重复加入同一记录', stored.selection.ids.length === 2 && new Set(stored.selection.ids).size === 2, JSON.stringify(stored.selection.ids));

  await page.reload({ waitUntil: 'networkidle' });
  await waitFor('刷新后列表', () => page.waitForSelector('[data-testid="record-row-REC-001"]').then(() => true));
  await waitFor('刷新后筛选保留', async () => (await page.inputValue('[data-testid="filter-category"]')) === 'order');
  await waitFor('刷新后选择保留', () => page.locator('[data-testid="selection-count"]').textContent().then((text) => text.includes('已选 2 项')));
  await waitFor('刷新后滚动恢复', async () => (await page.evaluate(() => window.scrollY)) > 0);

  await page.selectOption('[data-testid="filter-category"]', 'all');
  await waitFor('全部筛选 24 条', async () => (await page.locator('[data-testid="list-meta"]').textContent()).includes('共 24 条'));
  const deleteResponse = await api.post(`${base}/api/admin/records/delete`, { data: { id: 'REC-001' } });
  check('Go 台账支持注入途中删除', deleteResponse.ok());

  await page.click('[data-testid="nav-invalid"]');
  await waitFor('失效清单出现 REC-001', () => page.waitForSelector('[data-testid="invalid-row-REC-001"]').then(() => true));
  check('失效清单计数为 1', (await page.locator('[data-testid="invalid-count"]').textContent()).trim() === '1');
  check('删除目标后其他选择保留', (await page.locator('[data-testid="selection-count"]').textContent()).includes('已选 1 项'));
  stored = await readStorage(page);
  check('被删 ID 移出活动选择但进入失效清单', JSON.stringify(stored.selection.ids) === JSON.stringify(['REC-005']) && stored.invalid.some((entry) => entry.id === 'REC-001' && entry.reason === 'record_deleted'), JSON.stringify({ selection: stored.selection.ids, invalid: stored.invalid }));

  await page.click('[data-testid="clear-selection"]');
  await waitFor('清空后计数为 0', () => page.locator('[data-testid="selection-count"]').textContent().then((text) => text.includes('已选 0 项')));
  stored = await readStorage(page);
  check('清空选择只改本地集合', Array.isArray(stored.selection.ids) && stored.selection.ids.length === 0);
  const survivingResponse = await api.get(`${base}/api/proxy/cross-route-batch-selection?view=detail&id=REC-005`);
  const surviving = await survivingResponse.json();
  check('清空选择没有删除业务数据', survivingResponse.ok() && surviving.items[0]?.id === 'REC-005', JSON.stringify(surviving));
  const deletedResponseCheck = await api.get(`${base}/api/proxy/cross-route-batch-selection?view=detail&id=REC-001`);
  check('显式途中删除的记录保持 404', deletedResponseCheck.status() === 404);

  await page.click('[data-testid="nav-list"]');
  await waitFor('回到列表选择批量目标', () => page.waitForSelector('[data-testid="record-row-REC-002"]').then(() => true));
  for (const id of ['REC-002', 'REC-003', 'REC-004', 'REC-005', 'REC-006', 'REC-007']) {
    await page.click(`[data-testid="record-row-${id}"] .record-check`);
  }
  await waitFor('批量目标选择 6 项', () => page.locator('[data-testid="selection-count"]').textContent().then((text) => text.includes('已选 6 项')));

  await page.selectOption('[data-testid="batch-action"]', 'mark-review');
  await page.click('[data-testid="run-batch"]');
  await waitFor('取消按钮出现', () => page.locator('[data-testid="cancel-batch"]').isVisible());
  await page.click('[data-testid="cancel-batch"]');
  await waitFor('坞状态显示已取消', async () => (await page.locator('[data-testid="batch-status"]').textContent()).includes('已取消'), 15000);

  await page.click('[data-testid="nav-batch"]');
  await waitFor('批量工作台', () => page.waitForSelector('[data-testid="batch-view"]').then(() => true));
  await waitFor('任务卡片显示已取消', async () => (await page.locator('.task-status').last().textContent()).includes('已取消'));
  const canceledCard = page.locator('[data-testid^="task-card-"]').last();
  check('取消的任务保留已完成结果', (await canceledCard.locator('.task-results li.result-success').count()) >= 1);

  let objectsResponse = await api.get(`${base}/api/batch/objects?action=mark-review`);
  let objects = await objectsResponse.json();
  check('取消后服务端对象按稳定 ID 去重', objects.objects.length >= 1 && new Set(objects.objects.map((object) => object.objectId)).size === objects.objects.length, JSON.stringify(objects.objects));

  await page.locator('[data-testid^="rerun-task-"]').last().click();
  await waitFor('再次执行同类动作完成', async () => (await page.locator('[data-testid="batch-status"]').textContent()).includes('已完成 6/6'), 20000);
  await page.click('[data-testid="nav-compare"]');
  await waitFor('对比视图', () => page.waitForSelector('[data-testid="compare-view"]').then(() => true));
  await waitFor('首次对比生成 6 个差异源', () => page.locator('[data-testid="diff-list"] .diff-row').count().then((count) => count === 6), 12000);
  const firstDiffCount = await page.locator('[data-testid="diff-list"] .diff-row').count();
  check('取消片段与完整重跑可比较', firstDiffCount === 6, `diffCount=${firstDiffCount}`);
  check('每个差异项都有来源入口', await page.locator('[data-testid^="diff-source-"]').count() === firstDiffCount);

  await page.click('[data-testid="diff-source-REC-002"]');
  await waitFor('差异源详情', () => page.waitForSelector('[data-testid="detail-view"]').then(() => true));
  check('差异源保留 compare 上下文', (await page.url()).includes('from=compare'));
  await page.click('[data-testid="detail-back"]');
  await waitFor('从差异源返回对比页', () => page.waitForSelector('[data-testid="compare-view"]').then(() => true));
  check('返回后对比结果仍可核对', await page.locator('[data-testid="diff-list"] .diff-row').count() === firstDiffCount);

  await page.click('[data-testid="nav-batch"]');
  await page.locator('[data-testid^="rerun-task-"]').last().click();
  await waitFor('第三次同类动作完成', async () => (await page.locator('[data-testid="batch-status"]').textContent()).includes('已完成 6/6'), 20000);
  await page.click('[data-testid="nav-compare"]');
  await waitFor('最新两次运行对比', () => page.waitForSelector('[data-testid="compare-summary"]').then(() => true));
  await waitFor('六个记录均为更新差异', () => page.locator('[data-testid="diff-list"] .diff-row.diff-changed').count().then((count) => count === 6), 12000);
  const summaryText = (await page.locator('[data-testid="compare-summary"]').textContent()).replace(/\s+/g, '');
  check('重复执行后仍能回到每个差异源', summaryText.includes('6') && await page.locator('[data-testid^="diff-source-"]').count() === 6, summaryText);

  objectsResponse = await api.get(`${base}/api/batch/objects?action=mark-review`);
  objects = await objectsResponse.json();
  check('重复动作更新已有对象而不是复制', objects.objects.length === 6 && objects.objects.every((object) => object.revision >= 2), JSON.stringify(objects.objects.map((object) => ({ id: object.recordId, revision: object.revision }))));

  await page.click('[data-testid="diff-source-REC-003"]');
  await waitFor('第二个差异源详情', () => page.waitForSelector('[data-testid="detail-view"]').then(() => true));
  await page.click('[data-testid="detail-back"]');
  await waitFor('第二个差异源返回对比', () => page.waitForSelector('[data-testid="compare-view"]').then(() => true));
  check('差异源往返链路可用', await page.locator('[data-testid="diff-list"] .diff-row').count() === 6);
}

async function main() {
  mkdirSync(join(root, 'artifacts'), { recursive: true });
  const serverHandle = await startServer();
  const playwright = await loadPlaywright();
  const browser = await launchBrowser(playwright);
  const context = await browser.newContext({ viewport: { width: 1365, height: 820 } });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`[browser-error] ${message.text()}`);
  });
  page.on('pageerror', (error) => console.log(`[pageerror] ${error.message}`));

  try {
    await runScenario({ page, context, base, check, waitFor, sleep, readStorage });
  } finally {
    await page.screenshot({ path: join(root, 'artifacts', 'browser-smoke-final.png'), fullPage: true }).catch(() => {});
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    serverHandle.stop();
    const passed = checks.filter((item) => item.ok).length;
    const result = { uid: '5-0035', total: checks.length, passed, failed: checks.length - passed, checks };
    writeFileSync(join(root, 'artifacts', 'browser-smoke-result.json'), JSON.stringify(result, null, 2));
    console.log(`\n== 浏览器冒烟结果：${passed}/${checks.length} 通过 ==`);
    if (checks.some((item) => !item.ok)) {
      console.error(serverHandle.logs().slice(-4000));
      process.exitCode = 1;
    }
  }
}

main().catch((error) => {
  console.error('浏览器冒烟执行异常:', error);
  process.exit(1);
});
