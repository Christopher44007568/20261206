(function (global) {
  "use strict";
  const D = global.QueueDOM;
  const esc = D.escapeHtml;

  function bestSource(item) {
    return item.sources.find(function (source) { return source.id === item.bestSourceId; }) || item.sources[0] || {};
  }

  function buildRankMap(state) {
    const ranks = {};
    const active = state.active || [];
    const deferred = state.deferred || [];
    active.forEach(function (item, index) { ranks[item.id] = index + 1; });
    deferred.forEach(function (item, index) { ranks[item.id] = active.length + index + 1; });
    return ranks;
  }

  function renderStats(state) {
    const stats = [
      ["total", state.counts.total, "文案条目"],
      ["active", state.counts.active, "活动队列"],
      ["locked", state.counts.locked, "人工锁定"],
      ["deferred", state.counts.deferred, "延后中"],
      ["conflicts", state.counts.conflicts, "冲突信息"],
      ["recheck", state.counts.recheck, "待核对"],
      ["drafts", state.counts.drafts, "临时稿"],
      ["resources", state.counts.resources, "原资源"]
    ];
    return stats.map(function (entry) {
      return '<div class="stat"><strong>' + entry[1] + '</strong><span>' + entry[2] + '</span></div>';
    }).join("");
  }

  function renderResources(resources) {
    const host = document.getElementById("page-resources");
    if (!host) return;
    if (!resources || resources.length === 0) {
      host.innerHTML = '<div class="empty">暂无页面原文资源；清空队列不会删除这些资源。</div>';
      return;
    }
    host.innerHTML = resources.map(function (resource) {
      const deadline = resource.deadline ? D.formatDeadline(resource.deadline) : "无到期";
      return '<article class="resource-row">' +
        '<div class="resource-main"><div class="resource-text">' + esc(resource.text) + '</div>' +
        '<span class="hash">' + esc(resource.contentHash) + '</span></div>' +
        '<div class="resource-meta">' +
          '<span class="chip blue">' + esc(resource.pageTitle) + ' · ' + esc(resource.pagePath) + '</span>' +
          '<span class="chip">' + esc(resource.selector) + '</span>' +
          '<span class="chip">访问顺序 #' + resource.visitOrder + '</span>' +
          '<span class="chip">可见 ' + Math.round(resource.visibleRatio * 100) + '%</span>' +
          '<span class="chip">重要度 ' + resource.importance + '</span>' +
          '<span class="chip amber">' + esc(deadline) + '</span>' +
          '<span class="chip green">revision ' + resource.revision + '</span>' +
        '</div></article>';
    }).join("");
  }

  function factorBars(item, source) {
    const factors = [
      ["访问", item.score.visit, "访问顺序"],
      ["可见", item.score.visibility, "可见区域"],
      ["重要", item.score.importance, "内容重要度"],
      ["到期", item.score.deadline, "到期时间"]
    ];
    return '<div class="factor-bars">' + factors.map(function (factor) {
      const percent = Math.max(4, Math.round(factor[1] * 100));
      return '<div class="factor" title="' + factor[2] + ' ' + percent + '%">' +
        '<span>' + factor[0] + ' ' + percent + '</span>' +
        '<div class="factor-track"><div class="factor-fill" style="width:' + percent + '%"></div></div>' +
      '</div>';
    }).join("") + '</div>';
  }

  function conflictHtml(item) {
    if (!item.conflicts || item.conflicts.length === 0) return "";
    const drift = item.conflicts.some(function (c) { return c.type === "content_drift" && !c.resolved; });
    const shown = item.conflicts.slice(0, 3).map(function (conflict) {
      const suffix = conflict.resolved ? "（已核对：" + esc(conflict.resolution || "") + "）" : "";
      return "<li>" + esc(conflict.message) + suffix + "</li>";
    }).join("");
    const more = item.conflicts.length > 3 ? '<li>另有 ' + (item.conflicts.length - 3) + ' 条差异，点击“冲突详情”查看。</li>' : "";
    return '<div class="conflict-box ' + (drift ? "" : "warn") + '"><strong>保留的最高优先级与冲突信息（' + item.conflicts.length + '）</strong><ul>' + shown + more + '</ul></div>';
  }

  function sourceRows(item) {
    return item.sources.map(function (source) {
      const isBest = source.id === item.bestSourceId;
      return '<div class="source-row"><div>' +
        '<strong>' + esc(source.pageTitle) + '</strong> · <span class="source-path">' + esc(source.pagePath) + ' ' + esc(source.selector) + '</span>' +
        '<br><span class="hash">' + esc(source.id) + ' · ' + esc(source.contentHash) + ' · 访问#' + source.visitOrder + ' · 可见' + Math.round(source.visibleRatio * 100) + '%</span>' +
      '</div><span class="chip ' + (isBest ? "blue" : "") + '">' + (isBest ? "最高优先级来源" : "保留来源") + '</span></div>';
    }).join("");
  }

  function actionButtons(item, deferred) {
    const buttons = [];
    if (item.locked) {
      buttons.push('<button class="btn secondary small" type="button" data-action="unlock" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">解除锁定</button>');
    } else {
      buttons.push('<button class="btn small" type="button" data-action="lock" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">人工锁定</button>');
    }
    if (deferred) {
      buttons.push('<button class="btn secondary small" type="button" data-action="undefer" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">取消延后</button>');
    } else {
      buttons.push('<button class="btn secondary small" type="button" data-action="defer" data-days="1" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">延后1天</button>');
      buttons.push('<button class="btn secondary small" type="button" data-action="defer" data-days="3" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">延后3天</button>');
      buttons.push('<button class="btn secondary small" type="button" data-action="defer" data-days="7" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">延后7天</button>');
    }
    if (item.recheckRequired) {
      buttons.push('<button class="btn small" type="button" data-action="adopt" data-id="' + esc(item.id) + '" data-version="' + item.itemVersion + '">采用最新内容核对</button>');
    }
    buttons.push('<button class="btn ghost small" type="button" data-action="detail" data-id="' + esc(item.id) + '">冲突详情</button>');
    return buttons.join("");
  }

  function matchesFilter(item, filter, query) {
    const deferred = !!item.deferredUntil && new Date(item.deferredUntil).getTime() > Date.now();
    if (filter === "active" && deferred) return false;
    if (filter === "deferred" && !deferred) return false;
    if (filter === "locked" && !item.locked) return false;
    if (filter === "conflicts" && item.conflicts.length === 0 && !item.recheckRequired) return false;
    if (!query) return true;
    const haystack = [
      item.id, item.taskId, item.text, item.normalizedText, item.bestSourceId,
      item.sources.map(function (s) { return [s.pagePath, s.pageTitle, s.selector, s.id].join(" "); }).join(" ")
    ].join(" ").toLowerCase();
    return haystack.indexOf(query.toLowerCase()) !== -1;
  }

  function renderQueue(state, ui) {
    const host = document.getElementById("queue-list");
    const statsHost = document.getElementById("queue-stats");
    if (statsHost) statsHost.innerHTML = renderStats(state);
    if (!host) return;
    const ranks = buildRankMap(state);
    const active = state.active || [];
    const deferred = state.deferred || [];
    const all = active.concat(deferred);
    const items = all.filter(function (item) { return matchesFilter(item, ui.filter, ui.query); });
    if (items.length === 0) {
      host.innerHTML = '<div class="empty">当前筛选没有队列项。' +
        '<br><button class="btn secondary small" style="margin-top:12px" type="button" data-action="rescan">从页面资源重新扫描入队</button></div>';
      return;
    }
    host.innerHTML = items.map(function (item) {
      const source = bestSource(item);
      const deferred = !!item.deferredUntil && new Date(item.deferredUntil).getTime() > Date.now();
      const itemConflicts = item.conflicts || [];
      const hasConflict = itemConflicts.length > 0 || item.recheckRequired;
      const deadlineClass = item.score.deadline >= 0.9 ? "amber" : "";
      return '<article class="queue-card ' + (item.locked ? "locked " : "") + (deferred ? "deferred " : "") + (hasConflict ? "conflict" : "") + '">' +
        '<div class="queue-top">' +
          '<div class="rank">' + (ranks[item.id] || "—") + '</div>' +
          '<div class="queue-main">' +
            '<div class="queue-title-row"><div class="queue-text">' + esc(item.text) + '</div>' +
              '<div class="score-box"><div class="score-number">' + Number(item.score.score).toFixed(1) + '</div><div class="score-label">优先级 / 100</div></div>' +
            '</div>' +
            factorBars(item, source) +
            '<div class="queue-meta">' +
              '<span class="chip blue">原任务 ' + esc(item.taskId) + '</span>' +
              '<span class="chip">最佳来源 #' + esc(source.visitOrder || "—") + '</span>' +
              '<span class="chip">可见 ' + Math.round((source.visibleRatio || 0) * 100) + '%</span>' +
              '<span class="chip">重要度 ' + (source.importance || 0) + '</span>' +
              '<span class="chip ' + deadlineClass + '">' + esc(D.formatDeadline(source.deadline)) + '</span>' +
              '<span class="chip purple">同文来源 ' + item.sourceCount + '</span>' +
              (item.locked ? '<span class="chip blue">已人工锁定 #' + item.lockSequence + '</span>' : '') +
              (deferred ? '<span class="chip amber">延后至 ' + esc(D.formatTime(item.deferredUntil)) + '</span>' : '') +
              (item.recheckRequired ? '<span class="chip" style="background:var(--danger-soft);color:var(--danger)">待重新核对</span>' : '') +
            '</div>' +
            conflictHtml(Object.assign({}, item, { conflicts: itemConflicts })) +
            '<details class="source-details"><summary>查看 ' + item.sources.length + ' 个来源与完整指纹</summary>' + sourceRows(item) + '</details>' +
            '<div class="queue-actions">' + actionButtons(item, deferred) + '</div>' +
          '</div>' +
        '</div>' +
      '</article>';
    }).join("");
  }

  global.QueueRender = {
    renderStats: renderStats,
    renderResources: renderResources,
    renderQueue: renderQueue,
    bestSource: bestSource
  };
})(window);
