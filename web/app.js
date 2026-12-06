(function () {
  "use strict";
  const API = window.QueueAPI;
  const D = window.QueueDOM;
  const R = window.QueueRender;
  const P = window.QueuePanels;

  const app = {
    state: null,
    resources: [],
    stubCatalog: null,
    ui: { query: "", filter: "active" },
    historyOpen: false
  };
  window.QueueApp = app;

  function setConnection(ok, message) {
    const badge = document.getElementById("connection-badge");
    if (!badge) return;
    badge.textContent = message || (ok ? "Go 桩已连接" : "连接失败");
    badge.className = "badge " + (ok ? "ok" : "warn");
  }

  function updateBadges(state) {
    const apiBadge = document.getElementById("api-version-badge");
    const responseBadge = document.getElementById("response-version-badge");
    const resultBadge = document.getElementById("result-version-badge");
    if (apiBadge) apiBadge.textContent = "API " + state.apiVersion + " · 状态 v" + state.stateVersion;
    if (responseBadge) {
      responseBadge.textContent = "响应版本 " + state.responseVersion;
      responseBadge.title = "所有队列状态响应均标明契约版本";
    }
    if (resultBadge) {
      resultBadge.textContent = state.resultVersion;
      resultBadge.title = "结果版本包含 API 版本、状态版本和状态指纹";
    }
    const meta = document.getElementById("page-meta");
    if (meta) {
      meta.textContent = "当前页面 revision " + state.pageRevision + " · " + state.counts.resources +
        " 个只读原文资源；队列排序、锁定、延后和草稿都不会改写正文。";
    }
  }

  async function refresh() {
    const state = await API.state("v2");
    app.state = state;
    updateBadges(state);
    R.renderQueue(state, app.ui);
    P.renderDrafts(state);
    P.renderVersions(state);
    P.renderHistory(state);
    setConnection(true);
    return state;
  }

  async function loadResources() {
    const data = await API.resources();
    app.resources = data.resources || [];
    R.renderResources(app.resources);
    return app.resources;
  }

  async function loadStubCatalog() {
    const data = await API.stubVersions();
    app.stubCatalog = data.versions || [];
    P.renderStubVersions(app.stubCatalog);
    return app.stubCatalog;
  }

  async function refreshAll() {
    await Promise.all([refresh(), loadResources(), loadStubCatalog()]);
  }

  function findItem(itemId) {
    if (!app.state) return null;
    return app.state.items.find(function (item) { return item.id === itemId; }) || null;
  }

  function openHistory(open) {
    app.historyOpen = !!open;
    const drawer = document.getElementById("history-drawer");
    if (!drawer) return;
    drawer.classList.toggle("open", app.historyOpen);
    drawer.setAttribute("aria-hidden", app.historyOpen ? "false" : "true");
    if (app.historyOpen && app.state) {
      P.renderVersions(app.state);
      P.renderHistory(app.state);
    }
  }

  app.refresh = refresh;
  app.loadResources = loadResources;
  app.loadStubCatalog = loadStubCatalog;
  app.refreshAll = refreshAll;
  app.findItem = findItem;
  app.openHistory = openHistory;
  app.setConnection = setConnection;
})();
