(function () {
  "use strict";
  const app = window.QueueApp;
  const API = window.QueueAPI;
  const D = window.QueueDOM;
  const R = window.QueueRender;
  const P = window.QueuePanels;

  function handleError(error) {
    console.error(error);
    if (error && error.status === 409) {
      D.toast("版本冲突：另一处改动已先提交，正在刷新最新队列顺序", "error");
      app.refresh().catch(function () {});
    } else {
      D.toast((error && error.message) || "操作失败", "error");
    }
  }

  async function refreshAfter(message) {
    await app.refresh();
    if (message) D.toast(message, "success");
  }

  function setDrillStatus(text) {
    const node = document.getElementById("drill-status");
    if (node) node.textContent = text;
  }

  function pollDrill(operationIds, button) {
    const timer = setInterval(async function () {
      try { await app.refresh(); } catch (_) {}
      const operations = await Promise.all(operationIds.map(function (id) {
        return API.getOperation(id).then(function (data) { return data.operation; }).catch(function () { return null; });
      }));
      setDrillStatus(operations.map(function (op) {
        return op ? op.id + "=" + op.status : "操作丢失";
      }).join(" / "));
      const terminal = operations.every(function (op) {
        return op && ["succeeded", "failed", "canceled"].indexOf(op.status) !== -1;
      });
      if (!terminal) return;
      clearInterval(timer);
      if (button) button.disabled = false;
      await app.refresh().catch(function () {});
      const failed = operations.find(function (op) { return op && op.status === "failed"; });
      if (failed) {
        D.toast("并发演练出现失败：" + failed.error, "error");
      } else {
        D.toast("A/B 两处改动均完成；查看历史期间在途操作未被打断", "success");
        setDrillStatus("演练完成：A 锁定与 B 延后均已写入，历史和操作记录已追加。");
      }
    }, 600);
  }

  async function runConcurrentDrill(button) {
    if (!app.state) await app.refresh();
    const state = app.state;
    const candidateA = state.active.find(function (item) { return !item.locked; }) || state.active[0];
    const candidateB = state.active.find(function (item) { return item.id !== candidateA.id && !item.locked; }) ||
      state.active[1] || state.deferred[0];
    if (!candidateA || !candidateB) {
      D.toast("队列条目不足，无法发起两处演练", "error");
      return;
    }
    button.disabled = true;
    setDrillStatus("正在发起 A/B 两个 1.2s 延迟操作，并打开历史抽屉…");
    const payloadA = {
      surfaceId: "surface-A-queue-board", actor: "A-队列操作面",
      action: "lock", itemId: candidateA.id, baseVersion: candidateA.itemVersion, delayMs: 1200
    };
    const payloadB = {
      surfaceId: "surface-B-history-collaboration", actor: "B-历史协作面",
      action: "defer", itemId: candidateB.id, days: 2, reason: "两处同时改动演练",
      baseVersion: candidateB.itemVersion, delayMs: 1200
    };
    try {
      const responses = await Promise.all([API.startOperation(payloadA), API.startOperation(payloadB)]);
      app.openHistory(true);
      pollDrill(responses.map(function (response) { return response.operation.id; }), button);
    } catch (error) {
      button.disabled = false;
      handleError(error);
    }
  }

  function showVersionSnapshot(version) {
    const root = document.getElementById("modal-root");
    const draftLines = version.drafts.map(function (draft) {
      return "<li><strong>" + D.escapeHtml(draft.taskId) + "</strong> v" + draft.version + "：" + D.escapeHtml(draft.text) + "</li>";
    }).join("");
    root.innerHTML = '<div class="modal"><div class="modal-backdrop" data-close-modal></div><div class="modal-panel">' +
      '<button class="icon-btn modal-close" type="button" data-close-modal aria-label="关闭">×</button>' +
      "<h2>" + D.escapeHtml(version.label) + "</h2>" +
      '<p class="hash"><code>' + D.escapeHtml(version.id) + "</code> · " + D.formatTime(version.createdAt) + " · 指纹 " + D.escapeHtml(version.stateHash) + "</p>" +
      "<p>" + version.itemCount + " 个队列条目，" + version.draftCount + " 份临时稿。</p>" +
      "<h3>该版本携带的临时稿</h3><ul>" + (draftLines || "<li>无</li>") + "</ul>" +
      '<div class="button-row" style="margin-top:14px"><button class="btn" type="button" data-action="restore-version" data-id="' + D.escapeHtml(version.id) + '">恢复此版本及临时稿</button></div>' +
    "</div></div>";
  }

  document.addEventListener("click", async function (event) {
    const closeModal = event.target.closest("[data-close-modal]");
    if (closeModal) { P.closeModal(); return; }
    const closeHistory = event.target.closest("[data-close-history]");
    if (closeHistory) { app.openHistory(false); return; }

    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    const itemId = button.dataset.id;

    try {
      if (action === "lock" || action === "unlock") {
        await API.mutate({
          action: action, itemId: itemId, actor: "web-ui", surfaceId: "queue-card",
          baseVersion: Number(button.dataset.version || 0)
        });
        await refreshAfter(action === "lock" ? "已人工锁定；该条目固定在锁定 lane，自动评分不再移动它" : "已解除锁定并恢复自动排序");
      } else if (action === "defer" || action === "undefer") {
        await API.mutate({
          action: action, itemId: itemId, actor: "web-ui", surfaceId: "queue-card",
          days: Number(button.dataset.days || 1), reason: "Web 手动延后",
          baseVersion: Number(button.dataset.version || 0)
        });
        await refreshAfter(action === "defer" ? "已延后；只改变队列顺序，页面正文不变" : "已取消延后并回到活动队列");
      } else if (action === "adopt") {
        await API.mutate({ action: "adopt_content", itemId: itemId, actor: "web-ui", baseVersion: Number(button.dataset.version || 0) });
        await refreshAfter("已按页面最新内容重新核对，冲突记录保留");
      } else if (action === "detail") {
        const item = app.findItem(itemId);
        if (item) P.showItemDetail(item);
      } else if (action === "save-draft") {
        const row = button.closest(".draft-row");
        const textarea = row ? row.querySelector("textarea") : null;
        const taskId = button.dataset.task || (textarea ? textarea.dataset.draftTask : "");
        await API.mutate({
          action: "save_draft", taskId: taskId, draftText: textarea ? textarea.value : "",
          actor: "web-ui", baseVersion: Number(button.dataset.base || 0)
        });
        await refreshAfter("临时稿已保存到排队模块；未写回页面资源");
      } else if (action === "rescan") {
        await API.mutate({ action: "rescan", actor: "web-ui" });
        await refreshAfter("已从页面原资源重新扫描并入队");
      } else if (action === "view-version") {
        const data = await API.versionDetail(button.dataset.id);
        showVersionSnapshot(data.version);
      } else if (action === "restore-version") {
        const versionId = button.dataset.id;
        if (!window.confirm("恢复旧版本会先创建当前安全快照，并把该版本中的临时稿随原任务一起恢复。是否继续？")) return;
        const data = await API.restore(versionId);
        P.closeModal();
        app.openHistory(true);
        await app.refresh();
        const restore = data.restore;
        D.toast("已恢复 " + restore.restoredVersionId + "；" + restore.drafts.length + " 份临时稿随 " + restore.restoredTasks.length + " 个原任务恢复", "success");
      } else if (action === "cancel-operation") {
        await API.cancelOperation(button.dataset.id);
        await app.refresh();
        D.toast("在途操作已取消");
      }
    } catch (error) {
      handleError(error);
    }
  });

  document.getElementById("search-input").addEventListener("input", function (event) {
    app.ui.query = event.target.value;
    R.renderQueue(app.state, app.ui);
  });
  document.getElementById("filter-select").addEventListener("change", function (event) {
    app.ui.filter = event.target.value;
    R.renderQueue(app.state, app.ui);
  });
  document.getElementById("btn-history").addEventListener("click", function () { app.openHistory(true); });
  document.getElementById("btn-close-history").addEventListener("click", function () { app.openHistory(false); });

  document.getElementById("btn-create-version").addEventListener("click", async function () {
    const label = window.prompt("请输入队列版本标签", "Web 手动快照");
    if (label === null) return;
    try {
      await API.createVersion(label.trim() || "Web 手动快照");
      await app.refresh();
      app.openHistory(true);
      D.toast("队列版本已保存，可在历史中恢复", "success");
    } catch (error) { handleError(error); }
  });

  document.getElementById("btn-clear").addEventListener("click", async function () {
    if (!window.confirm("清空队列会移除当前排队项和临时稿，并创建安全快照；页面原资源不会被删除。是否继续？")) return;
    try {
      const data = await API.clearQueue();
      const result = data.result.clear;
      await Promise.all([app.refresh(), app.loadResources()]);
      app.openHistory(true);
      D.toast("已清空 " + result.clearedItems + " 项；保留 " + result.retainedResources + " 个原资源；安全版本 " + result.safetyVersionId, "success");
    } catch (error) { handleError(error); }
  });

  document.getElementById("btn-simulate-page").addEventListener("click", async function (buttonEvent) {
    const button = buttonEvent.currentTarget;
    button.disabled = true;
    try {
      const page = await API.pageUpdate();
      const reconcile = await API.reconcile();
      await app.refresh();
      D.toast("页面已更新到 revision " + page.pageRevision + "；核对发现 " + reconcile.reconcile.changedItems + " 个待复核条目、" + reconcile.reconcile.newConflicts + " 条新冲突", "success");
    } catch (error) { handleError(error); } finally { button.disabled = false; }
  });

  document.getElementById("btn-reconcile").addEventListener("click", async function () {
    try {
      const data = await API.reconcile();
      await app.refresh();
      D.toast("核对完成：检查 " + data.reconcile.checkedSources + " 个来源，新增 " + data.reconcile.newConflicts + " 条冲突", "success");
    } catch (error) { handleError(error); }
  });

  document.getElementById("btn-load-versions").addEventListener("click", async function () {
    try { await app.loadStubCatalog(); D.toast("Go 桩版本目录已刷新", "success"); }
    catch (error) { handleError(error); }
  });

  function stubPayload(apiVersion) {
    return {
      apiVersion: apiVersion,
      sources: app.resources.map(function (resource) {
        return {
          text: resource.text,
          visitOrder: resource.visitOrder,
          visibleRatio: resource.visibleRatio,
          importance: resource.importance,
          deadline: resource.deadline || null
        };
      })
    };
  }

  document.getElementById("btn-stub-v1").addEventListener("click", async function () {
    try { P.renderStubOutput({ status: "调用中…" }); const data = await API.stubPlan(stubPayload("v1")); P.renderStubOutput(data); }
    catch (error) { handleError(error); }
  });
  document.getElementById("btn-stub-v2").addEventListener("click", async function () {
    try { P.renderStubOutput({ status: "调用中…" }); const data = await API.stubPlan(stubPayload("v2")); P.renderStubOutput(data); }
    catch (error) { handleError(error); }
  });
  document.getElementById("btn-concurrent-drill").addEventListener("click", function (event) {
    runConcurrentDrill(event.currentTarget);
  });

  app.refreshAll().then(function () {
    app.setConnection(true, "Go 桩已连接");
  }).catch(function (error) {
    app.setConnection(false, "Go 桩未连接");
    D.toast("无法连接 Go 接口桩：" + error.message + "。请在仓库根目录运行 go run .", "error");
  });
})();
