export const ROUTES = new Set(['list', 'detail', 'batch', 'compare', 'invalid']);

export function normalizeHash(hash) {
  let raw = String(hash ?? '').replace(/^#/, '');
  if (!raw) raw = '/list';
  if (!raw.startsWith('/')) raw = `/${raw}`;
  return raw;
}

export function parseHash(hash = typeof window === 'undefined' ? '' : window.location.hash) {
  const raw = normalizeHash(hash);
  const questionIndex = raw.indexOf('?');
  const pathPart = questionIndex >= 0 ? raw.slice(0, questionIndex) : raw;
  const queryPart = questionIndex >= 0 ? raw.slice(questionIndex + 1) : '';
  const segments = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart);
  let route = 'list';
  let recordId = null;

  if (segments[0] === 'records' && segments[1]) {
    route = 'detail';
    recordId = decodeURIComponent(segments[1]);
  } else if (ROUTES.has(segments[0])) {
    route = segments[0];
  }

  return { route, recordId, params, query: queryPart, raw };
}

export function routeHref(route, id = null, query = null) {
  if (route === 'detail' && id) {
    return `#/records/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
  }
  return `#/${route}${query ? `?${query}` : ''}`;
}

export function navigate(hash, options = {}) {
  const target = hash.startsWith('#') ? hash : `#${hash.startsWith('/') ? hash : `/${hash}`}`;
  if (options.replace && typeof window !== 'undefined') {
    window.history.replaceState(null, '', target);
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    return;
  }
  if (typeof window !== 'undefined') window.location.hash = target;
}

export function backOr(fallback) {
  if (typeof window === 'undefined') return;
  if (window.history.length > 1) {
    window.history.back();
  } else {
    navigate(fallback);
  }
}

export function subscribeRoute(handler) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}
