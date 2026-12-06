(function () {
  'use strict';

  const detector = LeakDetector.createLeakDetector({ root: window });
  detector.install();

  const app = {
    eventBus: new EventTarget(),
    modalOpenCount: 0,
    healthy: null,
    shared: null,
  };
  window.__app = app;
  window.__detector = detector;

  const logEl = document.getElementById('log');
  function log(message) {
    const line = '[' + new Date().toLocaleTimeString() + '] ' + message + '\n';
    logEl.textContent = line + logEl.textContent;
  }

  /* ----------------------------------------------------------- leaky modal */

  function openLeakyModal() {
    app.modalOpenCount += 1;
    document.getElementById('modal-metrics').textContent =
      '弹层打开次数: ' + app.modalOpenCount;

    const lifecycle = detector.beginLifecycle(
      'leaky-modal-' + app.modalOpenCount,
      { name: 'LeakyModal#' + app.modalOpenCount, el: document.getElementById('modal-root') },
    );

    const backdrop = document.getElementById('modal-backdrop');
    const modal = document.getElementById('modal-root');
    const bigPayload = { rows: Array.from({ length: 2000 }, function (_, i) {
      return { id: i, text: 'row-' + i + '-'.repeat(40) };
    }) };
    lifecycle.bindRef('bigPayload', bigPayload);

    function onKeydown(event) {
      if (event.key === 'Escape') closeLeakyModal();
    }
    document.addEventListener('keydown', onKeydown);

    const intervalHandle = setInterval(function () {
      modal.dataset.heartbeat = String(Date.now());
    }, 1000);
    lifecycle.bindRef('intervalHandle', { handle: intervalHandle });

    const observer = new MutationObserver(function () {});
    observer.observe(modal, { attributes: true, childList: true, subtree: true });

    const worker = new Worker('/workers/ping.js');
    lifecycle.bindRef('worker', worker);

    const eventSource = new EventSource('/api/events');
    lifecycle.bindRef('eventSource', eventSource);

    detector.trackSubscription({
      emitter: app.eventBus,
      event: 'metrics:refresh',
      name: 'AppEventBus',
      on: function () {
        const handler = function () { bigPayload.rows.length; };
        app.eventBus.addEventListener('metrics:refresh', handler);
        return handler;
      },
      remove: function (token) {
        app.eventBus.removeEventListener('metrics:refresh', token);
      },
    });

    backdrop.classList.add('open');
    log('LeakyModal#' + app.modalOpenCount + ' 已打开并分配资源');
  }

  function closeLeakyModal() {
    const id = 'leaky-modal-' + app.modalOpenCount;
    document.getElementById('modal-backdrop').classList.remove('open');
    detector.endLifecycle(id);
    log(id + ' 已关闭，但资源未清理（等待诊断面板处理）');
  }

  /* --------------------------------------------------------- healthy panel */

  function mountHealthy() {
    const slot = document.getElementById('healthy-slot');
    const node = document.createElement('div');
    node.id = 'healthy-node';
    node.textContent = 'HealthyPanel 运行中';
    slot.appendChild(node);

    const lifecycle = detector.beginLifecycle('healthy-panel', {
      name: 'HealthyPanel',
      el: node,
    });
    function onClick() { node.dataset.clicked = '1'; }
    node.addEventListener('click', onClick);
    const interval = setInterval(function () {
      node.dataset.tick = String(Date.now());
    }, 1500);
    const observer = new ResizeObserver(function () {});
    observer.observe(node);

    app.healthy = {
      end: function () {
        node.removeEventListener('click', onClick);
        clearInterval(interval);
        observer.disconnect();
        lifecycle.end();
        node.remove();
      },
    };
    log('HealthyPanel 已挂载');
  }

  function unmountHealthy() {
    if (!app.healthy) return;
    app.healthy.end();
    app.healthy = null;
    log('HealthyPanel 已卸载并完整清理');
  }

  /* -------------------------------------------------------- shared resource */

  function startShared() {
    const lifecycle = detector.beginLifecycle('shared-resource', {
      name: 'SharedResource',
      el: document.getElementById('shared-slot'),
    });
    function onMetrics() {
      document.getElementById('shared-slot').dataset.metrics = String(Date.now());
    }
    const id = detector.trackSubscription({
      emitter: app.eventBus,
      event: 'metrics:refresh',
      name: 'AppEventBus',
      on: function () {
        const handler = onMetrics;
        app.eventBus.addEventListener('metrics:refresh', handler);
        return handler;
      },
      remove: function (token) {
        app.eventBus.removeEventListener('metrics:refresh', token);
      },
    });
    app.shared = { id: id, stop: function () { lifecycle.end(); } };
    log('SharedResource 已启动并订阅事件总线');
  }

  function stopShared() {
    if (!app.shared) return;
    app.shared.stop();
    app.shared = null;
    log('SharedResource 已停止');
  }

  /* ------------------------------------------------------------ selection */

  const select = document.getElementById('page-select');
  const watch = document.getElementById('selection-watch');
  const initialSelection = select.value;
  select.addEventListener('change', function () {
    watch.textContent = '当前: ' + select.value;
  });

  /* ------------------------------------------------------------- wiring */

  document.getElementById('open-modal').addEventListener('click', openLeakyModal);
  document.getElementById('close-modal').addEventListener('click', closeLeakyModal);
  document.getElementById('cycle-modal').addEventListener('click', function () {
    let remaining = 3;
    function step() {
      if (!remaining) return;
      openLeakyModal();
      setTimeout(function () {
        closeLeakyModal();
        remaining -= 1;
        setTimeout(step, 60);
      }, 60);
    }
    step();
  });
  document.getElementById('toggle-healthy').addEventListener('click', function () {
    if (app.healthy) unmountHealthy();
    else mountHealthy();
  });
  document.getElementById('toggle-shared').addEventListener('click', function () {
    if (app.shared) stopShared();
    else startShared();
  });
  document.getElementById('verify-selection').addEventListener('click', function () {
    const unchanged = select.value === initialSelection;
    log(unchanged
      ? '页面选择保持为 ' + select.value
      : '警告：页面选择被改变为 ' + select.value);
  });

  window.addEventListener('leak-detector:locate', function (event) {
    log('定位到组件: ' + event.detail.ownerId);
  });

  LeakDetectorPanel.createPanel(detector, {
    resolveElement: function (ownerId) {
      if (ownerId.indexOf('leaky-modal') === 0) {
        return document.getElementById('modal-root');
      }
      if (ownerId === 'healthy-panel') return document.getElementById('healthy-node');
      if (ownerId === 'shared-resource') return document.getElementById('shared-slot');
      return null;
    },
  }).mount();

  log('检测器已安装，自检结果: ' + JSON.stringify(detector.selfAudit()));
})();
