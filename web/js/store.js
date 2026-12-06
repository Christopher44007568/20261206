// 客户端草稿状态与通用 DOM 工具。草稿只存用户未提交内容，
// 远端结果与编排裁决永远不会直接改写 values 中的字段值。
window.UI = (() => {
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('data-')) node.setAttribute(k, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
    }
    for (const child of [].concat(children)) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  let toastTimer = null;
  function toast(message, kind = '') {
    const box = document.getElementById('toast');
    if (!box) return;
    box.textContent = message;
    box.className = 'toast' + (kind ? ' toast-' + kind : '');
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
  }

  const KIND_LABEL = {
    visibility: '条件显隐',
    required: '条件必填',
    compute: '计算值',
    jump: '步骤跳转',
  };
  const STATUS_LABEL = {
    ok: 'ok · 成功',
    missing_prerequisite: 'missing_prerequisite · 缺少前置项',
    no_data: 'no_data · 无数据',
    stale: 'stale · 迟到结果已丢弃',
    error: 'error · 服务错误',
    waiting: 'waiting · 等待选择业务对象',
    loading: 'loading · 请求中',
    idle: 'idle · 未请求',
  };

  return { esc, el, toast, KIND_LABEL, STATUS_LABEL };
})();

window.Store = {
  schema: null,
  initialValues: {},
  values: {},
  currentStep: 'step_base',
  evaluation: null,
  persistKey: 'fieldorch.ui.draft.v1',

  init(schema, initialValues) {
    this.schema = schema;
    this.initialValues = initialValues || {};
    const persisted = this.readPersisted();
    this.values = persisted && typeof persisted === 'object' ? { ...initialValues, ...persisted } : { ...initialValues };
    if (!this.step(schema.steps[0]?.id)) this.currentStep = schema.steps[0]?.id || '';
  },

  readPersisted() {
    try {
      const raw = localStorage.getItem(this.persistKey);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },

  persist() {
    try { localStorage.setItem(this.persistKey, JSON.stringify(this.values)); } catch { /* 隐私模式等忽略 */ }
  },

  setValue(id, value) {
    if (value === '' || value === null || value === undefined) {
      delete this.values[id];
    } else {
      this.values[id] = value;
    }
    this.persist();
  },

  replaceValues(values) {
    this.values = { ...(values || {}) };
    this.persist();
  },

  clearPersisted() {
    try { localStorage.removeItem(this.persistKey); } catch { /* ignore */ }
  },

  field(id) { return this.schema?.fields.find((f) => f.id === id) || null; },
  step(id) { return this.schema?.steps.find((s) => s.id === id) || null; },
  rule(id) { return this.schema?.rules.find((r) => r.id === id) || null; },

  orderedSteps() {
    return [...(this.schema?.steps || [])].sort((a, b) => a.order - b.order);
  },
  fieldsOfStep(stepId) {
    return (this.schema?.fields || []).filter((f) => f.stepId === stepId);
  },
};
