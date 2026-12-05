#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:28091';
const CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:29222';

const consoleErrors = [];
const pageErrors = [];
let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name} ${detail}`);
  }
}

async function connectCdp() {
  const targets = await (await fetch(`${CDP_URL}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || targets[0];
  if (!target?.webSocketDebuggerUrl) throw new Error('未找到可用的 CDP page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') {
      pageErrors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || 'exception');
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map((arg) => arg.description || arg.value || '').join(' '));
    }
    if (message.method === 'Log.entryAdded' && message.params.entry?.level === 'error') {
      const entry = message.params.entry;
      consoleErrors.push(`${entry.url || ''} ${entry.text || ''}`.trim());
    }
  });

  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  return { ws, send };
}

async function evaluate(cdp, expression, awaitPromise = true) {
  const result = await cdp.send('Runtime.evaluate', {
    expression, awaitPromise, returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate failed');
  }
  return result.result.value;
}

async function waitFor(cdp, expression, timeoutMs = 12000) {
  const started = Date.now();
  let lastError = '';
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await evaluate(cdp, expression, false);
      if (value) return value;
    } catch (error) { lastError = error.message; }
    await sleep(80);
  }
  throw new Error(`等待超时: ${expression} ${lastError}`);
}

async function click(cdp, selector) {
  await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.click()`);
}

async function text(cdp, selector) {
  return evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.textContent || ''`, false);
}

async function count(cdp, selector) {
  return evaluate(cdp, `document.querySelectorAll(${JSON.stringify(selector)}).length`, false);
}

export { BASE_URL, consoleErrors, pageErrors, check, connectCdp, evaluate, waitFor, click, text, count };

const cdp = await connectCdp();
await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
await waitFor(cdp, `document.querySelector('#health-status')?.textContent.includes('Go API 已连接')`);
await waitFor(cdp, `document.querySelector('#field-applicantName')?.value === '林晓' && document.querySelector('input[data-row="row-hotel-001"][data-row-field="itemName"]')?.value === '上海酒店两晚'`);
check('页面渲染种子表单、重复组和 Go 连接状态', await text(cdp, '#form-meta').then((value) => value.includes('FORM-RESET-0058')));

await click(cdp, '#btn-sim-concurrent');
await waitFor(cdp, `document.querySelector('#sim-summary')?.textContent.includes('8 个并发请求返回 8 个不同')`);
check('并发 8 请求渲染 8 个 Go 实例', await count(cdp, '#sim-result tbody tr') === 8);
check('模拟器摘要报告全部唯一', (await text(cdp, '#sim-summary')).includes('allDistinct' ) || (await text(cdp, '#sim-summary')).includes('8 个不同实例'));

await click(cdp, '#btn-reset-open');
await waitFor(cdp, `!document.querySelector('#reset-modal').hidden && document.querySelectorAll('#inventory-visible .inv-item').length > 5`);
const inventoryCounts = await evaluate(cdp, `Array.from(document.querySelectorAll('.count-cell strong')).map((node) => node.textContent).join(',')`, false);
check('重置清单计数为 8 可见/5 隐藏/1 组/3 行/5 附件', inventoryCounts === '8,5,1,3,5', inventoryCounts);
for (const id of ['inventory-visible', 'inventory-hidden', 'inventory-groups', 'inventory-attachments']) {
  check(`清单区域 ${id} 非空`, await count(cdp, `#${id} .inv-item`) > 0);
}
await evaluate(cdp, `(() => {
  const fault = document.querySelector('#inject-failure');
  fault.checked = true;
  const confirm = document.querySelector('#confirm-inventory');
  confirm.checked = true;
  confirm.dispatchEvent(new Event('change', { bubbles: true }));
  return document.querySelector('#btn-modal-confirm').disabled;
})()`, false);
check('勾选确认后重置按钮可用', await evaluate(cdp, `document.querySelector('#btn-modal-confirm').disabled`, false) === false);

await click(cdp, '#btn-modal-confirm');
await waitFor(cdp, `!document.querySelector('#modal-error').hidden && document.querySelector('#modal-error').textContent.includes('已恢复')`);
check('重置失败弹窗说明已回滚', (await text(cdp, '#modal-error')).includes('原输入值'));
check('失败后可见字段恢复', await evaluate(cdp, `document.querySelector('#field-applicantName')?.value`, false) === '林晓');
check('失败后重复行顺序和错误值恢复', await evaluate(cdp, `document.querySelector('input[data-row="row-rail-002"][data-row-field="amount"]')?.value`, false) === '-128.50');
check('失败后重复组附件引用恢复', await count(cdp, `[data-row-card="row-taxi-003"] .att-chip`) === 2);
check('失败后条件隐藏字段值恢复', (await text(cdp, '#hidden-ledger')).includes('91310000MA1FL58X2K'));
await click(cdp, '#btn-modal-cancel');
await waitFor(cdp, `document.querySelector('#reset-modal').hidden === true`);

await click(cdp, '#btn-reset-open');
await waitFor(cdp, `!document.querySelector('#reset-modal').hidden && document.querySelectorAll('#inventory-visible .inv-item').length > 5`);
await evaluate(cdp, `(() => {
  document.querySelector('#inject-failure').checked = false;
  const confirm = document.querySelector('#confirm-inventory');
  confirm.checked = true;
  confirm.dispatchEvent(new Event('change', { bubbles: true }));
})()`, false);
await click(cdp, '#btn-modal-confirm');
await waitFor(cdp, `document.querySelector('#reset-modal').hidden === true && document.querySelector('#field-applicantName')?.value === ''`);
check('成功重置后清空可见输入', await evaluate(cdp, `document.querySelector('#field-applicantName')?.value`, false) === '');
await waitFor(cdp, `document.querySelectorAll('#snapshot-list [data-action="undo-snapshot"]').length > 0`);
const snapshotCountAfterReset = await count(cdp, '#snapshot-list .snapshot-item');
check('失败和成功生成两份独立快照', snapshotCountAfterReset === 2, `count=${snapshotCountAfterReset}`);
await click(cdp, '#snapshot-list [data-action="undo-snapshot"]');
await waitFor(cdp, `document.querySelector('#field-applicantName')?.value === '林晓' && document.querySelector('input[data-row="row-rail-002"][data-row-field="amount"]')?.value === '-128.50'`);
check('撤销恢复字段顺序与校验', (await text(cdp, '#validation-summary')).includes('已撤销快照'));

const basisHashBeforeRace = await evaluate(cdp, `document.querySelectorAll('#rework-basis .basis-cell')[3]?.querySelector('strong')?.textContent || ''`, false);
await click(cdp, '#btn-race-start');
await sleep(250);
await click(cdp, '#btn-race-cancel');
await waitFor(cdp, `document.querySelector('#race-note')?.textContent.includes('一致')`, 10000);
const raceNote = await text(cdp, '#race-note');
check('两处并发取消后依据哈希保持一致', raceNote.includes('一致') && raceNote.includes(basisHashBeforeRace), raceNote);
check('取消后未写入 A/B 改动', await evaluate(cdp, `document.querySelector('#main-value')?.value`, false) === 'protect-reset-snapshot' && await evaluate(cdp, `document.querySelector('#note-value')?.value`, false) === 'group-refs-together');

await click(cdp, `[data-action="restore-checkpoint"][data-id="cp-rework-001"]`);
await waitFor(cdp, `document.querySelector('#rework-basis')?.textContent.includes('cp-rework-001')`);
check('返回历史检查点后归档旧结果', await count(cdp, '#archive-list .archive-item') === 2);
check('已确认选择仍显示锁定', (await text(cdp, '#selection-list')).includes('已确认锁定') && (await text(cdp, '#selection-list')).includes('confirm-inventory-snapshot-undo'));
check('历史检查点选择已恢复', (await text(cdp, '#selection-list')).includes('return-for-supplement'));

await sleep(500);
const expectedNoise = consoleErrors.filter((entry) =>
  entry.includes('/api/reset/execute') || entry.includes('favicon'));
const unexpectedConsoleErrors = consoleErrors.filter((entry) => !expectedNoise.includes(entry));
check('浏览器无未捕获异常', pageErrors.length === 0, pageErrors.join('\n'));
check('浏览器无意外控制台错误', unexpectedConsoleErrors.length === 0, unexpectedConsoleErrors.join('\n'));
if (expectedNoise.length) console.log(`INFO 已过滤预期网络噪声 ${expectedNoise.length} 条（注入失败/图标）`);
cdp.ws.close();
if (failures > 0) {
  console.error(`\nBROWSER_SMOKE_FAILED: ${failures} 项失败`);
  process.exit(1);
}
console.log('\nBROWSER_SMOKE_OK');
