/*
 * app.js — 前端资源失败降级编排器控制台。
 * 职责：目录加载、优先级编辑、资源矩阵、依赖图功能状态、
 * 执行降级（Go 端点签发任务身份 + 本地桩事务/回滚）、过期任务守卫、
 * 优先级局部重算、本地恢复与全程事件/审计。
 */
(function () {
  'use strict';

  var KINDS = ['script', 'style', 'font', 'image'];
  var KIND_LABEL = { script: '脚本', style: '样式', font: '字体', image: '图片' };
  var KIND_FULL = { script: '脚本资源', style: '样式资源', font: '字体资源', image: '图片资源' };
  var STRATEGY_LABEL = { alternative: '替代资源', placeholder: '静态占位', disable: '禁用功能' };
  var FEATURE_STATE_LABEL = {
    available: '可用', alt: '替代可用', placeholder: '静态占位', disabled: '已禁用', rollback: '已回滚'
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function nowTime() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, '0'); }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var hub = new window.RFO_Hub.LocalResourceHub(function (rec, phase) {
    if (phase === 'start') { state.net.resourceAttempts += 1; updateNetBadge(); }
  });
  var runtime = new window.RFO_Hub.PreviewRuntime();

  var state = {
    catalog: null,
    priority: KINDS.slice(),
    cfg: {
      failed: { script: false, style: false, font: false, image: false },
      strategy: { script: 'alternative', style: 'alternative', font: 'alternative', image: 'alternative' },
      altFail: { script: false, style: false, font: false, image: false },
      mode: { script: 'primary', style: 'primary', font: 'primary', image: 'primary' }
    },
    featureState: {},
    session: null,
    clientSeq: 0,
    runStatus: 'idle',
    runStatusMap: {},
    net: { apiCalls: 0, resourceAttempts: 0 },
    busy: false
  };

  var els = {};
  function cacheEls() {
    els.healthBadge = $('#healthBadge');
    els.versionBadge = $('#versionBadge');
    els.netBadge = $('#netBadge');
    els.runBtn = $('#runBtn');
    els.recoverAllBtn = $('#recoverAllBtn');
    els.resetBtn = $('#resetBtn');
    els.priorityList = $('#priorityList');
    els.recomputeReport = $('#recomputeReport');
    els.resourceMatrix = $('#resourceMatrix');
    els.featureMatrix = $('#featureMatrix');
    els.eventLog = $('#eventLog');
    els.runHistoryBody = $('#runHistoryBody');
    els.apiRaw = $('#apiRaw');
    els.toast = $('#toast');
    els.currentTaskId = $('#currentTaskId');
    els.currentSeq = $('#currentSeq');
    els.currentRunVersion = $('#currentRunVersion');
    els.currentTaskState = $('#currentTaskState');
    els.taskIdentity = $('#taskIdentity');
    els.previewModeTag = $('#previewModeTag');
  }

  var toastTimer = null;
  function toast(message, kind) {
    els.toast.textContent = message;
    els.toast.className = 'toast show' + (kind ? ' toast-' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.className = 'toast'; }, 3600);
  }

  function addEvent(kind, message, runId) {
    var li = document.createElement('li');
    li.className = 'event-item ev-' + (kind || 'run');
    var html = '<span class="event-time">' + nowTime() + '</span>';
    if (runId) html += '<span class="event-runid">' + escapeHtml(runId) + '</span> ';
    html += escapeHtml(message);
    li.innerHTML = html;
    els.eventLog.insertBefore(li, els.eventLog.firstChild);
    while (els.eventLog.children.length > 120) els.eventLog.removeChild(els.eventLog.lastChild);
  }

  function updateNetBadge() {
    els.netBadge.textContent = '资源真实网络请求 0 · 本地桩尝试 ' + state.net.resourceAttempts;
  }

  function api(path, options) {
    state.net.apiCalls += 1;
    return fetch(path, Object.assign({ headers: { 'Accept': 'application/json' } }, options))
      .then(function (resp) {
        return resp.json().catch(function () { return {}; }).then(function (body) {
          if (!resp.ok) throw new Error(body.error || ('HTTP ' + resp.status));
          return body;
        });
      });
  }

  function setTaskIdentity(session, statusText, dataState) {
    els.taskIdentity.dataset.state = dataState || 'running';
    els.currentTaskId.textContent = session && session.taskId ? session.taskId : (session ? session.clientId : '未执行');
    els.currentSeq.textContent = session && session.seq ? String(session.seq) : '—';
    els.currentRunVersion.textContent = session && session.runVersion ? session.runVersion : '—';
    els.currentTaskState.textContent = statusText;
  }

  function resourceDef(kind) {
    if (!state.catalog) return null;
    return state.catalog.resources.filter(function (r) { return r.kind === kind; })[0] || null;
  }
  function featureDef(id) {
    if (!state.catalog) return null;
    return state.catalog.features.filter(function (f) { return f.id === id; })[0] || null;
  }

  function renderPriorityList() {
    els.priorityList.innerHTML = state.priority.map(function (kind, idx) {
      var def = resourceDef(kind);
      var name = def ? def.name : KIND_FULL[kind];
      return '<li class="priority-item" data-kind="' + kind + '">' +
        '<span class="priority-rank" aria-label="优先级 ' + (idx + 1) + '">' + (idx + 1) + '</span>' +
        '<span class="priority-name">' + escapeHtml(name) + '</span>' +
        '<span class="priority-kind">' + kind + '</span>' +
        '<span class="pri-move">' +
        '<button type="button" class="icon-btn" data-pri-up="' + kind + '" aria-label="提高' + name + '优先级" title="提高优先级"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="icon-btn" data-pri-down="' + kind + '" aria-label="降低' + name + '优先级" title="降低优先级"' + (idx === state.priority.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '</span></li>';
    }).join('');
  }

  function cardStatusInfo(kind) {
    var mode = state.cfg.mode[kind];
    if (!state.cfg.failed[kind]) return { cls: 'st-ok', text: '主资源正常' };
    if (state.cardTag[kind] === 'rollback') {
      return { cls: 'st-rollback', text: '已回滚·' + (mode === 'rollback-placeholder' ? '静态占位' : '上一可用状态') };
    }
    if (mode === 'disabled') return { cls: 'st-disabled', text: '功能已禁用' };
    if (mode === 'placeholder') return { cls: 'st-placeholder', text: '静态占位生效' };
    if (mode === 'alt') return { cls: 'st-alt', text: '替代资源生效' };
    if (mode === 'rollback-primary') return { cls: 'st-rollback', text: '已回滚·主资源快照' };
    if (mode === 'rollback-placeholder') return { cls: 'st-rollback', text: '已回滚·静态占位' };
    return { cls: 'st-failed', text: '失败待处理' };
  }

  function renderResourceMatrix() {
    if (!state.catalog) {
      els.resourceMatrix.innerHTML = '<div class="hint">正在从 Go 测试端点加载资源目录…</div>';
      return;
    }
    els.resourceMatrix.innerHTML = state.catalog.resources.map(function (r) {
      var kind = r.kind;
      var info = cardStatusInfo(kind);
      var reasonText = state.resourceReason[kind] || '';
      var capChips = r.capabilities.map(function (c) {
        var hit = state.cfg.failed[kind];
        return '<span class="cap-chip' + (hit ? ' is-hit' : '') + '" title="' + escapeHtml(c.description) + '">' +
          escapeHtml(c.name) + '</span>';
      }).join('');
      var radios = state.catalog.strategies.map(function (s) {
        var checked = state.cfg.strategy[kind] === s ? ' checked' : '';
        return '<label><input type="radio" name="strategy-' + kind + '" value="' + s + '"' + checked + '>' +
          STRATEGY_LABEL[s] + '</label>';
      }).join('');
      return '<article class="res-card' + (state.cfg.failed[kind] ? ' is-failed' : '') +
        (info.cls === 'st-rollback' ? ' is-rollback' : '') + '" data-res-card="' + kind + '">' +
        '<div class="res-head">' +
          '<span class="res-dot kind-' + kind + '"></span>' +
          '<span><span class="res-title">' + escapeHtml(r.name) + '</span> ' +
            '<span class="res-kind-code">' + kind + ' · #' + r.index + '</span></span>' +
          '<span class="res-status ' + info.cls + '" data-card-status="' + kind + '">' + info.text + '</span>' +
        '</div>' +
        '<div class="res-stubs">' +
          '<div>主桩：<code>' + escapeHtml(r.primary.uri) + '</code>（' + escapeHtml(r.primary.label) + '）</div>' +
          '<div>备桩：<code>' + escapeHtml(r.alternative.uri) + '</code>（' + escapeHtml(r.alternative.label) + '）</div>' +
        '</div>' +
        '<div class="cap-chips">' + capChips + '</div>' +
        '<div class="res-controls">' +
          '<label class="switch-line"><input type="checkbox" data-fail-toggle="' + kind + '"' +
            (state.cfg.failed[kind] ? ' checked' : '') + '> 模拟' + KIND_LABEL[kind] + '失败</label>' +
          '<label class="switch-line"><input type="checkbox" data-altfail-toggle="' + kind + '"' +
            (state.cfg.altFail[kind] ? ' checked' : '') + '> 替代资源也失败</label>' +
          '<span class="strategy-group" role="radiogroup" aria-label="' + r.name + '降级路径">' + radios + '</span>' +
          '<button type="button" class="btn btn-small res-apply" data-card-apply="' + kind + '">应用路径</button>' +
          '<button type="button" class="btn btn-mini" data-card-recover="' + kind + '">恢复</button>' +
        '</div>' +
        '<div class="res-reason' + (reasonText ? ' show' : '') + '" data-card-reason="' + kind + '">' + escapeHtml(reasonText) + '</div>' +
      '</article>';
    }).join('');
  }

  function renderFeatureMatrix() {
    if (!state.catalog) return;
    els.featureMatrix.innerHTML = state.catalog.features.map(function (f) {
      var fs = state.featureState[f.id] || { state: 'available', reason: f.reasonHint, mode: 'primary' };
      var cls = fs.state === 'disabled' ? 'is-disabled' :
        fs.state === 'placeholder' ? 'is-placeholder' :
        fs.state === 'rollback' ? 'is-rollback' :
        fs.state === 'alt' ? 'is-alt' : '';
      var deps = (f.dependsOn || [f.kind]).map(function (k) { return KIND_FULL[k]; }).join(' × ');
      return '<div class="feature-card ' + cls + '" data-feature-card="' + f.id + '" data-state="' + fs.state + '">' +
        '<div class="fc-head"><span class="fc-name">' + escapeHtml(f.name) +
          (f.composite ? ' <span class="panel-tag">复合</span>' : '') + '</span>' +
          '<span class="fc-state ' + stateClass(fs.state) + '">' + (FEATURE_STATE_LABEL[fs.state] || fs.state) + '</span></div>' +
        '<div class="fc-deps">依赖：' + escapeHtml(deps) + '</div>' +
        '<div class="fc-reason" data-feature-reason="' + f.id + '">' + escapeHtml(fs.reason || '') + '</div>' +
        (fs.winnerKind ? '<div class="fc-winner" data-feature-winner="' + f.id + '">优先级裁决来源：' + KIND_FULL[fs.winnerKind] + '</div>' : '') +
      '</div>';
    }).join('');
  }

  function stateClass(s) {
    return { available: 'st-ok', alt: 'st-alt', placeholder: 'st-placeholder', disabled: 'st-disabled', rollback: 'st-rollback' }[s] || 'st-ok';
  }
  function modeToFeature(mode) {
    if (mode === 'alt') return { state: 'alt', detail: '替代资源已生效，能力集合可用' };
    if (mode === 'placeholder' || mode === 'rollback-placeholder') return { state: 'placeholder', detail: '静态占位呈现，入口为占位状态' };
    if (mode === 'disabled') return { state: 'disabled', detail: '功能已禁用' };
    if (mode === 'rollback-primary') return { state: 'rollback', detail: '已回到主资源最后可用快照' };
    return { state: 'available', detail: '资源正常，能力可用' };
  }

  function resolveLocalFeatures() {
    var defs = state.catalog ? state.catalog.features : [];
    var rank = {};
    state.priority.forEach(function (k, i) { rank[k] = i + 1; });
    var out = {};
    defs.forEach(function (f) {
      if (!f.composite) {
        var mapped = modeToFeature(state.cfg.mode[f.kind]);
        var reason = state.resourceReason && state.resourceReason[f.kind] ? state.resourceReason[f.kind] : f.reasonHint;
        if (mapped.state === 'available') reason = KIND_FULL[f.kind] + '主资源本地桩加载成功，能力集合完整。';
        out[f.id] = { state: mapped.state, mode: state.cfg.mode[f.kind], reason: reason, winnerKind: null };
        return;
      }
      var winner = null;
      var best = 99;
      (f.dependsOn || [f.kind]).forEach(function (k) {
        if (state.cfg.failed[k] && rank[k] < best) { best = rank[k]; winner = k; }
      });
      if (!winner) {
        out[f.id] = { state: 'available', mode: 'primary', reason: '全部依赖资源正常，复合功能完整可用。', winnerKind: null };
        return;
      }
      var m = modeToFeature(state.cfg.mode[winner]);
      var deps = f.dependsOn.map(function (k) { return KIND_FULL[k]; }).join(' × ');
      out[f.id] = {
        state: m.state, mode: state.cfg.mode[winner], winnerKind: winner,
        reason: '复合依赖 ' + deps + '；失败优先级第 ' + rank[winner] + ' 位的' + KIND_FULL[winner] + '决定路径：' + m.detail + '。'
      };
    });
    return out;
  }

  function applyPreviewStates() {
    if (!state.catalog) return;
    runtime.applyStyle(state.cfg.mode.style);
    runtime.applyFont(state.cfg.mode.font);
    runtime.renderHero($('#pv-feat-hero'), state.cfg.mode.image);
    runtime.renderGallery($('#pv-feat-gallery'), state.cfg.mode.image, 3);

    $$('#previewStage .pv-entry-reason').forEach(function (p) { p.parentNode.removeChild(p); });

    state.catalog.features.forEach(function (f) {
      var fs = state.featureState[f.id] || { state: 'available', reason: f.reasonHint, mode: 'primary' };
      var entries = $$('[data-feature="' + f.id + '"]', $('#previewStage'));
      entries.forEach(function (entry) {
        entry.classList.remove('fstate-available', 'fstate-alt', 'fstate-placeholder', 'fstate-disabled', 'fstate-rollback');
        entry.classList.add('fstate-' + fs.state);
        entry.title = fs.reason || '';
        if (entry.tagName === 'BUTTON') {
          entry.disabled = (fs.state === 'disabled' || fs.state === 'placeholder');
        }
        if (fs.state === 'disabled' || fs.state === 'placeholder' || fs.state === 'rollback') {
          var prefix = fs.state === 'disabled' ? '禁用原因：' : fs.state === 'placeholder' ? '占位说明：' : '回滚说明：';
          var p = document.createElement('p');
          p.className = 'pv-entry-reason reason-' + fs.state;
          p.setAttribute('data-reason-for', f.id);
          p.textContent = prefix + (fs.reason || f.reasonHint);
          entry.insertAdjacentElement('afterend', p);
        }
      });
    });
    renderCompositeZones();
    renderPreviewModeTag();
  }

  function renderCompositeZones() {
    var dash = $('#pvDashboardBody');
    var dashFs = state.featureState['feat-dashboard'];
    if (dash && dashFs) {
      if (dashFs.state === 'available' || dashFs.state === 'alt') {
        dash.innerHTML = '<div class="pv-dash-cards">' +
          '<div class="pv-dash-card c1">今日编排 128</div>' +
          '<div class="pv-dash-card c2">降级命中 7</div>' +
          '<div class="pv-dash-card c3">本地闭环 100%</div></div>';
      } else {
        dash.innerHTML = '<div class="pv-dash-note ' + dashFs.state + '">综合仪表盘处于「' +
          (FEATURE_STATE_LABEL[dashFs.state] || dashFs.state) + '」路径<div style="margin-top:6px;font-weight:400;font-size:12px">' +
          escapeHtml(dashFs.reason) + '</div></div>';
      }
    }
    var show = $('#pvShowcaseBody');
    var showFs = state.featureState['feat-showcase'];
    if (show && showFs) {
      if (showFs.state === 'available' || showFs.state === 'alt') {
        var themeAlt = showFs.state === 'alt' || state.cfg.mode.style === 'alt';
        show.innerHTML = '<div class="pv-showcase-grid">' +
          (window.RFO_STUBS.svgHero ? window.RFO_STUBS.svgHero(themeAlt ? 'alt' : 'primary') : '') +
          '<div class="pv-showcase-text"><b>星岚 · 资源韧性展示区</b><br>样式、字体与图片桩共同渲染；' +
          '任一资源失败都会按失败优先级裁决到替代、占位或禁用路径。</div></div>';
      } else {
        show.innerHTML = '<div class="pv-show-note ' + showFs.state + '">产品展示区处于「' +
          (FEATURE_STATE_LABEL[showFs.state] || showFs.state) + '」路径<div style="margin-top:6px;font-weight:400;font-size:12px">' +
          escapeHtml(showFs.reason) + '</div></div>';
      }
    }
    var ig = $('#pvInteractiveGallery');
    var igFs = state.featureState['feat-interactive-gallery'];
    if (ig && igFs) runtime.renderInteractiveGallery(ig, igFs.mode || 'primary');
  }

  function renderPreviewModeTag() {
    var degraded = KINDS.filter(function (k) {
      return state.cfg.failed[k] && state.cfg.mode[k] !== 'primary';
    });
    if (degraded.length === 0) {
      els.previewModeTag.textContent = '主资源正常';
      return;
    }
    var parts = degraded.map(function (k) {
      var info = cardStatusInfo(k);
      return KIND_LABEL[k] + '→' + info.text;
    });
    els.previewModeTag.textContent = '降级中：' + parts.join('；');
  }

  function renderRunHistory(runs) {
    if (!els.runHistoryBody) return;
    if (!runs || runs.length === 0) {
      els.runHistoryBody.innerHTML = '<tr><td colspan="4" style="color:#8a93a8">尚无执行记录</td></tr>';
      return;
    }
    els.runHistoryBody.innerHTML = runs.map(function (r) {
      var mark = state.runStatusMap[r.taskId] || 'applied';
      var rowCls = mark === 'current' ? 'row-current' : mark === 'stale' ? 'row-stale' : '';
      var tag = mark === 'current' ? '<span class="row-tag current">当前</span>'
        : mark === 'stale' ? '<span class="row-tag stale">过期归档</span>'
        : '<span class="row-tag applied">已生效</span>';
      var outcomes = (r.outcomes || []).join('，');
      return '<tr class="' + rowCls + '" title="' + escapeHtml(outcomes) + '">' +
        '<td>' + r.sequence + '</td>' +
        '<td><code>' + escapeHtml(r.taskId) + '</code></td>' +
        '<td><code>' + escapeHtml(r.runVersion) + '</code></td>' +
        '<td>' + tag + '<div style="font-size:11px;color:#7a849c;margin-top:2px">' + escapeHtml(outcomes) + '</div></td>' +
        '</tr>';
    }).join('');
  }

  function refreshRunHistory() {
    return api('/api/degradation/runs').then(function (data) {
      renderRunHistory(data.runs || []);
      return data.runs || [];
    }).catch(function () { /* 台账刷新失败不阻断演练 */ });
  }
  state.resourceReason = {};
  state.cardTag = {};

  function mapBool(o) {
    var m = {};
    KINDS.forEach(function (k) { m[k] = !!(o && o[k]); });
    return m;
  }

  function isSessionLive(session) {
    return session === state.session && !session.superseded;
  }

  function mapGoFeatures(list) {
    var out = {};
    (list || []).forEach(function (f) {
      out[f.id] = { state: f.state, mode: f.mode, reason: f.reason, winnerKind: f.winnerKind || null };
    });
    return out;
  }

  // 把某资源的生效模式应用到预览（脚本可能真正本地执行桩；样式/字体注入桩 CSS；图片由渲染层处理）。
  function applyModeEffect(kind, mode) {
    if (kind === 'script') {
      if (mode === 'alt') runtime.executeScript(window.RFO_STUBS.SCRIPT_ALT);
      else if (mode === 'primary' || mode === 'rollback-primary') runtime.executeScript(window.RFO_STUBS.SCRIPT_PRIMARY);
      else runtime.stopScript();
    } else if (kind === 'style') {
      runtime.applyStyle(mode);
    } else if (kind === 'font') {
      runtime.applyFont(mode);
    }
  }

  function archiveStaleResponse(session, resp) {
    if (resp && resp.taskId) {
      state.runStatusMap[resp.taskId] = 'stale';
      addEvent('stale', '过期任务身份 ' + resp.taskId + '（序号 ' + resp.sequence + '）的响应迟到；当前执行已切换，结果只入台账，不覆盖当前状态。', resp.taskId);
    } else {
      addEvent('stale', '旧任务 ' + session.clientId + ' 的响应已丢弃。');
    }
    refreshRunHistory();
  }

  // 单次资源事务：主失败探测 → 按策略加载（替代可能失败）→ 提交或回滚。
  function applyResourceTransaction(session, d) {
    var kind = d.kind;
    var r = resourceDef(kind);
    var live = function () { return isSessionLive(session); };

    function commit(mode, reason, tag) {
      state.cfg.mode[kind] = mode;
      state.resourceReason[kind] = reason || '';
      state.cardTag[kind] = tag || '';
      applyModeEffect(kind, mode);
      state.featureState = resolveLocalFeatures();
      renderResourceMatrix();
      renderFeatureMatrix();
      applyPreviewStates();
    }

    if (!d.failed) {
      return hub.load({ kind: kind, stubId: r.primary.id, uri: r.primary.uri })
        .then(function () {
          if (!live()) return;
          commit('primary', '', 'ok');
          addEvent('ok', KIND_FULL[kind] + '主桩本地加载成功，能力集合完整。', session.taskId);
        })
        .catch(function () { if (live()) commit('primary', '', 'ok'); });
    }

    return hub.load({ kind: kind, stubId: r.primary.id, uri: r.primary.uri, fail: true, delayMs: 200 })
      .catch(function () { return { expectedFail: true }; })
      .then(function () {
        if (!live()) return;
        addEvent('fail', '[' + KIND_LABEL[kind] + '] 主资源 ' + r.primary.label + ' 加载失败（本地模拟，未发起网络请求）。', session.taskId);

        if (d.strategy === 'placeholder') {
          return hub.load({ kind: kind, stubId: 'placeholder-' + kind, uri: 'local://stub/placeholder/' + kind + '.html' })
            .then(function () {
              if (!live()) return;
              commit('placeholder', d.reason, 'placeholder');
              addEvent('ok', '[' + KIND_LABEL[kind] + '] 已选择静态占位路径，本地占位提交为当前可用状态。', session.taskId);
            });
        }
        if (d.strategy === 'disable') {
          commit('disabled', d.reason, 'disabled');
          addEvent('fail', '[' + KIND_LABEL[kind] + '] 已选择禁用功能路径，依赖入口保留并写明原因。', session.taskId);
          return;
        }
        return hub.load({ kind: kind, stubId: r.alternative.id, uri: r.alternative.uri, fail: !!d.altWillFail, delayMs: d.altWillFail ? 420 : 240 })
          .then(function () {
            if (!live()) return;
            commit('alt', d.reason, 'alt');
            addEvent('ok', '[' + KIND_LABEL[kind] + '] 替代资源 ' + r.alternative.label + ' 加载成功，能力集合保持可用。', session.taskId);
          })
          .catch(function () {
            if (!live()) return;
            var target = d.effectiveMode || 'rollback-primary';
            commit(target, d.reason, 'rollback');
            addEvent('rollback', '[' + KIND_LABEL[kind] + '] 替代资源加载失败（本地模拟）→ 回到上一可用状态：' + d.rollbackLabel + '。', session.taskId);
            toast(KIND_LABEL[kind] + '替代资源失败，已回到上一可用状态（' + d.rollbackLabel + '）', 'warn');
          });
      });
  }

  // 按用户失败优先级顺序回放计划；每一步都校验任务身份，过期会话立即停止写入。
  function executePlan(session, resp) {
    var byKind = {};
    resp.decisions.forEach(function (d) { byKind[d.kind] = d; });
    var ordered = state.priority.filter(function (k) { return !!byKind[k]; });
    KINDS.forEach(function (k) { if (ordered.indexOf(k) < 0) ordered.push(k); });

    var chain = Promise.resolve();
    ordered.forEach(function (kind) {
      chain = chain.then(function () {
        if (!isSessionLive(session)) {
          addEvent('stale', '任务 ' + (session.taskId || session.clientId) + ' 已被更新的执行取代，旧计划停止写入当前视图。');
          return;
        }
        return applyResourceTransaction(session, byKind[kind]);
      });
    });

    return chain.then(function () {
      if (!isSessionLive(session)) return;
      state.featureState = mapGoFeatures(resp.features);
      renderResourceMatrix();
      renderFeatureMatrix();
      applyPreviewStates();
      session.status = 'done';
      setTaskIdentity(session, '完成：' + resp.taskId + ' 已锁定；再次执行将签发全新任务身份', 'done');
      state.runStatusMap[resp.taskId] = 'current';
      var failedCount = resp.decisions.filter(function (d) { return d.failed; }).length;
      addEvent('ok', '降级编排完成：按优先级 ' + state.priority.map(function (k) { return KIND_LABEL[k]; }).join(' > ') +
        ' 处理 ' + failedCount + ' 个失败资源；响应版本 ' + resp.version + '，顺序稳定。', resp.taskId);
      toast('降级编排完成，任务身份 ' + resp.taskId, 'ok');
    });
  }

  function runDegradation(trigger) {
    state.clientSeq += 1;
    var session = {
      clientSeq: state.clientSeq,
      clientId: 'client-run-' + state.clientSeq + '-' + Math.random().toString(36).slice(2, 6),
      taskId: null, seq: null, runVersion: null, status: 'running', superseded: false
    };
    var old = state.session;
    if (old && !old.superseded) {
      if (old.status === 'running') {
        // 旧执行仍在途：其迟到响应/步骤必须被身份守卫丢弃，不得覆盖新当前状态。
        old.superseded = true;
        old.status = 'stale';
        if (old.taskId) state.runStatusMap[old.taskId] = 'stale';
        addEvent('stale', '再次执行资源失败降级：签发全新任务身份 ' + session.clientId +
          '，不沿用过期任务身份 ' + (old.taskId || old.clientId) + '；旧在途结果迟到只归档、不覆盖当前状态。', old.taskId || old.clientId);
      } else {
        // 上一次执行已完成：新执行仍签发全新身份，但旧台账记录保持“已生效”。
        if (old.taskId && state.runStatusMap[old.taskId] === 'current') {
          state.runStatusMap[old.taskId] = 'applied';
        }
        addEvent('run', '再次执行资源失败降级：签发全新任务身份 ' + session.clientId +
          '，不沿用过期任务身份 ' + (old.taskId || old.clientId) + '（上一任务已完成，记录保留为已生效）。', old.taskId || old.clientId);
      }
    }
    state.session = session;
    setTaskIdentity(session, '执行中：已签发本地身份，等待 Go 测试端点…', 'running');

    var failedKinds = KINDS.filter(function (k) { return state.cfg.failed[k]; });
    addEvent('run', '执行资源失败降级（触发：' + (trigger || 'button') + '）；优先级 ' +
      state.priority.map(function (k) { return KIND_LABEL[k]; }).join(' > ') +
      '；失败注入 ' + (failedKinds.length ? failedKinds.map(function (k) { return KIND_LABEL[k]; }).join('、') : '无'), session.clientId);

    var payload = {
      clientRunId: session.clientId,
      scenario: typeof trigger === 'string' && trigger.indexOf('scenario') === 0 ? trigger : '',
      priority: state.priority.slice(),
      failures: mapBool(state.cfg.failed),
      strategies: Object.assign({}, state.cfg.strategy),
      altFailures: mapBool(state.cfg.altFail),
      previous: Object.assign({}, state.cfg.mode)
    };

    return api('/api/degradation/run', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' }
    }).then(function (resp) {
      if (!isSessionLive(session)) { archiveStaleResponse(session, resp); return; }
      session.taskId = resp.taskId;
      session.seq = resp.sequence;
      session.runVersion = resp.runVersion;
      state.runStatusMap[resp.taskId] = 'current';
      els.apiRaw.textContent = JSON.stringify(resp, null, 2);
      setTaskIdentity(session, 'Go 签发 ' + resp.taskId + '（响应版本 ' + resp.version + '），按优先级执行本地桩事务…', 'running');
      addEvent('run', 'Go 测试端点标明响应版本 ' + resp.version + ' / ' + resp.responseVersion +
        '；任务身份 ' + resp.taskId + '；稳定顺序 ' + resp.order.join(' → ') + '。', resp.taskId);
      return executePlan(session, resp);
    }).catch(function (err) {
      if (!isSessionLive(session)) {
        addEvent('stale', '过期任务 ' + session.clientId + ' 的请求异常已忽略：' + err.message);
        return;
      }
      session.status = 'error';
      setTaskIdentity(session, '执行失败：' + err.message, 'stale');
      addEvent('fail', '降级执行失败：' + err.message);
      toast('降级执行失败：' + err.message, 'bad');
    }).then(function () { return refreshRunHistory(); });
  }
  function movePriority(kind, delta) {
    var idx = state.priority.indexOf(kind);
    var target = idx + delta;
    if (idx < 0 || target < 0 || target >= state.priority.length) return;
    var tmp = state.priority[target];
    state.priority[target] = state.priority[idx];
    state.priority[idx] = tmp;
    renderPriorityList();
    recomputePriorityOnly();
  }

  // 调整优先级：只按依赖图重算优先级敏感的复合功能，单资源功能状态与用户选择保留。
  function recomputePriorityOnly() {
    state.featureState = resolveLocalFeatures();
    renderFeatureMatrix();
    applyPreviewStates();
    var composites = state.catalog ? state.catalog.features.filter(function (f) { return f.composite; }) : [];
    var affected = composites.filter(function (f) {
      return (f.dependsOn || [f.kind]).some(function (k) { return state.cfg.failed[k]; });
    });
    var orderText = state.priority.map(function (k) { return KIND_LABEL[k]; }).join(' > ');
    var failedNow = KINDS.filter(function (k) { return state.cfg.failed[k]; });
    var lines = [];
    lines.push('失败优先级已调整为：' + orderText + '。');
    lines.push('本地依赖图重算（不创建新任务身份、不发起网络请求）：重算 ' + affected.length +
      ' 个优先级敏感复合功能' + (affected.length ? '（' + affected.map(function (f) { return f.name; }).join('、') + '）' : '') + '；');
    lines.push((state.catalog ? state.catalog.features.length - composites.length : 8) +
      ' 个单资源功能不依赖顺序，状态与用户选择保持不变。');
    lines.push(failedNow.length ? '当前失败注入：' + failedNow.map(function (k) { return KIND_LABEL[k]; }).join('、') + '。' : '当前无失败注入，全部功能可用。');
    els.recomputeReport.textContent = lines.join('\n');
    addEvent('priority', '调整失败优先级为 ' + orderText + '；仅重算 ' + affected.length + ' 个复合依赖功能，单资源功能未重算。');
  }

  function recoverKind(kind) {
    state.cfg.failed[kind] = false;
    state.cfg.altFail[kind] = false;
    state.cfg.strategy[kind] = 'alternative';
    state.cfg.mode[kind] = 'primary';
    state.resourceReason[kind] = '';
    state.cardTag[kind] = '';
    renderResourceMatrix();
    hub.load({ kind: kind, stubId: resourceDef(kind).primary.id, uri: resourceDef(kind).primary.uri })
      .then(function () {
        applyModeEffect(kind, 'primary');
        state.featureState = resolveLocalFeatures();
        renderFeatureMatrix();
        applyPreviewStates();
        addEvent('ok', KIND_FULL[kind] + '本地恢复完成：主桩重新加载成功（本地模拟，未发起真实网络请求）。');
        toast(KIND_LABEL[kind] + '已本地恢复', 'ok');
      })
      .catch(function (err) { addEvent('fail', KIND_LABEL[kind] + '恢复异常: ' + err.message); });
  }

  function recoverAll() {
    KINDS.forEach(function (k) {
      state.cfg.failed[k] = false;
      state.cfg.altFail[k] = false;
      state.cfg.strategy[k] = 'alternative';
      state.cfg.mode[k] = 'primary';
      state.resourceReason[k] = '';
      state.cardTag[k] = '';
    });
    renderResourceMatrix();
    renderPriorityList();
    state.featureState = resolveLocalFeatures();
    applyModeEffect('script', 'primary');
    renderFeatureMatrix();
    applyPreviewStates();
    KINDS.forEach(function (k) {
      var r = resourceDef(k);
      hub.load({ kind: k, stubId: r.primary.id, uri: r.primary.uri }).then(function () {
        addEvent('ok', KIND_FULL[k] + '恢复：本地主桩加载成功，资源真实网络请求为 0。');
      }).catch(function () {});
    });
    addEvent('ok', '全部资源本地恢复：清除失败注入并重新执行本地桩；恢复过程不发起真实网络请求。');
    toast('已全部本地恢复（无真实网络请求）', 'ok');
  }

  function resetAll() {
    state.cfg = {
      failed: { script: false, style: false, font: false, image: false },
      strategy: { script: 'alternative', style: 'alternative', font: 'alternative', image: 'alternative' },
      altFail: { script: false, style: false, font: false, image: false },
      mode: { script: 'primary', style: 'primary', font: 'primary', image: 'primary' }
    };
    state.priority = KINDS.slice();
    state.resourceReason = {};
    state.cardTag = {};
    state.session = null;
    state.runStatusMap = {};
    state.featureState = {};
    runtime.stopScript();
    els.eventLog.innerHTML = '';
    els.apiRaw.textContent = '等待调用 /api/degradation/run…';
    setTaskIdentity({ clientId: '未执行' }, '空闲', 'idle');
    renderPriorityList();
    renderResourceMatrix();
    bootstrapHealthyPreview();
    renderRunHistory([]);
    els.recomputeReport.textContent = '尚未调整优先级；执行降级时将按依赖图全量裁决。';
    api('/api/debug/reset', { method: 'POST' }).then(function () {
      addEvent('run', '演练已重置：客户端状态与 Go 任务台账均已清空。');
      refreshRunHistory();
    }).catch(function () {
      addEvent('run', '演练已重置（Go 台账重置端点不可用，仅重置本地状态）。');
    });
    toast('演练已重置', 'ok');
  }

  function bootstrapHealthyPreview() {
    state.featureState = resolveLocalFeatures();
    try {
      runtime.executeScript(window.RFO_STUBS.SCRIPT_PRIMARY);
    } catch (err) {
      addEvent('fail', '初始脚本桩执行异常: ' + err.message);
    }
    renderFeatureMatrix();
    applyPreviewStates();
  }

  var scenarioBusy = false;
  function runScenario(name) {
    if (scenarioBusy) { toast('上一个演练场景仍在执行，请稍候'); return; }
    scenarioBusy = true;
    var done = function () { scenarioBusy = false; };
    if (name === 'all-four') {
      KINDS.forEach(function (k) { state.cfg.failed[k] = true; state.cfg.altFail[k] = false; });
      state.cfg.strategy = { script: 'alternative', style: 'placeholder', font: 'alternative', image: 'disable' };
      renderResourceMatrix();
      addEvent('run', '场景「四类资源全失败」：脚本→替代、样式→占位、字体→替代、图片→禁用。');
      runDegradation('scenario-all-four').then(done, done);
      return;
    }
    if (name === 'rollback') {
      state.cfg.failed.image = true;
      state.cfg.altFail.image = false;
      state.cfg.strategy.image = 'placeholder';
      renderResourceMatrix();
      addEvent('run', '场景「替代失败回滚」第 1 步：图片先选择静态占位并生效。');
      runDegradation('scenario-rollback-1').then(function () {
        return sleep(500);
      }).then(function () {
        state.cfg.strategy.image = 'alternative';
        state.cfg.altFail.image = true;
        renderResourceMatrix();
        addEvent('run', '场景第 2 步：图片改选替代资源并注入“替代也失败”，观察回滚。');
        return runDegradation('scenario-rollback-2');
      }).then(done, function (err) { addEvent('fail', '回滚场景异常: ' + err.message); done(); });
      return;
    }
    if (name === 'stale') {
      state.cfg.failed.script = true;
      state.cfg.altFail.script = false;
      state.cfg.strategy.script = 'alternative';
      renderResourceMatrix();
      addEvent('run', '场景「连续执行防过期」：立即连续触发两次执行，验证新任务身份覆盖旧身份。');
      runDegradation('scenario-stale-1');
      runDegradation('scenario-stale-2');
      setTimeout(done, 2600);
      return;
    }
    done();
  }
  function bindEvents() {
    els.runBtn.addEventListener('click', function () { runDegradation('run-button'); });
    els.recoverAllBtn.addEventListener('click', recoverAll);
    els.resetBtn.addEventListener('click', resetAll);
    $('#clearLogBtn').addEventListener('click', function () { els.eventLog.innerHTML = ''; });

    els.priorityList.addEventListener('click', function (e) {
      var up = e.target.closest ? e.target.closest('[data-pri-up]') : null;
      var down = e.target.closest ? e.target.closest('[data-pri-down]') : null;
      if (up) movePriority(up.getAttribute('data-pri-up'), -1);
      if (down) movePriority(down.getAttribute('data-pri-down'), 1);
    });

    els.resourceMatrix.addEventListener('change', function (e) {
      var t = e.target;
      if (t.matches && t.matches('[data-fail-toggle]')) {
        state.cfg.failed[t.getAttribute('data-fail-toggle')] = t.checked;
        renderResourceMatrix();
      } else if (t.matches && t.matches('[data-altfail-toggle]')) {
        state.cfg.altFail[t.getAttribute('data-altfail-toggle')] = t.checked;
      } else if (t.matches && t.matches('input[name^="strategy-"]')) {
        var kind = t.name.replace('strategy-', '');
        state.cfg.strategy[kind] = t.value;
      }
    });

    els.resourceMatrix.addEventListener('click', function (e) {
      var apply = e.target.closest ? e.target.closest('[data-card-apply]') : null;
      var rec = e.target.closest ? e.target.closest('[data-card-recover]') : null;
      if (apply) runDegradation('card-apply-' + apply.getAttribute('data-card-apply'));
      else if (rec) recoverKind(rec.getAttribute('data-card-recover'));
    });

    $$('[data-scenario]').forEach(function (btn) {
      btn.addEventListener('click', function () { runScenario(btn.getAttribute('data-scenario')); });
    });

    var stage = $('#previewStage');
    stage.addEventListener('click', function (e) {
      var themeBtn = e.target.closest ? e.target.closest('[data-feature="feat-theme-toggle"]') : null;
      if (themeBtn && !themeBtn.disabled) {
        var page = $('#pvPage');
        var warm = page.getAttribute('data-pv-theme') === 'warm';
        if (warm) page.removeAttribute('data-pv-theme'); else page.setAttribute('data-pv-theme', 'warm');
        addEvent('ok', '预览页主题切换：样式桩皮肤变量在主/暖变体间切换，布局与内容保持不变。');
        return;
      }
      var ig = e.target.closest ? e.target.closest('.pv-ig-item') : null;
      var igState = state.featureState['feat-interactive-gallery'];
      if (ig && !ig.classList.contains('pv-ig-placeholder') && igState &&
        igState.state !== 'disabled' && igState.state !== 'placeholder') {
        var grid = ig.parentNode;
        $$('.pv-ig-item', grid).forEach(function (i) { i.classList.remove('active'); });
        ig.classList.add('active');
      }
    });
  }

  function init() {
    cacheEls();
    bindEvents();
    updateNetBadge();
    addEvent('run', '编排器控制台已加载，正在连接 Go 测试端点…');
    Promise.all([api('/api/health'), api('/api/degradation/catalog')])
      .then(function (results) {
        var health = results[0];
        var cat = results[1];
        els.healthBadge.textContent = 'Go 端点在线 · ' + health.version;
        els.healthBadge.className = 'badge badge-ok';
        els.versionBadge.textContent = '响应版本 ' + cat.version + ' · ' + cat.responseVersion;
        state.catalog = cat;
        try {
          renderPriorityList();
          renderResourceMatrix();
          renderFeatureMatrix();
          bootstrapHealthyPreview();
          addEvent('ok', 'Go 目录已加载：' + cat.resources.length + ' 类资源、' + cat.features.length +
            ' 个功能；稳定顺序 ' + cat.order.join(' → ') + '；路径 ' + cat.strategies.join('/') + '。');
        } catch (renderErr) {
          addEvent('fail', '界面渲染异常: ' + renderErr.message);
        }
        return refreshRunHistory();
      })
      .catch(function (err) {
        els.healthBadge.textContent = 'Go 端点离线';
        els.healthBadge.className = 'badge badge-bad';
        els.versionBadge.textContent = '响应版本 —';
        addEvent('fail', '连接 Go 测试端点失败: ' + err.message);
        toast('无法连接 Go 测试端点，请先启动服务（go run .）', 'bad');
      });
  }

  window.RFOOrchestrator = {
    state: state,
    hub: hub,
    runtime: runtime,
    runDegradation: function () { return runDegradation('all'); },
    recomputePriorityOnly: recomputePriorityOnly
  };

  document.addEventListener('DOMContentLoaded', init);
})();
