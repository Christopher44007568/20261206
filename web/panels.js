(function (global) {
  "use strict";
  const D = global.QueueDOM;
  const esc = D.escapeHtml;

  const actionLabels = {
    queue_seeded: "初始化队列",
    item_locked: "人工锁定",
    item_unlocked: "解除锁定",
    item_deferred: "延后条目",
    item_undeferred: "取消延后",
    draft_created: "创建临时稿",
    draft_updated: "更新临时稿",
    content_reconciled: "重新核对内容",
    content_rechecked: "采用页面最新内容",
    queue_cleared: "清空队列",
    queue_rescan: "重新扫描资源",
    version_snapshot: "保存版本",
    queue_restore: "恢复旧版本",
    page_updated: "外部页面更新",
    defer_wake: "延后到期自动归队",
    lock: "锁定",
    unlock: "解锁",
    defer: "延后",
    undefer: "取消延后",
    save_draft: "保存临时稿",
    reconcile: "核对内容",
    adopt_content: "采用最新内容",
    clear: "清空队列",
    rescan: "重新扫描"
  };

  function actionLabel(action) { return actionLabels[action] || action; }

  function renderDrafts(state) {
    const host = document.getElementById("draft-list");
    if (!host) return;
    if (!state.drafts || state.drafts.length === 0) {
      host.innerHTML = '<div class="empty">当前没有临时稿。旧版本快照中保留的临时稿会在恢复时跟随原任务返回。</div>';
      return;
    }
    host.innerHTML = state.drafts.map(function (draft) {
      return '<article class="draft-row">' +
        '<div class="draft-head"><div><div class="draft-task">' + esc(draft.taskId) + '</div>' +
        '<div class="hash">' + esc(draft.id) + ' · 队列条目 ' + esc(draft.itemId) + ' · 草稿 v' + draft.version + ' · ' + D.formatTime(draft.updatedAt) + '</div></div>' +
        '<span class="chip purple">队列侧临时稿</span></div>' +
        '<p class="draft-text">' + esc(draft.text) + '</p>' +
        '<div class="draft-editor">' +
          '<textarea data-draft-task="' + esc(draft.taskId) + '" data-draft-base="' + draft.version + '" aria-label="' + esc(draft.taskId) + ' 临时稿">' + esc(draft.text) + '</textarea>' +
          '<div class="button-row"><button class="btn small" type="button" data-action="save-draft" data-task="' + esc(draft.taskId) + '" data-base="' + draft.version + '">保存临时稿</button>' +
          '<span class="hash">不会写回页面正文</span></div>' +
        '</div></article>';
    }).join("");
  }

  function renderVersions(state) {
    const host = document.getElementById("version-list");
    if (!host) return;
    host.innerHTML = state.versions.map(function (version) {
      return '<div class="version-row ' + (version.current ? "current" : "") + '">' +
        '<h4><span>' + esc(version.label) + '</span><span class="chip ' + (version.kind === "seed" ? "purple" : version.kind === "safety" ? "amber" : "blue") + '">' + esc(version.kind) + '</span></h4>' +
        '<p><code>' + esc(version.id) + '</code> · ' + D.formatTime(version.createdAt) + '</p>' +
        '<p>' + version.itemCount + ' 个队列条目 · ' + version.draftCount + ' 份临时稿 · 指纹 ' + esc(version.stateHash) + (version.current ? " · 最新快照" : "") + '</p>' +
        '<div class="button-row" style="margin-top:8px">' +
          '<button class="btn secondary small" type="button" data-action="view-version" data-id="' + esc(version.id) + '">查看快照</button>' +
          '<button class="btn small" type="button" data-action="restore-version" data-id="' + esc(version.id) + '">恢复此版本</button>' +
        '</div></div>';
    }).join("");
  }

  function renderHistory(state) {
    const host = document.getElementById("history-list");
    if (!host) return;
    const history = state.history.slice().reverse();
    host.innerHTML = history.map(function (entry) {
      return '<div class="history-row">' +
        '<p><span class="action">#' + entry.sequence + ' ' + esc(actionLabel(entry.action)) + '</span> · ' + esc(entry.actor) + ' · ' + D.formatTime(entry.at) + '</p>' +
        '<p>' + esc(entry.summary) + '</p>' +
        (entry.itemId ? '<p class="hash">item=' + esc(entry.itemId) + (entry.taskId ? ' task=' + esc(entry.taskId) : "") + '</p>' : "") +
        (entry.versionId ? '<p class="hash">version=' + esc(entry.versionId) + '</p>' : "") +
      '</div>';
    }).join("");

    const opHost = document.getElementById("operation-list");
    if (opHost) {
      const operations = state.operations.slice(0, 10);
      opHost.innerHTML = operations.length === 0 ? '<div class="history-row"><p>暂无异步操作。</p></div>' : operations.map(function (op) {
        const canCancel = op.status === "pending";
        return '<div class="operation-row">' +
          '<p><span class="operation-status ' + esc(op.status) + '">' + esc(op.status) + '</span> · ' + esc(actionLabel(op.request.action)) + ' · ' + esc(op.id) + '</p>' +
          '<p>表面：' + esc(op.request.surfaceId || op.request.actor || "web") + (op.request.itemId ? ' · 条目 ' + esc(op.request.itemId) : "") + (op.request.delayMs ? ' · 延迟 ' + op.request.delayMs + 'ms' : "") + '</p>' +
          (op.error ? '<p style="color:var(--danger)">' + esc(op.error) + '</p>' : "") +
          (canCancel ? '<div class="button-row" style="margin-top:6px"><button class="btn danger small" type="button" data-action="cancel-operation" data-id="' + esc(op.id) + '">取消在途操作</button></div>' : "") +
        '</div>';
      }).join("");
    }
  }

  function renderStubVersions(catalog) {
    const host = document.getElementById("stub-versions");
    if (!host || !catalog) return;
    host.innerHTML = catalog.map(function (version) {
      return '<div class="version-card ' + (version.current ? "current" : "") + '">' +
        '<h3>' + esc(version.apiVersion) + ' ' + (version.current ? '<span class="chip green">当前</span>' : '<span class="chip">旧版</span>') + '</h3>' +
        '<p><code>' + esc(version.responseVersion) + '</code></p>' +
        '<p>' + esc(version.description) + '</p>' +
        '<p class="hash">' + esc(version.resultScheme) + '</p>' +
      '</div>';
    }).join("");
  }

  function renderStubOutput(data) {
    const host = document.getElementById("stub-output");
    if (host) host.textContent = JSON.stringify(data, null, 2);
  }

  function showItemDetail(item) {
    const root = document.getElementById("modal-root");
    if (!root) return;
    const conflicts = (item.conflicts || []).map(function (conflict) {
      const values = (conflict.values || []).map(function (value) {
        return "<li>" + esc(value.sourceId) + "：" + esc(value.value) + "</li>";
      }).join("");
      return '<div class="history-row"><p><strong>' + esc(conflict.type) + (conflict.field ? " / " + esc(conflict.field) : "") + '</strong> ' +
        (conflict.resolved ? '<span class="chip green">已核对</span>' : '<span class="chip amber">待处理</span>') + '</p>' +
        '<p>' + esc(conflict.message) + '</p><ul>' + values + '</ul></div>';
    }).join("");
    const sources = item.sources.map(function (source) {
      return '<div class="history-row"><p><strong>' + esc(source.pageTitle) + '</strong> <code>' + esc(source.pagePath) + '</code> ' + esc(source.selector) + '</p>' +
        '<p>原文：' + esc(source.Text || source.text) + '</p>' +
        '<p class="hash">' + esc(source.id) + ' · ' + esc(source.contentHash) + ' · visit=' + source.visitOrder + ' · visible=' + source.visibleRatio + ' · importance=' + source.importance + '</p></div>';
    }).join("");
    root.innerHTML = '<div class="modal"><div class="modal-backdrop" data-close-modal></div><div class="modal-panel">' +
      '<button class="icon-btn modal-close" type="button" data-close-modal aria-label="关闭">×</button>' +
      '<h2>' + esc(item.text) + '</h2>' +
      '<p class="hash">条目 ' + esc(item.id) + ' · 任务 ' + esc(item.taskId) + ' · 最佳来源 ' + esc(item.bestSourceId) + ' · 优先级 ' + Number(item.score.score).toFixed(2) + '</p>' +
      '<h3>冲突与差异（保留不覆盖）</h3>' + (conflicts || '<p class="muted">无冲突。</p>') +
      '<h3 style="margin-top:16px">全部来源</h3>' + sources +
    '</div></div>';
  }

  function closeModal() {
    const root = document.getElementById("modal-root");
    if (root) root.innerHTML = "";
  }

  global.QueuePanels = {
    renderDrafts: renderDrafts,
    renderVersions: renderVersions,
    renderHistory: renderHistory,
    renderStubVersions: renderStubVersions,
    renderStubOutput: renderStubOutput,
    showItemDetail: showItemDetail,
    closeModal: closeModal,
    actionLabel: actionLabel
  };
})(window);
