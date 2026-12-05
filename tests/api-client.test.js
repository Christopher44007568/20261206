import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SampleApiClient } from '../web/js/api-client.js';

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

test('响应版本优先取响应头，回退载荷字段', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse(200, { apiVersion: 'body/v1', page: 1, pageSize: 10, total: 1, items: [{ id: 'r1' }] }, {
      'X-Api-Version': 'header/v1'
    });
  };
  const client = new SampleApiClient('http://local', fetchImpl);
  const result = await client.queryRecords({ q: 'a', page: 2, pageSize: 5 });
  assert.equal(result.apiVersion, 'header/v1');
  assert.match(calls[0], /\/api\/records/);
  assert.match(calls[0], /q=a/);
  assert.match(calls[0], /page=2/);

  const fallbackFetch = async () =>
    jsonResponse(200, { apiVersion: 'body-only/v2', items: [] });
  const fallback = await new SampleApiClient('http://local', fallbackFetch).queryRecords();
  assert.equal(fallback.apiVersion, 'body-only/v2');
});

test('未标明版本或缺少 items 依据时拒绝处理，不填假值', async () => {
  const noVersion = async () => jsonResponse(200, { items: [] });
  await assert.rejects(
    () => new SampleApiClient('http://local', noVersion).queryRecords(),
    /版本/
  );

  const noItems = async () =>
    jsonResponse(200, { apiVersion: 'v1', rows: [] }, { 'X-Api-Version': 'v1' });
  await assert.rejects(
    () => new SampleApiClient('http://local', noItems).queryRecords(),
    /items 依据/
  );
});

test('HTTP 错误状态抛出异常，调用方可以保留现有项目', async () => {
  const failing = async () => jsonResponse(503, { apiVersion: 'v1', items: [] }, { 'X-Api-Version': 'v1' });
  await assert.rejects(
    () => new SampleApiClient('http://local', failing).queryRecords(),
    /503/
  );
});

test('客户端不读写任何选择字段', async () => {
  let seenBody = null;
  const fetchImpl = async () => {
    const body = { apiVersion: 'v1', items: [{ id: 'r1', name: 'A' }] };
    seenBody = body;
    return jsonResponse(200, body, { 'X-Api-Version': 'v1' });
  };
  const result = await new SampleApiClient('http://local', fetchImpl).queryRecords();
  assert.ok(!('selected' in result));
  assert.ok(!('selection' in result));
  assert.ok(!('selected' in result.items[0]));
  assert.ok(seenBody !== null);
});

test('getVersion 返回服务版本信息', async () => {
  const fetchImpl = async () =>
    jsonResponse(200, { apiVersion: 'sample-api/1.0', service: 'svc' }, {
      'X-Api-Version': 'sample-api/1.0'
    });
  const version = await new SampleApiClient('http://local', fetchImpl).getVersion();
  assert.equal(version.apiVersion, 'sample-api/1.0');
  assert.equal(version.service, 'svc');
});
