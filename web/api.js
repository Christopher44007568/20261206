(function () {
  "use strict";

  async function request(path, options) {
    const response = await fetch(path, Object.assign({
      headers: { "Content-Type": "application/json" }
    }, options || {}));
    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.error) || ("HTTP " + response.status));
      error.status = response.status;
      error.code = data && data.code;
      error.data = data;
      throw error;
    }
    return data;
  }

  window.QueueAPI = {
    state: function (apiVersion) {
      return request("/api/queue/state?api_version=" + encodeURIComponent(apiVersion || "v2"));
    },
    resources: function () { return request("/api/queue/resources"); },
    versions: function () { return request("/api/queue/versions"); },
    versionDetail: function (versionId) {
      return request("/api/queue/versions/" + encodeURIComponent(versionId));
    },
    history: function () { return request("/api/queue/history"); },
    createVersion: function (label) {
      return request("/api/queue/versions", {
        method: "POST",
        body: JSON.stringify({ label: label || "Web 手动快照", actor: "web-ui" })
      });
    },
    restore: function (versionId) {
      return request("/api/queue/versions/" + encodeURIComponent(versionId) + "/restore", {
        method: "POST",
        body: JSON.stringify({ actor: "web-ui" })
      });
    },
    mutate: function (payload) {
      return request("/api/queue/mutations", { method: "POST", body: JSON.stringify(payload) });
    },
    startOperation: function (payload) {
      return request("/api/queue/operations", { method: "POST", body: JSON.stringify(payload) });
    },
    getOperation: function (operationId) {
      return request("/api/queue/operations/" + encodeURIComponent(operationId));
    },
    cancelOperation: function (operationId) {
      return request("/api/queue/operations/" + encodeURIComponent(operationId) + "/cancel", {
        method: "POST",
        body: JSON.stringify({})
      });
    },
    reconcile: function () { return request("/api/queue/reconcile", { method: "POST" }); },
    clearQueue: function () { return request("/api/queue/clear", { method: "POST" }); },
    rescan: function () { return request("/api/queue/rescan", { method: "POST" }); },
    pageUpdate: function () { return request("/api/page/update", { method: "POST" }); },
    stubVersions: function () { return request("/api/stub/versions"); },
    stubPlan: function (payload) {
      return request("/api/stub/plan", { method: "POST", body: JSON.stringify(payload) });
    }
  };
})();
