// Browser-side counterpart of internal/migrate (Go). The rules must stay in
// sync: valid keyword/facets/page size/page/scroll anchor survive, and only
// the individual corrupt parameter is dropped with a warning.

export const V1 = 1;
export const V2 = 2;

export const ALLOWED_PAGE_SIZES = [10, 20, 50];
export const DEFAULT_PAGE_SIZE = 20;

const FIELD_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const VALUE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function firstValue(params, keys) {
  for (const key of keys) {
    if (params.has(key)) return { key, value: params.get(key) };
  }
  return { key: '', value: '' };
}

function parseFacets(raw, param, warnings) {
  const facets = [];
  for (const token of raw.split(',')) {
    const pair = token.trim();
    if (!pair) continue;
    const idx = pair.indexOf(':');
    const field = idx === -1 ? '' : pair.slice(0, idx);
    const value = idx === -1 ? '' : pair.slice(idx + 1);
    if (!FIELD_RE.test(field) || !VALUE_RE.test(value)) {
      warnings.push({
        param, value: pair, dropped: true,
        reason: 'malformed facet, expected field:value',
      });
      continue;
    }
    facets.push({ field, value });
  }
  return facets;
}

function parseSize(raw, param, warnings) {
  const n = Number(raw);
  if (!Number.isInteger(n) || !ALLOWED_PAGE_SIZES.includes(n)) {
    warnings.push({
      param, value: raw, dropped: true,
      reason: 'page size must be one of 10/20/50; using default',
    });
    return DEFAULT_PAGE_SIZE;
  }
  return n;
}

function parsePage(raw, param, warnings) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    warnings.push({
      param, value: raw, dropped: true,
      reason: 'page must be a positive integer; reset to 1',
    });
    return 1;
  }
  return n;
}

function knownParams(fromVersion) {
  const known = new Set(['v', 'q', 'page', 'p', 'scroll', 'anchor']);
  if (fromVersion === V1) {
    known.add('fq');
    known.add('rows');
  } else {
    known.add('f');
    known.add('size');
  }
  return known;
}

// migrateQuery accepts a URLSearchParams (or raw query string) and returns the
// normalized v2 state plus per-parameter warnings.
export function migrateQuery(input) {
  const params = input instanceof URLSearchParams ? input : new URLSearchParams(input);
  const warnings = [];

  let fromVersion = V2;
  if (params.has('v')) {
    const raw = params.get('v');
    const n = Number(raw);
    if (n === V1 || n === V2) fromVersion = n;
    else warnings.push({ param: 'v', value: raw, dropped: false, reason: 'unknown schema version, parsing as v2' });
  } else if (params.has('fq') || params.has('rows')) {
    fromVersion = V1;
  }

  const state = { version: V2, keyword: '', facets: [], size: DEFAULT_PAGE_SIZE, page: 1, scroll: '' };
  state.keyword = (firstValue(params, ['q']).value || '').trim();

  if (fromVersion === V1) {
    const fq = firstValue(params, ['fq']).value;
    if (fq) state.facets = parseFacets(fq, 'fq', warnings);
    const rows = firstValue(params, ['rows']).value;
    if (rows) state.size = parseSize(rows, 'rows', warnings);
  } else {
    const f = firstValue(params, ['f']).value;
    if (f) state.facets = parseFacets(f, 'f', warnings);
    const size = firstValue(params, ['size']).value;
    if (size) state.size = parseSize(size, 'size', warnings);
  }

  const pagePick = firstValue(params, ['page', 'p']);
  if (pagePick.value) state.page = parsePage(pagePick.value, fromVersion === V1 ? 'p' : 'page', warnings);

  const scrollPick = firstValue(params, ['scroll', 'anchor']);
  if (scrollPick.value) {
    const id = scrollPick.value.trim();
    if (VALUE_RE.test(id)) state.scroll = id;
    else warnings.push({
      param: fromVersion === V1 ? 'anchor' : 'scroll', value: scrollPick.value, dropped: true,
      reason: 'scroll anchor must match [a-z0-9][a-z0-9_-]{0,31}',
    });
  }

  const extra = new URLSearchParams();
  const known = knownParams(fromVersion);
  for (const [key, value] of params) {
    if (!known.has(key)) extra.append(key, value);
  }

  return {
    fromVersion,
    toVersion: V2,
    state,
    warnings,
    canonicalQuery: canonicalQuery(state, extra),
  };
}

// canonicalQuery builds a deterministic v2 query string so copied links always
// reproduce the same state.
export function canonicalQuery(state, extra = new URLSearchParams()) {
  const parts = [`v=${V2}`];
  if (state.keyword) parts.push(`q=${encodeURIComponent(state.keyword)}`);
  for (const facet of state.facets) parts.push(`f=${encodeURIComponent(`${facet.field}:${facet.value}`)}`);
  parts.push(`size=${state.size}`);
  if (state.page > 1) parts.push(`page=${state.page}`);
  if (state.scroll) parts.push(`scroll=${encodeURIComponent(state.scroll)}`);
  const keys = [...new Set(extra.keys())].sort();
  for (const key of keys) {
    for (const value of extra.getAll(key).sort()) parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.join('&');
}
