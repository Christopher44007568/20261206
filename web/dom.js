(function (global) {
  "use strict";

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return {
        "&": "&amp;", "<": "&lt;", ">": "&gt;",
        '"': "&quot;", "'": "&#39;"
      }[char];
    });
  }

  function createElement(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  function formatTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString("zh-CN", { hour12: false });
  }

  function formatDeadline(value) {
    if (!value) return "无到期时间";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const diffMs = date.getTime() - Date.now();
    const days = diffMs / 86400000;
    let urgency;
    if (diffMs < 0) urgency = "已逾期 " + Math.abs(days).toFixed(1) + " 天";
    else if (days < 1) urgency = Math.max(1, Math.round(diffMs / 3600000)) + " 小时后到期";
    else urgency = days.toFixed(1) + " 天后到期";
    return date.toLocaleDateString("zh-CN") + " · " + urgency;
  }

  let toastTimer = null;
  function toast(message, type) {
    const node = document.getElementById("toast");
    if (!node) return;
    node.textContent = message;
    node.className = "toast show " + (type || "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.className = "toast " + (type || "");
    }, 4200);
  }

  global.QueueDOM = {
    escapeHtml: escapeHtml,
    createElement: createElement,
    formatTime: formatTime,
    formatDeadline: formatDeadline,
    toast: toast
  };
})(window);
