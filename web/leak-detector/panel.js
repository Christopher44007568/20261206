/*
 * Thin DOM view over LeakDetector core. It holds no resource of its own
 * beyond detached DOM nodes removed with the drawer, and never instantiates
 * observers or timers.
 */
(function (global) {
  'use strict';

  const GROUP_TITLES = {
    listener: '监听器 / 订阅',
    timer: '定时器',
    observer: '观察器',
    worker: 'Worker / 长连接',
  };

  function createPanel(detector, options) {
    options = options || {};
    const host = options.host || global;
    const documentRef = options.document || global.document;
    const nativeAddEventListener =
      (detector.natives && detector.natives.addEventListener) || null;

    function on(target, type, handler, opts) {
      if (nativeAddEventListener) {
        nativeAddEventListener.call(target, type, handler, opts);
      } else {
        target.addEventListener(type, handler, opts);
      }
    }
    const root = documentRef.createElement('div');
    root.className = 'ld-root';
    function make(tag, className, text) {
      const node = documentRef.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    const launcher = make('button', 'ld-launcher', '内存诊断');
    launcher.type = 'button';
    const badge = make('span', 'ld-badge', '0');
    launcher.appendChild(badge);

    const drawer = make('div', 'ld-drawer');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', '前端内存泄漏检测器');
    const header = make('div', 'ld-header');
    header.appendChild(make('h2', null, '内存泄漏诊断'));
    const headerActions = make('div', 'ld-actions');
    const scanBtn = make('button', 'ld-btn ld-btn-primary', '重新测试');
    scanBtn.type = 'button';
    scanBtn.setAttribute('data-action', 'scan');
    const closeBtn = make('button', 'ld-btn', '关闭');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-action', 'close');
    headerActions.appendChild(scanBtn);
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);
    const summary = make('div', 'ld-summary');
    const toast = make('div', 'ld-toast');
    toast.setAttribute('role', 'status');
    const groups = make('div', 'ld-groups');
    [header, summary, toast, groups].forEach(function (node) {
      drawer.appendChild(node);
    });
    root.appendChild(launcher);
    root.appendChild(drawer);

    const els = {
      launcher: launcher,
      badge: badge,
      drawer: drawer,
      summary: summary,
      toast: toast,
      groups: groups,
    };
    let lastScan = null;

    function el(tag, className, text) {
      const node = documentRef.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function showToast(kind, message) {
      els.toast.className = 'ld-toast ld-show ld-toast-' + kind;
      els.toast.textContent = message;
    }

    function clearToast() {
      els.toast.className = 'ld-toast';
      els.toast.textContent = '';
    }

    function statusPill(status) {
      const text = {
        leaked: '泄漏',
        retained: '仍被使用',
        released: '已释放',
        unowned: '无归属',
      }[status] || status;
      return el('span', 'ld-pill ld-pill-' + status, text);
    }

    function renderOwners(finding, card) {
      const wrap = el('div', 'ld-meta', '归属组件:');
      finding.owners.forEach(function (owner) {
        const chip = el(
          'span',
          'ld-owner ' + (owner.alive ? 'ld-live' : 'ld-dead'),
          owner.name + (owner.alive ? '（存活）' : '（已关闭）'),
        );
        chip.title = '点击定位到组件 ' + owner.id;
        chip.setAttribute('data-owner', owner.id);
        on(chip, 'click', function () {
          locateComponent(owner.id);
        });
        wrap.appendChild(chip);
      });
      card.appendChild(wrap);
    }

    function renderRefs(finding, card) {
      const refs = finding.refs.filter(function (ref) { return !ref.released; });
      if (!refs.length) return;
      const wrap = el('div', 'ld-refs', el('div', 'ld-meta', '持有的对象引用:').textContent);
      refs.forEach(function (ref) {
        const row = el('label', 'ld-ref');
        const box = documentRef.createElement('input');
        box.type = 'checkbox';
        box.setAttribute('data-ref-owner', ref.ownerId);
        box.setAttribute('data-ref-label', ref.label);
        box.checked = finding.status === 'leaked';
        row.appendChild(box);
        row.appendChild(el('span', null, ref.label + (ref.alive ? '（存活）' : '（已 GC）')));
        wrap.appendChild(row);
      });
      card.appendChild(wrap);
    }

    function renderActions(finding, card) {
      const actions = el('div', 'ld-card-actions');
      const locate = el('button', 'ld-btn', '定位组件');
      locate.type = 'button';
      on(locate, 'click', function () {
        if (finding.owners[0]) locateComponent(finding.owners[0].id);
      });
      actions.appendChild(locate);

      if (finding.status !== 'released') {
        const clean = el(
          'button',
          'ld-btn ' + (finding.status === 'retained' ? '' : 'ld-btn-danger'),
          finding.status === 'retained' ? '受保护，不可清理' : '仅清理此项',
        );
        clean.type = 'button';
        clean.disabled = finding.status === 'retained';
        on(clean, 'click', function () {
          cleanupOne(finding, card);
        });
        actions.appendChild(clean);
      }
      card.appendChild(actions);
    }

    function selectedRefs(card) {
      return Array.prototype.slice
        .call(card.querySelectorAll('input[data-ref-owner]'))
        .filter(function (box) { return box.checked; })
        .map(function (box) {
          return {
            ownerId: box.getAttribute('data-ref-owner'),
            label: box.getAttribute('data-ref-label'),
          };
        });
    }

    function cleanupOne(finding, card) {
      clearToast();
      const result = detector.cleanup([
        { id: finding.id, refs: selectedRefs(card) },
      ]);
      if (!result.ok) {
        showToast('error', '清理失败已整体回滚，无半完成状态：' + result.error);
      } else {
        showToast('ok', '清理完成，复测确认 ' + result.released.join(', ') + ' 已释放');
      }
      render(result.ok ? result.retest : detector.scan());
    }

    function locateComponent(ownerId) {
      const components = (lastScan && lastScan.components) || [];
      const component = components.find(function (item) { return item.id === ownerId; });
      const EventCtor = host.CustomEvent || global.CustomEvent;
      const event = new EventCtor('leak-detector:locate', {
        detail: { ownerId: ownerId, component: component },
      });
      if (typeof host.dispatchEvent === 'function') host.dispatchEvent(event);
      const node = component && options.resolveElement
        ? options.resolveElement(ownerId)
        : null;
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        node.classList.add('ld-highlight');
        const nativeSetTimeout =
          (detector.natives && detector.natives.setTimeout) || host.setTimeout;
        nativeSetTimeout(function () {
          node.classList.remove('ld-highlight');
        }, 1600);
      }
    }

    function render(scan) {
      lastScan = scan;
      els.badge.textContent = String(scan.counts.leaked);
      clearChildren(els.summary);
      [
        ['总资源', scan.counts.total],
        ['泄漏', scan.counts.leaked],
        ['仍被使用', scan.counts.retained],
        ['已释放', scan.counts.released],
        ['引用已清理', scan.counts.refsReleased],
      ].forEach(function (pair) {
        els.summary.appendChild(el('span', null, pair[0] + ' '));
        els.summary.appendChild(el('strong', null, String(pair[1])));
      });

      clearChildren(els.groups);
      detector.GROUPS.forEach(function (group) {
        const findings = scan.groups[group];
        const section = el('section', 'ld-group');
        const title = el('div', 'ld-group-title');
        title.appendChild(el('span', null, GROUP_TITLES[group]));
        title.appendChild(el('span', null, String(findings.length)));
        section.appendChild(title);
        if (!findings.length) {
          section.appendChild(el('div', 'ld-empty', '无记录'));
        }
        findings.forEach(function (finding) {
          const card = el('article', 'ld-card is-' + finding.status);
          card.setAttribute('data-id', finding.id);
          const row = el('div', 'ld-card-row');
          const titleWrap = el('div');
          titleWrap.appendChild(el('div', 'ld-label', finding.label));
          titleWrap.appendChild(el('div', 'ld-id', finding.id + ' · ' + finding.subKind));
          row.appendChild(titleWrap);
          row.appendChild(statusPill(finding.status));
          card.appendChild(row);
          renderOwners(finding, card);
          renderRefs(finding, card);
          renderActions(finding, card);
          section.appendChild(card);
        });
        els.groups.appendChild(section);
      });
    }

    function clearChildren(node) {
      if (typeof node.replaceChildren === 'function') {
        node.replaceChildren();
      } else {
        while (node.children && node.children.length) {
          node.children.pop();
        }
      }
    }

    function refresh() {
      clearToast();
      render(detector.scan());
    }

    on(els.launcher, 'click', function () {
      els.drawer.classList.toggle('ld-open');
      if (els.drawer.classList.contains('ld-open')) refresh();
    });
    on(root, 'click', function (event) {
      const action = event.target.getAttribute && event.target.getAttribute('data-action');
      if (action === 'scan') refresh();
      if (action === 'close') els.drawer.classList.remove('ld-open');
    });

    return {
      mount: function (container) {
        (container || documentRef.body).appendChild(root);
        return this;
      },
      refresh: refresh,
      render: render,
      element: root,
    };
  }

  global.LeakDetectorPanel = { createPanel: createPanel };
})(typeof globalThis !== 'undefined' ? globalThis : this);
