import test from 'node:test';
import assert from 'node:assert/strict';

import { migrateQuery, canonicalQuery, V1, V2, DEFAULT_PAGE_SIZE } from './migrate.js';

test('legacy v1 params migrate to v2 without loss', () => {
  const result = migrateQuery('q=shoes&fq=color:red,size:42&rows=50&p=3&anchor=item-7');
  assert.equal(result.fromVersion, V1);
  assert.equal(result.state.version, V2);
  assert.equal(result.state.keyword, 'shoes');
  assert.equal(result.state.size, 50);
  assert.equal(result.state.page, 3);
  assert.equal(result.state.scroll, 'item-7');
  assert.deepEqual(result.state.facets, [
    { field: 'color', value: 'red' },
    { field: 'size', value: '42' },
  ]);
  assert.equal(result.warnings.length, 0);
  assert.equal(
    result.canonicalQuery,
    'v=2&q=shoes&f=color%3Ared&f=size%3A42&size=50&page=3&scroll=item-7',
  );
});

test('corrupt params are dropped individually and never clear the query', () => {
  const result = migrateQuery(
    'v=2&q=phone&f=badfacet,color:blue&size=99&page=-2&scroll=BAD%20ANCHOR&utm=keepme',
  );
  assert.equal(result.state.keyword, 'phone');
  assert.deepEqual(result.state.facets, [{ field: 'color', value: 'blue' }]);
  assert.equal(result.state.size, DEFAULT_PAGE_SIZE);
  assert.equal(result.state.page, 1);
  assert.equal(result.state.scroll, '');
  assert.equal(result.warnings.length, 4);
  assert.ok(result.warnings.every((w) => w.dropped));
  assert.ok(result.canonicalQuery.includes('utm=keepme'));
  assert.ok(!result.canonicalQuery.includes('BAD'));
});

test('canonical URLs round-trip idempotently', () => {
  const first = migrateQuery('q=lamp&fq=brand:acme&rows=10');
  const second = migrateQuery(first.canonicalQuery);
  assert.equal(second.canonicalQuery, first.canonicalQuery);
  assert.equal(second.warnings.length, 0);
});

test('empty query yields clean defaults', () => {
  const result = migrateQuery('');
  assert.equal(result.state.size, DEFAULT_PAGE_SIZE);
  assert.equal(result.state.page, 1);
  assert.equal(result.state.keyword, '');
  assert.deepEqual(result.state.facets, []);
  assert.equal(result.warnings.length, 0);
});

test('canonicalQuery omits empty optional fields', () => {
  const query = canonicalQuery({
    keyword: '', facets: [], size: 20, page: 1, scroll: '',
  });
  assert.equal(query, 'v=2&size=20');
});
