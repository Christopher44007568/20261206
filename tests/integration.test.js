import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { SampleApiClient } from '../web/js/api-client.js';
import { BrowserStage } from '../web/js/app.js';

const BIN = fileURLToPath(new URL('../bin/sample-api', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
let server;
let client;
let skipReason = null;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

class MemoryStorage {
  constructor() {
    this._map = new Map();
  }
  getItem(key) {
    return this._map.has(key) ? this._map.get(key) : null;
  }
  setItem(key, value) {
    this._map.set(key, String(value));
  }
  removeItem(key) {
    this._map.delete(key);
  }
}

before(async () => {
  if (!existsSync(BIN)) {
    skipReason = '缺少 bin/sample-api，请先运行 npm run build:api';
    return;
  }
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  server = spawn(BIN, ['-addr', `127.0.0.1:${port}`, '-web', 'web'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(d));

  client = new SampleApiClient(base, fetch);
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await client.getVersion();
      break;
    } catch {
      if (Date.now() > deadline) throw new Error('样例接口启动超时');
      await delay(50);
    }
  }
});

after(() => {
  if (server) {
    server.kill('SIGTERM');
    server = null;
  }
});

function guarded(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    await fn(t);
  });
}

guarded('真实样例接口在头部和载荷标明响应版本', async () => {
  const version = await client.getVersion();
  assert.equal(version.apiVersion, 'sample-api/1.0');

  const data = await client.queryRecords({ page: 1, pageSize: 5 });
  assert.equal(data.apiVersion, 'sample-api/1.0');
  assert.equal(data.items.length, 5);
  // 接口响应不携带选择字段，页面选择只能由浏览器侧维护。
  for (const item of data.items) {
    assert.ok(!('selected' in item));
  }
});

guarded('通过 BrowserStage 翻页与筛选，选择保持稳定且版本可见', async () => {
  const stage = new BrowserStage({ apiClient: client, storage: new MemoryStorage() });
  await stage.enter();
  assert.equal(stage.apiVersion, 'sample-api/1.0');

  const firstId = stage.store.list()[0].id;
  stage.toggleSelection(firstId);

  await stage.goToPage(2);
  assert.equal(stage.page, 2);
  await stage.back();
  assert.equal(stage.page, 1);
  assert.equal(stage.selection.isSelected(firstId), true, '翻页往返后选择不变');

  stage.setFilterInput('Beijing');
  await stage.applyFilter();
  assert.equal(stage.appliedFilter, 'Beijing');
  assert.equal(stage.selection.isSelected(firstId), true, '跨筛选选择身份稳定');
});

guarded('重复查询不重复应用，历史节点不膨胀', async () => {
  const stage = new BrowserStage({ apiClient: client, storage: new MemoryStorage() });
  await stage.enter();
  const lengthBefore = stage.history.length;
  const dup = await stage.goToPage(1);
  assert.equal(dup.deduped, true);
  assert.equal(stage.history.length, lengthBefore);
});

guarded('服务进程只启动一次并可被正常关闭', async () => {
  if (skipReason) return;
  assert.ok(server.pid > 0);
  const exit = once(server, 'exit');
  server.kill('SIGTERM');
  const [code] = await exit;
  assert.equal(code === 0 || code === null, true);
  server = null;
});
