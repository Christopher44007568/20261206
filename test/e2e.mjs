// 针对运行中 Go 服务的端到端冒烟：node test/e2e.mjs [baseURL]
import assert from 'node:assert/strict';

const base = process.argv[2] || 'http://localhost:18100';

async function api(path, options) {
  const res = await fetch(`${base}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = await res.json();
  return { status: res.status, body };
}

const post = (path, payload) => api(path, { method: 'POST', body: JSON.stringify(payload) });

const id = (suffix) => `e2e-${Date.now()}-${suffix}`;

// 1. 正常写入与同身份幂等重放
const rid1 = id('ok');
const r1 = await post('/api/apply', { itemId: 'counter-a', delta: 5, baseVersion: 1, requestId: rid1 });
assert.equal(r1.status, 200);
assert.equal(r1.body.applied, true);
const r1b = await post('/api/apply', { itemId: 'counter-a', delta: 5, baseVersion: 1, requestId: rid1 });
assert.equal(r1b.body.attempts, 2, '重放沿用原请求身份');
assert.equal(r1b.body.value, r1.body.value, '幂等重放不重复应用');

// 2. 超时模式：服务端内部重放一次，业务只生效一次
await post('/api/fault', { mode: 'timeout' });
const rid2 = id('timeout');
const r2 = await post('/api/apply', { itemId: 'counter-a', delta: 2, baseVersion: 2, requestId: rid2 });
assert.equal(r2.status, 200);
assert.equal(r2.body.attempts, 2, '超时后重放一次');
assert.equal(r2.body.applied, true);

// 3. 确定性失败不污染数据；成功操作保留
const valueBeforeFail = (await api('/api/items')).body.find((i) => i.id === 'counter-a').value;
await post('/api/fault', { mode: 'fail' });
const r3 = await post('/api/apply', { itemId: 'counter-a', delta: 9, baseVersion: 3, requestId: id('fail') });
assert.equal(r3.status, 500);
const valueAfterFail = (await api('/api/items')).body.find((i) => i.id === 'counter-a').value;
assert.equal(valueAfterFail, valueBeforeFail, '失败只影响自身，其他成功结果保留');

// 4. 冲突与刷新核对
await post('/api/fault', { mode: 'conflict' });
const rid4 = id('conflict');
const r4 = await post('/api/apply', { itemId: 'counter-b', delta: 7, baseVersion: 1, requestId: rid4 });
assert.equal(r4.status, 409);
assert.equal(r4.body.record.requestId, rid4, '冲突响应携带请求身份记录');
const rec4 = await api(`/api/reconcile?requestId=${rid4}`);
assert.equal(rec4.body.known, true);
assert.equal(rec4.body.record.applied, false, '刷新核对不会把未应用操作报成成功');

// 5. 人工选择后冲突解决
await post('/api/fault', { mode: 'none' });
const r5 = await post('/api/resolve', { itemId: 'counter-b', delta: 7, baseVersion: 1, requestId: rid4 });
assert.equal(r5.status, 200);
assert.equal(r5.body.applied, true);

// 6. 未知身份核对支持安全完成回滚
const unknown = await api(`/api/reconcile?requestId=${id('unknown')}`);
assert.equal(unknown.body.known, false);

console.log('e2e smoke: all assertions passed');
