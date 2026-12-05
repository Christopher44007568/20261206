// Tracker records the observable history of route-level search state:
//
//  - every transition between object (keyword) and facet selections,
//  - why an in-flight request was canceled or skipped,
//  - the dependency boundary when a late result or a background state change
//    arrives for a route state that is no longer current.

let seq = 0;

export class Tracker {
  constructor() {
    this.events = [];
  }

  record(type, detail) {
    const event = {
      seq: ++seq,
      at: new Date().toISOString(),
      type,
      ...detail,
    };
    this.events.push(event);
    return event;
  }

  transition(prev, next, reason) {
    return this.record('transition', {
      reason,
      prevSignature: signatureOf(prev),
      nextSignature: signatureOf(next),
    });
  }

  requestStarted(requestId, state) {
    return this.record('request_started', { requestId, signature: signatureOf(state) });
  }

  requestCanceled(requestId, reason, state) {
    return this.record('request_canceled', { requestId, reason, signature: signatureOf(state) });
  }

  requestSkipped(reason, state) {
    return this.record('request_skipped', { reason, signature: signatureOf(state) });
  }

  requestSucceeded(requestId, state) {
    return this.record('request_succeeded', { requestId, signature: signatureOf(state) });
  }

  // lateResult is called when a response arrives after its request has been
  // superseded. boundary lists the state fields the stale payload depended on.
  lateResult(requestId, staleState, currentState, boundary) {
    return this.record('late_result', {
      requestId,
      action: 'discarded',
      boundary,
      staleSignature: signatureOf(staleState),
      currentSignature: signatureOf(currentState),
    });
  }

  // backgroundChange records an out-of-band mutation while a request is in
  // flight. The change is deferred until the dependency boundary clears.
  backgroundChange(change, currentState, boundary) {
    return this.record('background_change', {
      action: 'deferred',
      change,
      boundary,
      currentSignature: signatureOf(currentState),
    });
  }

  canceledTraces() {
    return this.events.filter((e) => e.type === 'request_canceled');
  }

  skipReasons() {
    return this.events.filter((e) => e.type === 'request_skipped').map((e) => e.reason);
  }

  boundaries() {
    return this.events.filter((e) => e.type === 'late_result' || e.type === 'background_change');
  }
}

export function signatureOf(state) {
  if (!state) return '';
  const facets = (state.facets || []).map((f) => `${f.field}:${f.value}`).join(',');
  return [
    `q=${state.keyword || ''}`,
    `f=${facets}`,
    `size=${state.size}`,
    `page=${state.page}`,
    `scroll=${state.scroll || ''}`,
  ].join('&');
}

// dependencyBoundary compares two states and returns the fields that differ.
// Those fields are the boundary: stale payloads touching them cannot be
// applied to the current route state.
export function dependencyBoundary(prev, next) {
  const fields = [];
  if (!prev || !next) return ['whole-state'];
  if ((prev.keyword || '') !== (next.keyword || '')) fields.push('keyword');
  if (signatureOf({ ...prev, scroll: '', page: 1 }) !== signatureOf({ ...next, scroll: '', page: 1 })) {
    if (JSON.stringify(prev.facets || []) !== JSON.stringify(next.facets || [])) fields.push('facets');
    if (prev.size !== next.size) fields.push('size');
  }
  if (prev.page !== next.page) fields.push('page');
  if ((prev.scroll || '') !== (next.scroll || '')) fields.push('scroll');
  return fields.length ? fields : ['none'];
}
