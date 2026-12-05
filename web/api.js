(function () {
  'use strict';

  const UI = {
    $: (selector, root = document) => root.querySelector(selector),
    $$: (selector, root = document) => Array.from(root.querySelectorAll(selector)),
    escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[ch]));
    },
    display(value, fallback = '—') {
      const text = String(value ?? '').trim();
      return text === '' ? fallback : text;
    },
    fmtTime(value) {
      if (!value) return '—';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString('zh-CN', { hour12: false });
    },
    toast(message, type = 'info', duration = 4200) {
      const toast = document.getElementById('toast');
      if (!toast) return;
      toast.textContent = message;
      toast.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
      toast.hidden = false;
      clearTimeout(UI._toastTimer);
      UI._toastTimer = setTimeout(() => { toast.hidden = true; }, duration);
    },
    setButtonLoading(button, loading, loadingText) {
      if (!button) return;
      if (loading) {
        button.dataset.originalText = button.textContent;
        button.disabled = true;
        button.innerHTML = `<span class="spinner"></span>${UI.escapeHtml(loadingText || '处理中…')}`;
      } else {
        button.disabled = false;
        if (button.dataset.originalText) button.textContent = button.dataset.originalText;
      }
    },
    formatSize(n) {
      const value = Number(n || 0);
      if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
      if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
      return `${value} B`;
    },
  };

  async function request(method, path, body, signal) {
    const options = { method, headers: {}, signal };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json; charset=utf-8';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { raw }; }
    }
    if (!response.ok) {
      const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  const Api = {
    request,
    health: () => request('GET', '/api/health'),
    loadForm: () => request('GET', '/api/form/state'),
    inventory: (state) => request('POST', '/api/form/inventory', { state }),
    validate: (state) => request('POST', '/api/form/validate', { state }),
    createSnapshot: (state) => request('POST', '/api/reset/snapshots', { state, reason: 'user-confirmed' }),
    listSnapshots: () => request('GET', '/api/reset/snapshots'),
    executeReset: (snapshotId, injectFailure) =>
      request('POST', '/api/reset/execute', { snapshotId, injectFailure }),
    undoReset: (snapshotId) => request('POST', '/api/reset/undo', { snapshotId }),
    simulatorInstance: (requestId) =>
      request('GET', `/api/simulator/instance?requestId=${encodeURIComponent(requestId || '')}&feature=${encodeURIComponent('表单重置撤销保护')}`),
    concurrentCheck: (count) => request('POST', '/api/simulator/concurrent-check', { count }),
    reworkState: () => request('GET', '/api/rework/objects/FORM-RESET-0058'),
    restoreCheckpoint: (checkpointId) =>
      request('POST', `/api/rework/objects/FORM-RESET-0058/checkpoints/${encodeURIComponent(checkpointId)}/restore`, {}),
    confirmSelection: (key, value) =>
      request('POST', `/api/rework/objects/FORM-RESET-0058/selections/${encodeURIComponent(key)}/confirm`, { value, surfaceId: 'selection-list' }),
    reworkEdit: (payload, signal) =>
      request('POST', '/api/rework/objects/FORM-RESET-0058/edits', payload, signal),
    cancelOperation: (operationId) =>
      request('POST', `/api/rework/operations/${encodeURIComponent(operationId)}/cancel`, {}),
    cancelPending: () =>
      request('POST', '/api/rework/objects/FORM-RESET-0058/cancel-pending', {}),
  };

  window.AppUI = UI;
  window.Api = Api;
})();
