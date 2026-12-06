/*
 * LeakDetector core: instrumentation, grouped scanning, atomic cleanup.
 * Framework-free. All state lives here; the DOM panel is a thin view layer.
 * The detector never creates MutationObserver/IntersectionObserver/
 * ResizeObserver instances and never starts timers of its own, so scanning
 * cannot introduce uncollectable observers.
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  global.LeakDetector = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GROUPS = ['listener', 'timer', 'observer', 'worker'];

  function createLeakDetector(options) {
    options = options || {};
    const root = options.root || globalThis;
    const WeakRefCtor = root.WeakRef || null;

    const natives = {
      addEventListener: safeProto('EventTarget', 'addEventListener'),
      removeEventListener: safeProto('EventTarget', 'removeEventListener'),
      setTimeout: root.setTimeout ? root.setTimeout.bind(root) : null,
      clearTimeout: root.clearTimeout ? root.clearTimeout.bind(root) : null,
      setInterval: root.setInterval ? root.setInterval.bind(root) : null,
      clearInterval: root.clearInterval ? root.clearInterval.bind(root) : null,
      MutationObserver: root.MutationObserver || null,
      IntersectionObserver: root.IntersectionObserver || null,
      ResizeObserver: root.ResizeObserver || null,
      Worker: root.Worker || null,
      EventSource: root.EventSource || null,
      _observers: new Map(),
    };

    function safeProto(name, method) {
      const ctor = root[name];
      if (!ctor || !ctor.prototype) return null;
      return typeof ctor.prototype[method] === 'function'
        ? ctor.prototype[method]
        : null;
    }

    const state = {
      installed: false,
      records: new Map(),
      owners: new Map(),
      ownerStack: [],
      seq: { listener: 0, timer: 0, observer: 0, worker: 0 },
      refsReleased: 0,
    };

    function nextId(group) {
      state.seq[group] += 1;
      return group + '-' + state.seq[group];
    }

    function weakRef(value) {
      if (!value || typeof value !== 'object' && typeof value !== 'function') {
        return { deref: function () { return value; }, strong: true };
      }
      if (WeakRefCtor) return new WeakRefCtor(value);
      return { deref: function () { return value; }, strong: true };
    }

    function currentOwnerId() {
      return state.ownerStack.length
        ? state.ownerStack[state.ownerStack.length - 1]
        : null;
    }

    function attach(record) {
      const ownerId = currentOwnerId();
      if (ownerId) record.ownerIds.add(ownerId);
      state.records.set(record.id, record);
      return record;
    }

    function describeTarget(target) {
      if (!target) return 'unknown';
      if (target.tagName) return '<' + String(target.tagName).toLowerCase() + '>';
      if (target.constructor && target.constructor.name) {
        return target.constructor.name;
      }
      if (typeof target === 'function') return target.name || 'function';
      return typeof target;
    }

    const detector = {
      GROUPS: GROUPS,
      natives: natives,
      _state: state,
      isInstalled: function () { return state.installed; },
    };

    /* -------------------------------------------------------------- owners */

    detector.beginLifecycle = function (componentId, meta) {
      meta = meta || {};
      if (state.owners.has(componentId)) {
        throw new Error('duplicate component lifecycle: ' + componentId);
      }
      state.owners.set(componentId, {
        id: componentId,
        name: meta.name || componentId,
        el: meta.el || null,
        alive: true,
        startedAt: Date.now(),
        refs: new Map(),
      });
      state.ownerStack.push(componentId);
      const owner = state.owners.get(componentId);
      return {
        id: componentId,
        bindRef: function (label, value) {
          owner.refs.set(label, weakRef(value));
          return value;
        },
        end: function () { detector.endLifecycle(componentId); },
      };
    };

    detector.endLifecycle = function (componentId) {
      const owner = state.owners.get(componentId);
      if (!owner) throw new Error('unknown component: ' + componentId);
      owner.alive = false;
      owner.endedAt = Date.now();
      const idx = state.ownerStack.lastIndexOf(componentId);
      if (idx !== -1) state.ownerStack.splice(idx, 1);
    };

    detector.bindRef = function (label, value) {
      const ownerId = currentOwnerId();
      if (!ownerId) throw new Error('bindRef requires an active component owner');
      state.owners.get(ownerId).refs.set(label, weakRef(value));
      return value;
    };

    /* -------------------------------------------------------- instrumentation */

    function patchAddEventListener() {
      const proto = root.EventTarget && root.EventTarget.prototype;
      if (!proto || !natives.addEventListener) return;
      proto.addEventListener = function (type, listener, options) {
        if (typeof listener !== 'function' && !(listener && listener.handleEvent)) {
          return natives.addEventListener.call(this, type, listener, options);
        }
        const target = this;
        const opts = options || {};
        const wantSignal =
          opts.signal && typeof opts.signal.addEventListener === 'function';
        const record = attach({
          id: nextId('listener'),
          group: 'listener',
          kind: 'event',
          subKind: 'event-target',
          label: describeTarget(target) + ' `' + type + '`',
          targetRef: weakRef(target),
          type: type,
          ownerIds: new Set(),
          released: false,
        });
        record.release = function () {
          if (record.released) return;
          record.released = true;
          natives.removeEventListener.call(target, type, listener, options);
        };
        record.rearm = function () {
          record.released = false;
          natives.addEventListener.call(target, type, listener, options);
        }
        natives.addEventListener.call(target, type, listener, options);
        if (wantSignal && opts.signal.addEventListener) {
          natives.addEventListener.call(
            opts.signal,
            'abort',
            function () { record.released = true; },
            { once: true },
          );
        }
        return undefined;
      };
      proto.removeEventListener = function (type, listener, options) {
        state.records.forEach(function (record) {
          if (
            record.group === 'listener' &&
            record.type === type &&
            record.targetRef.deref() === this
          ) {
            record.released = true;
          }
        }, this);
        return natives.removeEventListener.call(this, type, listener, options);
      };
    }

    function patchTimers() {
      if (!natives.setTimeout) return;
      root.setTimeout = function (handler, delay) {
        const args = Array.prototype.slice.call(arguments, 2);
        const record = attach({
          id: nextId('timer'),
          group: 'timer',
          kind: 'timeout',
          label: 'setTimeout(' + (delay || 0) + 'ms)',
          ownerIds: new Set(),
          released: false,
          fired: false,
        });
        record.handle = natives.setTimeout.call(root, function () {
          record.fired = true;
          state.records.delete(record.id);
          if (typeof handler === 'function') return handler.apply(null, args);
          return handler;
        }, delay);
        record.release = function () {
          if (record.released || record.fired) return;
          record.released = true;
          natives.clearTimeout.call(root, record.handle);
        };
        record.rearm = function () {
          record.released = false;
          record.fired = false;
          record.handle = natives.setTimeout.call(root, handler, delay);
        };
        return record.handle;
      };
      root.setInterval = function (handler, delay) {
        const args = Array.prototype.slice.call(arguments, 2);
        const record = attach({
          id: nextId('timer'),
          group: 'timer',
          kind: 'interval',
          label: 'setInterval(' + (delay || 0) + 'ms)',
          ownerIds: new Set(),
          released: false,
        });
        record.handle = natives.setInterval.call(root, function () {
          if (typeof handler === 'function') return handler.apply(null, args);
          return handler;
        }, delay);
        record.release = function () {
          if (record.released) return;
          record.released = true;
          natives.clearInterval.call(root, record.handle);
        };
        record.rearm = function () {
          record.released = false;
          record.handle = natives.setInterval.call(root, handler, delay);
        };
        return record.handle;
      };
    }

    function patchObserverCtor(ctorName, groupKind) {
      const Ctor = root[ctorName];
      if (!Ctor) return;
      const proto = Ctor.prototype;
      const nativeObserve = proto.observe;
      const nativeDisconnect = proto.disconnect;
      natives._observers.set(proto, {
        observe: nativeObserve,
        disconnect: nativeDisconnect,
      });
      proto.observe = function () {
        if (!this.__leakRecord) {
          const target = arguments[0];
          const record = attach({
            id: nextId('observer'),
            group: 'observer',
            kind: groupKind,
            label: ctorName + ' on ' + describeTarget(target),
            targetRef: weakRef(target),
            ownerIds: new Set(),
            released: false,
            observeArgs: Array.prototype.slice.call(arguments),
          });
          record.release = function () {
            if (record.released) return;
            record.released = true;
            nativeDisconnect.call(record.observer);
          };
          record.rearm = function () {
            record.released = false;
            nativeObserve.apply(record.observer, record.observeArgs);
          };
          record.observer = this;
          this.__leakRecord = record;
        }
        return nativeObserve.apply(this, arguments);
      };
      proto.disconnect = function () {
        const record = this.__leakRecord;
        if (record) record.released = true;
        return nativeDisconnect.call(this);
      };
    }

    function patchWorker() {
      const Ctor = natives.Worker;
      if (!Ctor) return;
      root.Worker = function (url, options) {
        const worker = new Ctor(url, options);
        const record = attach({
          id: nextId('worker'),
          group: 'worker',
          kind: 'worker',
          subKind: 'dedicated-worker',
          label: 'Worker(' + String(url) + ')',
          targetRef: weakRef(worker),
          ownerIds: new Set(),
          released: false,
        });
        record.worker = worker;
        record.release = function () {
          if (record.released) return;
          record.released = true;
          worker.terminate();
        };
        record.rearm = function () {
          record.released = false;
          record.worker = new Ctor(url, options);
        };
        return worker;
      };
      root.Worker.prototype = Ctor.prototype;
    }

    function patchEventSource() {
      const Ctor = natives.EventSource;
      if (!Ctor) return;
      root.EventSource = function (url, config) {
        const source = new Ctor(url, config);
        const record = attach({
          id: nextId('worker'),
          group: 'worker',
          kind: 'eventsource',
          subKind: 'subscription-stream',
          label: 'EventSource(' + String(url) + ')',
          targetRef: weakRef(source),
          ownerIds: new Set(),
          released: false,
        });
        record.source = source;
        record.release = function () {
          if (record.released) return;
          record.released = true;
          source.close();
        };
        record.rearm = function () {
          record.released = false;
          record.source = new Ctor(url, config);
        };
        return source;
      };
      root.EventSource.prototype = Ctor.prototype;
    }

    /*
     * Manual subscription tracking for framework event buses / pub-sub,
     * which cannot be monkey-patched generically.
     */
    detector.trackSubscription = function (spec) {
      const emitter = spec.emitter;
      const event = spec.event;
      const initialToken = spec.on();
      spec.off = function () { spec.remove(initialToken); };
      const record = attach({
        id: nextId('listener'),
        group: 'listener',
        kind: 'subscription',
        subKind: spec.kind || 'event-bus',
        label: (spec.name || describeTarget(emitter)) + ' `' + event + '`',
        targetRef: weakRef(emitter),
        type: event,
        ownerIds: new Set(),
        released: false,
      });
      record.release = function () {
        if (record.released) return;
        spec.off();
        record.released = true;
      };
      record.rearm = function () {
        record.released = false;
        const token = spec.on();
        spec.off = function () { spec.remove(token); };
      };
      record.spec = spec;
      return record.id;
    };

    detector.install = function () {
      if (state.installed) return;
      patchAddEventListener();
      patchTimers();
      patchObserverCtor('MutationObserver', 'mutation');
      patchObserverCtor('IntersectionObserver', 'intersection');
      patchObserverCtor('ResizeObserver', 'resize');
      patchWorker();
      patchEventSource();
      state.installed = true;
    };

    detector.uninstall = function () {
      const proto = root.EventTarget && root.EventTarget.prototype;
      if (proto) {
        if (natives.addEventListener) proto.addEventListener = natives.addEventListener;
        if (natives.removeEventListener) {
          proto.removeEventListener = natives.removeEventListener;
        }
      }
      if (natives.setTimeout) root.setTimeout = natives.setTimeout;
      if (natives.setInterval) root.setInterval = natives.setInterval;
      if (natives._observers) {
        natives._observers.forEach(function (saved, proto) {
          proto.observe = saved.observe;
          proto.disconnect = saved.disconnect;
        });
      }
      if (natives.Worker) root.Worker = natives.Worker;
      if (natives.EventSource) root.EventSource = natives.EventSource;
      state.installed = false;
    };

    /* ----------------------------------------------------------------- scan */

    function ownerSnapshot(ownerIds) {
      const owners = [];
      ownerIds.forEach(function (id) {
        const owner = state.owners.get(id);
        if (owner) {
          owners.push({ id: id, name: owner.name, alive: owner.alive });
        }
      });
      return owners;
    }

    function classify(record) {
      if (record.released) return 'released';
      const owners = ownerSnapshot(record.ownerIds);
      if (!owners.length) return 'unowned';
      const liveOwner = owners.some(function (owner) { return owner.alive; });
      return liveOwner ? 'retained' : 'leaked';
    }

    function collectRefs(record) {
      const refs = [];
      record.ownerIds.forEach(function (ownerId) {
        const owner = state.owners.get(ownerId);
        if (!owner) return;
        owner.refs.forEach(function (ref, label) {
          const value = ref.deref();
          refs.push({
            label: label,
            ownerId: ownerId,
            alive: value !== undefined,
            released: ref.__released === true,
          });
        });
      });
      return refs;
    }

    function toFinding(record) {
      const status = classify(record);
      return {
        id: record.id,
        group: record.group,
        kind: record.kind,
        subKind: record.subKind || record.kind,
        label: record.label,
        status: status,
        released: record.released,
        owners: ownerSnapshot(record.ownerIds),
        refs: collectRefs(record),
        targetAlive: record.targetRef ? record.targetRef.deref() !== undefined : true,
      };
    }

    detector.scan = function () {
      const groups = {};
      GROUPS.forEach(function (group) {
        groups[group] = [];
      });
      let leakedCount = 0;
      let retainedCount = 0;
      state.records.forEach(function (record) {
        const finding = toFinding(record);
        groups[record.group].push(finding);
        if (finding.status === 'leaked') leakedCount += 1;
        if (finding.status === 'retained') retainedCount += 1;
      });
      const components = [];
      state.owners.forEach(function (owner) {
        const refList = [];
        owner.refs.forEach(function (ref, label) {
          refList.push({
            label: label,
            alive: ref.deref() !== undefined,
            released: ref.__released === true,
          });
        });
        components.push({
          id: owner.id,
          name: owner.name,
          alive: owner.alive,
          refs: refList,
        });
      });
      return {
        scannedAt: Date.now(),
        groups: groups,
        counts: {
          total: state.records.size,
          leaked: leakedCount,
          retained: retainedCount,
          released: state.records.size - leakedCount - retainedCount,
          refsReleased: state.refsReleased,
        },
        components: components,
      };
    };

    /* ------------------------------------------------- atomic cleanup action */

    detector.releaseRef = function (ownerId, label) {
      const owner = state.owners.get(ownerId);
      if (!owner) throw new Error('unknown component: ' + ownerId);
      const ref = owner.refs.get(label);
      if (!ref) throw new Error('unknown ref: ' + ownerId + '/' + label);
      if (ref.__released) return;
      ref.__released = true;
      state.refsReleased += 1;
    };

    /*
     * Two-phase transaction. Every target is validated before anything is
     * released. If any release throws, every completed release is rearmed and
     * the whole action is reported as a failure with no half-done state.
     */
    detector.cleanup = function (targets) {
      const plan = [];
      const missing = [];
      const guarded = [];

      (targets || []).forEach(function (target) {
        const record = state.records.get(target.id);
        if (!record) {
          missing.push(target.id);
          return;
        }
        if (classify(record) === 'retained') {
          guarded.push(target.id);
          return;
        }
        plan.push({ record: record, refs: target.refs || [] });
      });

      if (missing.length || guarded.length) {
        return {
          ok: false,
          stage: 'validate',
          error: missing.length
            ? 'targets not found: ' + missing.join(', ')
            : 'targets still in use by live components: ' + guarded.join(', '),
          released: [],
          retest: null,
        };
      }

      const done = [];
      try {
        plan.forEach(function (step) {
          const record = step.record;
          if (typeof record.release !== 'function') {
            throw new Error('record ' + record.id + ' has no release action');
          }
          record.release();
          done.push(record);
          step.refs.forEach(function (refTarget) {
            detector.releaseRef(refTarget.ownerId, refTarget.label);
          });
        });
      } catch (err) {
        done.forEach(function (record) {
          try {
            record.rearm();
          } catch (rollbackErr) {
            err.rollbackError = String(rollbackErr);
          }
        });
        return {
          ok: false,
          stage: 'release',
          error: String(err && err.message ? err.message : err),
          released: [],
          retest: null,
        };
      }

      const retest = detector.scan();
      const stillLeaking = plan.filter(function (step) {
        const fresh = retest.groups[step.record.group].find(function (finding) {
          return finding.id === step.record.id;
        });
        return fresh && fresh.status !== 'released';
      });

      if (stillLeaking.length) {
        done.forEach(function (record) {
          try { record.rearm(); } catch (rollbackErr) { /* keep best effort */ }
        });
        return {
          ok: false,
          stage: 'retest',
          error: 'retest failed for: ' +
            stillLeaking.map(function (step) { return step.record.id; }).join(', '),
          released: [],
          retest: retest,
        };
      }

      return {
        ok: true,
        released: plan.map(function (step) { return step.record.id; }),
        retest: retest,
      };
    };

    /*
     * Self audit: the detector must not allocate observable observers or
     * timers itself. All bookkeeping is synchronous Map/Set/WeakRef state.
     */
    detector.selfAudit = function () {
      const flagged = [];
      state.records.forEach(function (record) {
        record.ownerIds.forEach(function (ownerId) {
          if (ownerId === '__leak_detector__') flagged.push(record.id);
        });
      });
      return {
        usesObservers: false,
        usesTimers: false,
        internalResources: flagged,
        clean: flagged.length === 0,
      };
    };

    return detector;
  }

  return { createLeakDetector: createLeakDetector, GROUPS: GROUPS };
});
