// SearchRouter owns the route <-> state lifecycle:
//
//  - migrates the initial URL once with replaceState (no duplicate history),
//  - pushes one history entry per user-driven state change,
//  - replaces instead of pushing when the canonical URL is unchanged,
//  - keeps the entered query when a search request fails,
//  - tags requests so late results are discarded at the dependency boundary,
//  - defers background changes that touch the in-flight boundary.

import { migrateQuery, canonicalQuery } from './migrate.js';
import { Tracker, signatureOf, dependencyBoundary } from './tracker.js';

export class SearchRouter {
  constructor({ client, historyRef = window.history, locationRef = window.location, tracker = new Tracker() }) {
    this.client = client;
    this.history = historyRef;
    this.location = locationRef;
    this.tracker = tracker;
    this.state = null;
    this.activeRequest = null;
    this.pendingBackground = [];
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(snapshot) {
    for (const fn of this.listeners) fn(snapshot);
  }

  // init migrates the opening URL. A legacy/corrupt URL is normalized through
  // replaceState so Back never re-enters the corrupt URL and no extra entry is
  // appended.
  init() {
    const result = migrateQuery(this.location.search);
    this.state = result.state;
    if (this.location.search.replace(/^\?/, '') !== result.canonicalQuery) {
      this.history.replaceState({ route: result.canonicalQuery }, '', `?${result.canonicalQuery}`);
    }
    this.tracker.record('init', {
      fromVersion: result.fromVersion,
      warnings: result.warnings,
      signature: signatureOf(this.state),
    });
    return this.runSearch({ reason: 'init', warnings: result.warnings });
  }

  // update applies a user-driven partial change. Identical canonical URLs skip
  // the network and skip a new history entry entirely.
  update(patch, reason) {
    const prev = this.state;
    const next = { ...prev, ...patch };
    const query = canonicalQuery(next);
    if (query === canonicalQuery(prev)) {
      this.tracker.requestSkipped('identical-canonical-url', next);
      this.emit(this.snapshot({ skipped: 'identical-canonical-url' }));
      return Promise.resolve();
    }
    this.tracker.transition(prev, next, reason);
    this.state = next;
    this.history.pushState({ route: query }, '', `?${query}`);
    return this.runSearch({ reason });
  }

  // onPopState handles Back/Forward: no push/replace, just re-query the state
 // the browser already landed on.
  onPopState() {
    const result = migrateQuery(this.location.search);
    const prev = this.state;
    this.tracker.transition(prev, result.state, 'popstate');
    this.state = result.state;
    return this.runSearch({ reason: 'popstate', warnings: result.warnings });
  }

  // noteBackgroundChange queues an out-of-band change. While a request is in
  // flight it stays deferred and its dependency boundary is recorded, so it
  // cannot silently overwrite route state mid-request.
  noteBackgroundChange(change) {
    const boundary = dependencyBoundary(this.activeRequest ? this.activeRequest.state : this.state, this.state);
    if (this.activeRequest) {
      this.pendingBackground.push(change);
      this.tracker.backgroundChange(change, this.state, boundary);
      this.emit(this.snapshot({ backgroundDeferred: true }));
      return;
    }
    this.applyBackgroundChange(change, boundary);
  }

  applyBackgroundChange(change, boundary) {
    this.tracker.record('background_applied', { change, boundary });
    this.emit(this.snapshot({ backgroundApplied: change }));
  }

  async runSearch({ reason = 'search', warnings = [] } = {}) {
    const request = {
      id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      state: { ...this.state },
      reason,
    };
    if (this.activeRequest) {
      const boundary = dependencyBoundary(this.activeRequest.state, request.state);
      this.tracker.requestCanceled(this.activeRequest.id, `superseded:${reason}`, this.activeRequest.state);
      this.activeRequest.canceled = true;
      request.boundary = boundary;
    }
    this.activeRequest = request;
    this.tracker.requestStarted(request.id, request.state);
    this.emit(this.snapshot({ loading: true, warnings }));

    try {
      const payload = await this.client.search(request.state, request.id);
      if (request.canceled || this.activeRequest?.id !== request.id) {
        const boundary = dependencyBoundary(request.state, this.state);
        this.tracker.lateResult(request.id, request.state, this.state, boundary);
        this.flushBackground();
        this.emit(this.snapshot({ lateDiscarded: request.id }));
        return;
      }
      this.tracker.requestSucceeded(request.id, request.state);
      this.activeRequest = null;
      this._lastResults = payload.results || [];
      this.emit(this.snapshot({
        loading: false, results: this._lastResults, warnings, response: payload,
        scrollTo: request.state.scroll,
      }));
      this.flushBackground();
    } catch (error) {
      if (request.canceled || this.activeRequest?.id !== request.id) {
        this.tracker.record('request_rejected_after_cancel', {
          requestId: request.id, reason: error.code || 'error',
        });
        return;
      }
      this.activeRequest = null;
      // Failure never clears the entered query: state and URL stay untouched.
      this.tracker.record('request_failed', {
        requestId: request.id, reason: error.code || 'error', keepsInput: true,
        candidates: error.candidates || [],
      });
      this.emit(this.snapshot({
        loading: false, error, warnings,
        results: this.lastResults || [],
        keepsInput: true,
      }));
    }
  }

  flushBackground() {
    while (this.pendingBackground.length) {
      const change = this.pendingBackground.shift();
      this.applyBackgroundChange(change, dependencyBoundary(this.state, this.state));
    }
  }

  snapshot(extra = {}) {
    return {
      state: this.state ? { ...this.state } : null,
      canonicalQuery: this.state ? canonicalQuery(this.state) : '',
      signature: signatureOf(this.state),
      events: this.tracker.events.slice(-30),
      ...extra,
    };
  }

  get lastResults() {
    return this._lastResults || [];
  }
}
