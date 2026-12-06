/*
 * hub.js — 本地资源加载模拟器与预览运行时。
 * LocalResourceHub 的每次加载都是内存定时 Promise，记录 network=false，
 * 不存在 <script src/http>、<link href=http>、<img src=http> 等真实请求。
 */
(function (global) {
  'use strict';

  var STUBS = global.RFO_STUBS || {};

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function LocalResourceHub(audit) {
    this.attempts = [];
    this.audit = audit || function () {};
  }

  // spec: { kind, stubId, uri, payload, fail, delayMs }
  LocalResourceHub.prototype.load = function (spec) {
    var self = this;
    var seq = this.attempts.length + 1;
    var rec = {
      id: 'att-' + seq + '-' + Math.random().toString(36).slice(2, 7),
      kind: spec.kind, stubId: spec.stubId || '', uri: spec.uri,
      network: false, result: 'pending', ms: 0,
      at: new Date().toISOString()
    };
    this.attempts.push(rec);
    this.audit(rec, 'start');
    var latency = typeof spec.delayMs === 'number' ? spec.delayMs : (spec.fail ? 300 : 170);
    return sleep(latency).then(function () {
      rec.ms = latency;
      if (spec.fail) {
        rec.result = 'failed';
        self.audit(rec, 'fail');
        var err = new Error('本地桩资源加载失败（模拟）: ' + spec.uri);
        err.attempt = rec;
        throw err;
      }
      rec.result = 'ok';
      self.audit(rec, 'ok');
      return { attempt: rec, payload: spec.payload || null };
    });
  };

  function PreviewRuntime() {
    this.scriptToken = 0;
  }

  PreviewRuntime.prototype.stopScript = function () {
    var api = global.__RFO_PREVIEW__;
    if (api && api.feedTimer) {
      clearInterval(api.feedTimer);
      api.feedTimer = null;
    }
  };

  // 执行脚本桩：先克隆替换快速运行按钮以移除旧监听器，保证每次执行只绑定一套行为；
  // 再通过 new Function 在本地执行桩字符串（无网络、无 eval 到远端）。
  PreviewRuntime.prototype.executeScript = function (payload) {
    this.stopScript();
    this.scriptToken += 1;
    var token = this.scriptToken;
    var buttons = document.querySelectorAll('[data-feature="feat-quick-run"]');
    Array.prototype.forEach.call(buttons, function (btn) {
      var clone = btn.cloneNode(true);
      delete clone.dataset.rfoWired;
      btn.parentNode.replaceChild(clone, btn);
    });
    try {
      // eslint-disable-next-line no-new-func
      new Function(payload)();
    } catch (err) {
      if (token === this.scriptToken) {
        throw err;
      }
    }
  };

  PreviewRuntime.prototype.applyStyle = function (mode) {
    var slot = document.getElementById('pv-style-stub');
    if (!slot) return;
    if (mode === 'alt') slot.textContent = STUBS.STYLE_ALT || '';
    else if (mode === 'placeholder' || mode === 'rollback-placeholder') slot.textContent = STUBS.STYLE_PLACEHOLDER || '';
    else if (mode === 'disabled') slot.textContent = '';
    else slot.textContent = STUBS.STYLE_PRIMARY || ''; // primary / rollback-primary
  };

  PreviewRuntime.prototype.applyFont = function (mode) {
    var slot = document.getElementById('pv-font-stub');
    if (!slot) return;
    if (mode === 'alt') slot.textContent = STUBS.FONT_ALT || '';
    else if (mode === 'placeholder' || mode === 'rollback-placeholder') slot.textContent = STUBS.FONT_PLACEHOLDER || '';
    else if (mode === 'disabled') slot.textContent = '';
    else slot.textContent = STUBS.FONT_PRIMARY || '';
  };

  PreviewRuntime.prototype.renderHero = function (zone, mode) {
    if (!zone) return;
    if (mode === 'disabled') {
      zone.innerHTML = '<div class="pv-zone-note pv-zone-disabled">主视觉功能已禁用<div class="pv-zone-sub">原因见功能入口说明</div></div>';
      return;
    }
    if (mode === 'placeholder' || mode === 'rollback-placeholder') {
      zone.innerHTML = STUBS.svgPlaceholder ? STUBS.svgPlaceholder('图片静态占位') : '';
      return;
    }
    if (mode === 'alt') {
      zone.innerHTML = STUBS.svgHero ? STUBS.svgHero('alt') : '';
      return;
    }
    zone.innerHTML = STUBS.svgHero ? STUBS.svgHero('primary') : '';
  };

  PreviewRuntime.prototype.renderGallery = function (zone, mode, count) {
    if (!zone) return;
    var n = count || 3;
    if (mode === 'disabled') {
      zone.innerHTML = '<div class="pv-zone-note pv-zone-disabled">图集功能已禁用<div class="pv-zone-sub">原因见功能入口说明</div></div>';
      return;
    }
    if (mode === 'placeholder' || mode === 'rollback-placeholder') {
      zone.innerHTML = Array.prototype.map.call({ length: n }, function (_, i) {
        return '<div class="pv-thumb pv-thumb-placeholder">占位图 ' + (i + 1) + '</div>';
      }).join('');
      return;
    }
    var theme = mode === 'alt' ? 'alt' : 'primary';
    zone.innerHTML = Array.prototype.map.call({ length: n }, function (_, i) {
      return '<div class="pv-thumb">' + (STUBS.svgThumb ? STUBS.svgThumb(i, theme) : '') + '</div>';
    }).join('');
  };

  PreviewRuntime.prototype.renderInteractiveGallery = function (zone, mode) {
    if (!zone) return;
    if (mode === 'disabled') {
      zone.innerHTML = '<div class="pv-zone-note pv-zone-disabled">交互图集已禁用<div class="pv-zone-sub">脚本与图片依赖缺失，入口说明已标注原因</div></div>';
      return;
    }
    if (mode === 'placeholder' || mode === 'rollback-placeholder') {
      zone.innerHTML = '<div class="pv-ig-grid">' + Array.prototype.map.call({ length: 4 }, function (_, i) {
        return '<div class="pv-ig-item pv-ig-placeholder">静态占位 ' + (i + 1) + '</div>';
      }).join('') + '</div>';
      return;
    }
    var theme = mode === 'alt' ? 'alt' : 'primary';
    zone.innerHTML = '<div class="pv-ig-grid">' + Array.prototype.map.call({ length: 4 }, function (_, i) {
      return '<div class="pv-ig-item" data-ig-item="' + i + '" title="点击选中（本地交互）">' +
        (STUBS.svgThumb ? STUBS.svgThumb(i + 1, theme) : '') + '</div>';
    }).join('') + '</div>';
  };

  global.RFO_Hub = { LocalResourceHub: LocalResourceHub, PreviewRuntime: PreviewRuntime, sleep: sleep };
})(window);
