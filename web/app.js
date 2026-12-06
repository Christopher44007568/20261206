(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const round1 = (value) => Math.round((Number(value) || 0) * 10) / 10;

  const state = {
    report: null,
    direction: "ltr",
    family: "all",
    selected: new Set(),
    changes: [],
    records: { passes: [], failures: [] },
    recordBucket: "passes",
    sceneId: (window.LP_SCENES && window.LP_SCENES[0]?.id) || "profile",
    metrics: new Map(),
    measureToken: 0,
    currentJobId: null,
    jobTimer: null,
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function toast(message, kind = "info") {
    const el = $("#toast");
    el.textContent = message;
    el.className = `toast show ${kind}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      el.className = "toast";
    }, 3600);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`服务返回了无法解析的响应（HTTP ${response.status}）`);
    }
    if (!response.ok) {
      const fault = data?.error || { code: "http_error", message: `HTTP ${response.status}` };
      const error = new Error(fault.message || "请求失败");
      error.fault = fault;
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function rootValue() {
    return $("#root-input").value.trim() || "components";
  }

  async function scan({ silent = false } = {}) {
    const root = rootValue();
    $("#scan-stats").innerHTML = '<span class="stat-pill accent">正在扫描…</span>';
    try {
      const report = await api(`/api/scans?root=${encodeURIComponent(root)}`);
      state.report = report;
      state.selected.clear();
      renderScanStats();
      renderDiffList();
      renderSceneTabs();
      renderJobFaultOptions();
      await renderScenesAndMeasure();
      await loadChanges();
      await loadRecords();
      if (!silent) toast(`扫描完成：${report.summary.replacements} 条替换`, "success");
      return report;
    } catch (error) {
      state.report = null;
      $("#scan-stats").innerHTML = `<span class="stat-pill warn">扫描失败：${escapeHtml(error.message)}</span>`;
      $("#diff-list").innerHTML = `<div class="diff-empty">扫描失败：${escapeHtml(error.message)}</div>`;
      toast(error.message, "error");
      throw error;
    }
  }

  function renderScanStats() {
    const summary = state.report?.summary;
    if (!summary) {
      $("#scan-stats").innerHTML = '<span class="stat-pill">暂无扫描结果</span>';
      return;
    }
    $("#scan-stats").innerHTML = `
      <span class="stat-pill">文件 <strong>${summary.files}</strong></span>
      <span class="stat-pill accent">替换 <strong>${summary.replacements}</strong></span>
      <span class="stat-pill">起点 <strong>${summary.startMappings}</strong></span>
      <span class="stat-pill">终点 <strong>${summary.endMappings}</strong></span>
      <span class="stat-pill">border <strong>${summary.borderMappings}</strong></span>
      ${state.report.warnings.length ? `<span class="stat-pill warn">警告 ${state.report.warnings.length}</span>` : ""}`;
  }

  function familyOf(replacement) {
    if (replacement.family === "margin") return "margin";
    if (replacement.family === "padding") return "padding";
    if (replacement.family === "border" || replacement.family === "border-radius") return "border";
    return "other";
  }

  function filteredReplacements() {
    const all = state.report?.replacements || [];
    if (state.family === "all") return all;
    return all.filter((item) => familyOf(item) === state.family);
  }

  function metricBadge(replacement) {
    const metric = state.metrics.get(replacement.id);
    if (!metric) return '<span class="badge syntax">待测量</span>';
    const ltrDelta = Math.abs(metric.ltr?.relevantDelta ?? 0);
    const rtlDelta = Math.abs(metric.rtl?.relevantDelta ?? 0);
    if (ltrDelta <= 1 && rtlDelta <= 1) {
      return '<span class="badge geometry-zero">语法不同 · 双方向几何等价</span>';
    }
    if (rtlDelta > 1 && ltrDelta <= 1) {
      return `<span class="badge rtl-mirror">RTL 真实位移 ${round1(metric.rtl.relevantDelta)}px</span>`;
    }
    if (ltrDelta > 1 && rtlDelta <= 1) {
      return `<span class="badge geometry-change">LTR 布局位移 ${round1(metric.ltr.relevantDelta)}px</span>`;
    }
    return `<span class="badge geometry-change">LTR ${round1(metric.ltr.relevantDelta)} / RTL ${round1(metric.rtl.relevantDelta)}px</span>`;
  }

  function renderDiffList() {
    const list = $("#diff-list");
    const items = filteredReplacements();
    $("#selected-count").textContent = `已选 ${state.selected.size}`;
    if (!state.report) {
      list.innerHTML = '<div class="diff-empty">请先扫描本地组件样式。</div>';
      return;
    }
    if (!items.length) {
      list.innerHTML = '<div class="diff-empty">当前筛选下没有物理属性替换。</div>';
      return;
    }
    list.innerHTML = items.map((r) => {
      const checked = state.selected.has(r.id) ? "checked" : "";
      const selectedClass = state.selected.has(r.id) ? "selected" : "";
      const scene = sceneForFile(r.relativeFile);
      return `
      <article class="diff-card ${selectedClass}" data-id="${escapeHtml(r.id)}">
        <div class="diff-top">
          <input class="diff-check" type="checkbox" data-id="${escapeHtml(r.id)}" ${checked} aria-label="选择 ${escapeHtml(r.mappingRule)}">
          <div class="diff-title">
            <div class="diff-file">${escapeHtml(r.relativeFile)}:${r.line}</div>
            <div class="diff-selector">${escapeHtml(r.selector || "(root)")}</div>
          </div>
        </div>
        <div class="prop-flow">
          <span class="prop-old">${escapeHtml(r.property)}</span>
          <span class="arrow">→</span>
          <span class="prop-new">${escapeHtml(r.logicalProperty)}</span>
        </div>
        <div class="mono muted" style="font-size:10.8px;line-height:1.5">
          ${escapeHtml(r.originalDeclaration)}<br>
          <span style="color:var(--success)">${escapeHtml(r.migratedDeclaration)}</span>
        </div>
        <div class="badge-row">
          <span class="badge syntax">语法差异</span>
          ${metricBadge(r)}
          ${scene ? `<button type="button" class="btn small" data-view-scene="${escapeHtml(scene.id)}">查看实测</button>` : ""}
        </div>
      </article>`;
    }).join("");
  }

  async function importSelected() {
    const ids = Array.from(state.selected);
    const message = $("#import-message");
    if (!ids.length) {
      message.className = "message error";
      message.textContent = "请先勾选至少一条替换。";
      toast("请先选择替换", "error");
      return;
    }
    const button = $("#import-selected-btn");
    button.disabled = true;
    message.className = "message info";
    message.textContent = `正在原子导入 ${ids.length} 条替换…`;
    try {
      const operationId = `OP-UI-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const result = await api("/api/migrations/import", {
        method: "POST",
        body: JSON.stringify({ operationId, entry: "web", root: rootValue(), replacementIds: ids }),
      });
      state.report = result.nextScan || state.report;
      state.selected.clear();
      message.className = "message success";
      message.textContent = `导入成功：${result.appliedCount} 条替换写入 ${result.fileCount} 个文件；每条变更均可单独回退。`;
      toast(`已导入 ${result.appliedCount} 条替换`, "success");
      renderScanStats();
      renderDiffList();
      renderJobFaultOptions();
      await renderScenesAndMeasure();
      await loadChanges();
      await loadRecords();
    } catch (error) {
      message.className = "message error";
      message.textContent = `导入失败，未修改任何文件：${error.message}`;
      toast(error.message, "error");
      await loadRecords();
    } finally {
      button.disabled = false;
    }
  }

  async function resetDemo() {
    if (!window.confirm("将用内嵌样例覆盖 components 下的三个组件，并清空本页台账？")) return;
    try {
      await api("/api/demo/reset", { method: "POST" });
      state.selected.clear();
      state.metrics.clear();
      await scan({ silent: true });
      await loadChanges();
      toast("样例组件已恢复", "success");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function sceneForFile(relativeFile) {
    return (window.LP_SCENES || []).find((scene) =>
      scene.cssFile === relativeFile ||
      relativeFile.endsWith("/" + scene.cssFile) ||
      relativeFile.endsWith(scene.cssFile)
    ) || null;
  }

  function fileForScene(scene) {
    return (state.report?.files || []).find((file) =>
      file.Relative === scene.cssFile || file.relative === scene.cssFile ||
      file.relative.endsWith("/" + scene.cssFile) || file.relative.endsWith(scene.cssFile)
    ) || null;
  }

  function renderSceneTabs() {
    const tabs = $("#scene-tabs");
    if (!tabs) return;
    tabs.innerHTML = (window.LP_SCENES || []).map((scene) => `
      <button type="button" class="scene-tab ${scene.id === state.sceneId ? "active" : ""}"
              data-scene="${escapeHtml(scene.id)}" role="tab"
              aria-selected="${scene.id === state.sceneId}">${escapeHtml(scene.title)}</button>
    `).join("");
  }

  function mountShadow(host, file, variant, scene) {
    const css = variant === "after" ? (file?.migratedContent || "") : (file?.content || "");
    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { display:block; font-family: var(--sans, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif); color:#172033; }
        * { box-sizing: border-box; }
        .lp-scene-root { min-width: 0; }
      </style>
      <style>${css}</style>
      <div class="lp-scene-root">${scene.markup}</div>`;
    return shadow;
  }

  function renderVisibleScene() {
    const scene = (window.LP_SCENES || []).find((item) => item.id === state.sceneId) || window.LP_SCENES[0];
    const beforeHost = $("#before-host");
    const afterHost = $("#after-host");
    beforeHost.dataset.previewDir = state.direction;
    afterHost.dataset.previewDir = state.direction;
    $("#before-dir-label").textContent = `dir="${state.direction}"`;
    $("#after-dir-label").textContent = `dir="${state.direction}"`;
    if (!scene) {
      beforeHost.innerHTML = '<div class="diff-empty">没有可用场景。</div>';
      afterHost.innerHTML = "";
      return;
    }
    const file = fileForScene(scene);
    if (!file) {
      beforeHost.shadowRoot?.remove();
      afterHost.shadowRoot?.remove();
      beforeHost.innerHTML = `<div class="diff-empty">未找到 ${escapeHtml(scene.cssFile)}，请扫描包含样例组件的目录。</div>`;
      afterHost.innerHTML = "";
      return;
    }
    mountShadow(beforeHost, file, "before", scene);
    mountShadow(afterHost, file, "after", scene);
    $("#lab-direction-label").textContent =
      `当前预览方向：${state.direction.toUpperCase()}；切换后会重新测量所有相关组件。`;
  }

  function safeQueryAll(root, selector) {
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch {
      return [];
    }
  }

  function sideGeometry(element, host, direction) {
    const rect = element.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    const computed = getComputedStyle(element);
    const number = (value) => parseFloat(value) || 0;
    const marginLeft = number(computed.marginLeft);
    const marginRight = number(computed.marginRight);
    const borderLeft = number(computed.borderLeftWidth);
    const borderRight = number(computed.borderRightWidth);
    const paddingLeft = number(computed.paddingLeft);
    const paddingRight = number(computed.paddingRight);

    const geometry = {
      direction: computed.direction,
      borderStartDist: direction === "ltr" ? rect.left - hostRect.left : hostRect.right - rect.right,
      borderEndDist: direction === "ltr" ? hostRect.right - rect.right : rect.left - hostRect.left,
      marginStartDist: direction === "ltr"
        ? rect.left - marginLeft - hostRect.left
        : hostRect.right - (rect.right + marginRight),
      marginEndDist: direction === "ltr"
        ? hostRect.right - (rect.right + marginRight)
        : rect.left - marginLeft - hostRect.left,
      contentStartDist: direction === "ltr"
        ? rect.left + borderLeft + paddingLeft - hostRect.left
        : hostRect.right - (rect.right - borderRight - paddingRight),
      contentEndDist: direction === "ltr"
        ? hostRect.right - (rect.right - borderRight - paddingRight)
        : rect.left + borderLeft + paddingLeft - hostRect.left,
      textStartDist: 0,
    };
    try {
      const range = document.createRange();
      range.selectNodeContents(element);
      const textRect = range.getBoundingClientRect();
      if (textRect.width > 0) {
        geometry.textStartDist = direction === "ltr" ? textRect.left - hostRect.left : hostRect.right - textRect.right;
      } else {
        geometry.textStartDist = geometry.borderStartDist;
      }
    } catch {
      geometry.textStartDist = geometry.borderStartDist;
    }
    return geometry;
  }

  function relevantGeometryKey(replacement) {
    const end = replacement.axis === "inline-end";
    if (replacement.editKind === "value" && replacement.property === "text-align") return "textStartDist";
    if (replacement.family === "margin") return end ? "marginEndDist" : "marginStartDist";
    if (replacement.family === "padding") return end ? "contentEndDist" : "contentStartDist";
    if (replacement.family === "border" || replacement.family === "border-radius") {
      return end ? "contentEndDist" : "contentStartDist";
    }
    if (replacement.family === "position") return end ? "borderEndDist" : "borderStartDist";
    return end ? "borderEndDist" : "borderStartDist";
  }

  function measureReplacement(replacement, direction, beforeRoot, afterRoot, beforeHost, afterHost) {
    const beforeSelector = replacement.selector || ":scope > *";
    const afterSelector = replacement.selector || ":scope > *";
    const beforeElements = safeQueryAll(beforeRoot, beforeSelector);
    const afterElements = safeQueryAll(afterRoot, afterSelector);
    const pairCount = Math.min(beforeElements.length, afterElements.length);
    const key = relevantGeometryKey(replacement);
    let relevantDelta = 0;
    let beforeValue = 0;
    let afterValue = 0;
    const beforeReference = beforeRoot.querySelector("[data-scene-root]") || beforeHost;
    const afterReference = afterRoot.querySelector("[data-scene-root]") || afterHost;
    for (let index = 0; index < pairCount; index++) {
      const before = sideGeometry(beforeElements[index], beforeReference, direction);
      const after = sideGeometry(afterElements[index], afterReference, direction);
      beforeValue = before[key];
      afterValue = after[key];
      const delta = after[key] - before[key];
      if (Math.abs(delta) > Math.abs(relevantDelta)) relevantDelta = delta;
    }
    return {
      pairCount,
      key,
      beforeDistance: round1(beforeValue),
      afterDistance: round1(afterValue),
      relevantDelta: round1(relevantDelta),
    };
  }

  async function measureAllScenes() {
    const token = ++state.measureToken;
    state.metrics = new Map();
    let stage = $("#measure-stage");
    if (!stage) {
      stage = document.createElement("div");
      stage.id = "measure-stage";
      stage.setAttribute("aria-hidden", "true");
      stage.style.cssText = "position:fixed;left:-10000px;top:0;width:780px;visibility:hidden;pointer-events:none;";
      document.body.appendChild(stage);
    }
    stage.innerHTML = "";
    const measureBefore = document.createElement("div");
    measureBefore.className = "shadow-host";
    measureBefore.style.width = `${$("#before-host").clientWidth || 360}px`;
    const measureAfter = document.createElement("div");
    measureAfter.className = "shadow-host";
    measureAfter.style.width = `${$("#after-host").clientWidth || 360}px`;
    stage.append(measureBefore, measureAfter);

    for (const scene of window.LP_SCENES || []) {
      const file = fileForScene(scene);
      if (!file) continue;
      const beforeShadow = mountShadow(measureBefore, file, "before", scene);
      const afterShadow = mountShadow(measureAfter, file, "after", scene);
      const replacements = (state.report?.replacements || []).filter((r) => r.relativeFile === file.relative);
      for (const direction of ["ltr", "rtl"]) {
        measureBefore.dataset.previewDir = direction;
        measureAfter.dataset.previewDir = direction;
        await raf2();
        await sleep(45);
        for (const replacement of replacements) {
          const metric = measureReplacement(
            replacement, direction, beforeShadow, afterShadow, measureBefore, measureAfter
          );
          const bucket = state.metrics.get(replacement.id) || {};
          bucket[direction] = metric;
          state.metrics.set(replacement.id, bucket);
        }
      }
    }
    stage.remove();
    if (token === state.measureToken) {
      renderDiffList();
      renderMeasureTable();
      renderDirectionReadouts();
    }
  }

  async function renderScenesAndMeasure() {
    renderSceneTabs();
    renderVisibleScene();
    await raf2();
    await measureAllScenes();
  }

  function signedPx(value) {
    const number = Number(value) || 0;
    return `${number > 0 ? "+" : ""}${round1(number)}px`;
  }

  function metricCell(metric) {
    if (!metric) return '<td class="mono muted">测量中</td>';
    const value = metric.relevantDelta;
    const cls = Math.abs(value) <= 1 ? "ok" : "warn";
    return `<td class="mono ${cls}">${signedPx(value)}</td>`;
  }

  function renderMeasureTable() {
    const tbody = $("#measure-tbody");
    const scene = (window.LP_SCENES || []).find((item) => item.id === state.sceneId);
    const file = scene && fileForScene(scene);
    const rows = (state.report?.replacements || []).filter((r) => file && r.relativeFile === file.relative);
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-line">当前场景没有可测量替换。</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((r) => {
      const metric = state.metrics.get(r.id) || {};
      const ltr = metric.ltr;
      const rtl = metric.rtl;
      let conclusion = '<span class="badge syntax">语法替换</span>';
      if (ltr && rtl) {
        if (Math.abs(ltr.relevantDelta) <= 1 && Math.abs(rtl.relevantDelta) <= 1) {
          conclusion = '<span class="badge geometry-zero">真实布局等价</span>';
        } else if (Math.abs(rtl.relevantDelta) > 1 && Math.abs(ltr.relevantDelta) <= 1) {
          conclusion = '<span class="badge rtl-mirror">RTL 镜像变化</span>';
        } else {
          conclusion = '<span class="badge geometry-change">存在真实位移</span>';
        }
      }
      return `
      <tr data-measure-id="${escapeHtml(r.id)}">
        <td class="mono">${escapeHtml(r.property)}<br><span class="muted">→ ${escapeHtml(r.logicalProperty)}</span></td>
        <td class="mono">${escapeHtml(r.selector)}</td>
        ${metricCell(ltr)}
        ${metricCell(rtl)}
        <td>${conclusion}</td>
      </tr>`;
    }).join("");
  }

  function directionGuardHtml(shadow, direction) {
    const roles = $$('[data-role^="nickname"], [data-role="code"], [data-role="code-filename"]', shadow);
    const checks = roles.map((element) => {
      const computedDirection = getComputedStyle(element).direction;
      const ok = computedDirection === "ltr";
      const label = element.dataset.role || "direction";
      return `<div class="metric-row"><span>${escapeHtml(label)}</span><strong class="${ok ? "delta-zero" : "delta-pos"}">${escapeHtml(computedDirection)}${ok ? " ✓" : " ⚠"}</strong></div>`;
    }).join("");
    return `<div class="metric-row"><span>预览宿主</span><strong>${direction.toUpperCase()}</strong></div>${checks}`;
  }

  function renderDirectionReadouts() {
    const beforeShadow = $("#before-host").shadowRoot;
    const afterShadow = $("#after-host").shadowRoot;
    if (beforeShadow) $("#before-readout").innerHTML = directionGuardHtml(beforeShadow, state.direction);
    if (afterShadow) $("#after-readout").innerHTML = directionGuardHtml(afterShadow, state.direction);
  }

  async function loadChanges() {
    try {
      const data = await api("/api/migrations/changes");
      state.changes = data.changes || [];
      renderChanges();
    } catch (error) {
      $("#change-list").innerHTML = `<div class="empty-line">变更读取失败：${escapeHtml(error.message)}</div>`;
    }
  }

  function renderChanges() {
    const list = $("#change-list");
    if (!state.changes.length) {
      list.innerHTML = '<div class="empty-line">尚未导入替换。</div>';
      return;
    }
    list.innerHTML = state.changes.map((change) => `
      <article class="change-card ${change.status === "reverted" ? "reverted" : ""}">
        <div class="change-line">
          <code>${escapeHtml(change.relativeFile)}:${change.line} · ${escapeHtml(change.property)} → ${escapeHtml(change.logicalProperty)}</code>
          ${change.status === "applied"
            ? `<button type="button" class="btn small danger" data-revert="${escapeHtml(change.id)}">回退此替换</button>`
            : '<span class="badge reverted">已回退</span>'}
        </div>
        <div class="change-meta">${escapeHtml(change.selector || "")} · ${escapeHtml(change.id)} · ${escapeHtml(change.operationId)}</div>
        <code>${escapeHtml(change.originalDeclaration)}</code>
      </article>`).join("");
  }

  async function revertChange(changeId, button) {
    button.disabled = true;
    const operationId = `REV-UI-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const result = await api("/api/migrations/revert", {
        method: "POST",
        body: JSON.stringify({ operationId, entry: "web", changeId }),
      });
      toast(`已回退 ${result.change.relativeFile} 的一处替换，原属性已恢复`, "success");
      await scan({ silent: true });
      await loadChanges();
      await loadRecords();
    } catch (error) {
      button.disabled = false;
      toast(error.message, "error");
      await loadRecords();
    }
  }

  async function loadRecords() {
    try {
      state.records = await api("/api/migration-records");
      renderRecords();
    } catch (error) {
      $("#record-list").innerHTML = `<div class="empty-line">记录读取失败：${escapeHtml(error.message)}</div>`;
    }
  }

  function formatTime(value) {
    if (!value) return "";
    try { return new Date(value).toLocaleTimeString("zh-CN", { hour12: false }); } catch { return ""; }
  }

  function renderRecords() {
    $("#pass-count").textContent = state.records.passes?.length || 0;
    $("#fail-count").textContent = state.records.failures?.length || 0;
    const records = state.recordBucket === "passes" ? state.records.passes || [] : state.records.failures || [];
    const list = $("#record-list");
    if (!records.length) {
      list.innerHTML = `<div class="empty-line">${state.recordBucket === "passes" ? "暂无通过记录" : "暂无失败记录"}</div>`;
      return;
    }
    list.innerHTML = records.map((record) => `
      <article class="record-item ${record.outcome}">
        <div class="record-head">
          <span>${record.kind} · ${record.entry}</span>
          <span>${formatTime(record.at)}</span>
        </div>
        <div class="record-meta">${escapeHtml(record.recordId)} · ${escapeHtml(record.operationId)}${record.reused ? " · reused" : ""}</div>
        <div class="record-msg">${escapeHtml(record.summary || record.message || record.code || "操作完成")}</div>
        ${record.fault?.path ? `<div class="record-meta">faultPath: ${escapeHtml(record.fault.path)} / ${escapeHtml(record.fault.stage || "")}</div>` : ""}
      </article>`).join("");
  }

  function renderJobFaultOptions() {
    const select = $("#job-fault");
    if (!select) return;
    const current = select.value;
    const files = state.report?.files || [];
    select.innerHTML = `
      <option value="">无故障（正常完成）</option>
      <option value="scan">scan 阶段故障</option>
      <option value="analyze">analyze 阶段故障</option>
      <option value="commit">commit 阶段故障</option>
      ${files.map((file) => `<option value="${escapeHtml(file.relative)}">路径故障：${escapeHtml(file.relative)}</option>`).join("")}`;
    if (Array.from(select.options).some((option) => option.value === current)) select.value = current;
  }

  async function runParallel() {
    const button = $("#parallel-run-btn");
    const operationId = `PAR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const faultPath = $("#parallel-fault").value;
    const root = rootValue();
    const entries = ["web", "cli", "api"];
    button.disabled = true;
    $("#parallel-results").innerHTML = entries.map((entry) => `
      <div class="entry-result" id="parallel-${entry}">
        <div class="entry-head"><span>${entry.toUpperCase()} 入口</span><span class="muted">等待并发…</span></div>
      </div>`).join("");

    const outcomes = await Promise.allSettled(entries.map((entry) =>
      api(`/api/entries/${entry}/preview`, {
        method: "POST",
        body: JSON.stringify({ operationId, entry, root, faultPath, delayMs: 240 }),
      })
    ));

    outcomes.forEach((outcome, index) => {
      const entry = entries[index];
      const box = $(`#parallel-${entry}`);
      if (outcome.status === "fulfilled") {
        const env = outcome.value;
        box.className = `entry-result ${env.reused ? "reused" : ""}`;
        box.innerHTML = `
          <div class="entry-head"><span>${entry.toUpperCase()} 入口</span><span>${env.reused ? "复用同一操作结果" : "首次执行"}</span></div>
          <div class="record-meta">${escapeHtml(env.operationId)}</div>
          <div>${escapeHtml(env.report ? `扫描 ${env.report.summary.files} 文件 / ${env.report.summary.replacements} 替换` : "预览完成")}</div>`;
      } else {
        const fault = outcome.reason?.fault || { message: outcome.reason?.message || "并行请求失败" };
        box.className = "entry-result failed";
        box.innerHTML = `
          <div class="entry-head"><span>${entry.toUpperCase()} 入口</span><span>失败结果</span></div>
          <div>${escapeHtml(fault.message || "请求失败")}</div>
          <div class="record-meta">${escapeHtml(fault.code || "")}${fault.path ? ` · ${escapeHtml(fault.path)}` : ""}</div>`;
      }
    });
    await loadRecords();
    button.disabled = false;
    toast("三入口并行处理完成；请查看分桶记录", "success");
  }

  function renderJob(job) {
    const statusText = {
      queued: "排队中", running: "运行中", canceling: "取消中",
      succeeded: "已成功", failed: "失败（故障路径）", canceled: "已独立取消",
    }[job.status] || job.status;
    $("#job-status").innerHTML = `
      <div class="metric-row"><strong>${escapeHtml(job.id)}</strong><span>${escapeHtml(statusText)} · ${escapeHtml(job.stage)}</span></div>
      <div class="job-progress"><span style="width:${job.progress || 0}%"></span></div>
      ${job.fault ? `<div class="record-msg" style="color:var(--danger)">${escapeHtml(job.fault.message || job.fault.code)}</div>` : ""}`;
    $("#job-log").textContent = (job.logs || [])
      .map((log) => `[${formatTime(log.at)}] ${log.stage} · ${log.message}`).join("\n");
  }

  async function pollJob() {
    if (state.jobTimer) clearInterval(state.jobTimer);
    state.jobTimer = setInterval(async () => {
      if (!state.currentJobId) return;
      try {
        const job = await api(`/api/migrations/jobs/${encodeURIComponent(state.currentJobId)}`);
        renderJob(job);
        if (["succeeded", "failed", "canceled"].includes(job.status)) {
          clearInterval(state.jobTimer);
          state.jobTimer = null;
          $("#job-cancel-btn").disabled = true;
          if (job.status === "succeeded") await handleJobSuccess(job);
          await loadRecords();
        }
      } catch (error) {
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        $("#job-cancel-btn").disabled = true;
        $("#job-log").textContent = `任务轮询失败：${error.message}`;
      }
    }, 320);
  }

  async function startJob() {
    const mode = $("#job-mode").value;
    const faultPath = $("#job-fault").value;
    const replacementIds = Array.from(state.selected);
    if (mode === "import" && !replacementIds.length) {
      toast("导入任务请先在差异列表勾选替换", "error");
      return;
    }
    const button = $("#job-start-btn");
    button.disabled = true;
    try {
      const body = { mode, root: rootValue(), faultPath, stageDelayMs: 260 };
      if (mode === "import") body.replacementIds = replacementIds;
      const job = await api("/api/migrations/jobs", { method: "POST", body: JSON.stringify(body) });
      state.currentJobId = job.id;
      $("#job-cancel-btn").disabled = false;
      renderJob(job);
      pollJob();
      toast(`任务 ${job.id} 已启动`, "info");
    } catch (error) {
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function cancelJob() {
    if (!state.currentJobId) return;
    try {
      const job = await api(`/api/migrations/jobs/${encodeURIComponent(state.currentJobId)}/cancel`, { method: "POST" });
      renderJob(job);
      toast(`已请求取消任务 ${job.id}`, "info");
      await sleep(350);
      if (state.currentJobId) {
        const latest = await api(`/api/migrations/jobs/${encodeURIComponent(state.currentJobId)}`);
        renderJob(latest);
      }
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function handleJobSuccess(job) {
    $("#job-start-btn").disabled = false;
    if (job.mode === "preview" && job.report) {
      state.report = job.report;
      state.selected.clear();
      renderScanStats();
      renderDiffList();
      renderJobFaultOptions();
      await renderScenesAndMeasure();
    }
    if (job.mode === "import" && job.importResult) {
      state.report = job.importResult.nextScan || state.report;
      state.selected.clear();
      renderScanStats();
      renderDiffList();
      renderJobFaultOptions();
      await renderScenesAndMeasure();
      await loadChanges();
      toast(`任务导入完成：${job.importResult.appliedCount} 条`, "success");
    }
  }

  function bindEvents() {
    $("#rescan-btn").addEventListener("click", () => scan());
    $("#remeasure-btn").addEventListener("click", async () => {
      await renderScenesAndMeasure();
      toast(`已按 ${state.direction.toUpperCase()} 重新测量相关组件`, "success");
    });
    $$(".dir-btn").forEach((button) => {
      button.addEventListener("click", async () => {
        state.direction = button.dataset.dir;
        $$(".dir-btn").forEach((item) => {
          const active = item.dataset.dir === state.direction;
          item.classList.toggle("active", active);
          item.setAttribute("aria-pressed", String(active));
        });
        $("#before-host").dataset.previewDir = state.direction;
        $("#after-host").dataset.previewDir = state.direction;
        await renderScenesAndMeasure();
      });
    });
    $("#family-filters").addEventListener("click", (event) => {
      const chip = event.target.closest(".chip");
      if (!chip) return;
      state.family = chip.dataset.family;
      $$("#family-filters .chip").forEach((item) => item.classList.toggle("active", item === chip));
      renderDiffList();
    });
    $("#scene-tabs").addEventListener("click", async (event) => {
      const tab = event.target.closest("[data-scene]");
      if (!tab) return;
      state.sceneId = tab.dataset.scene;
      renderSceneTabs();
      await renderScenesAndMeasure();
    });
    $("#diff-list").addEventListener("change", (event) => {
      const checkbox = event.target.closest(".diff-check");
      if (!checkbox) return;
      const id = checkbox.dataset.id;
      if (checkbox.checked) state.selected.add(id);
      else state.selected.delete(id);
      checkbox.closest(".diff-card")?.classList.toggle("selected", checkbox.checked);
      $("#selected-count").textContent = `已选 ${state.selected.size}`;
    });
    $("#diff-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-view-scene]");
      if (!button) return;
      state.sceneId = button.dataset.viewScene;
      renderSceneTabs();
      renderScenesAndMeasure();
      $(".lab-panel").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("#select-all-btn").addEventListener("click", () => {
      const ids = filteredReplacements().map((item) => item.id);
      const allSelected = ids.length > 0 && ids.every((id) => state.selected.has(id));
      ids.forEach((id) => (allSelected ? state.selected.delete(id) : state.selected.add(id)));
      renderDiffList();
    });
    $("#import-selected-btn").addEventListener("click", importSelected);
    $("#reset-demo-btn").addEventListener("click", resetDemo);
    $("#root-input").addEventListener("keydown", (event) => {
      if (event.key === "Enter") scan();
    });
    $("#refresh-changes-btn").addEventListener("click", loadChanges);
    $("#refresh-records-btn").addEventListener("click", loadRecords);
    $$(".record-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.recordBucket = tab.dataset.bucket;
        $$(".record-tab").forEach((item) => item.classList.toggle("active", item === tab));
        renderRecords();
      });
    });
    $("#change-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-revert]");
      if (button) revertChange(button.dataset.revert, button);
    });
    $("#parallel-run-btn").addEventListener("click", runParallel);
    $("#job-start-btn").addEventListener("click", startJob);
    $("#job-cancel-btn").addEventListener("click", cancelJob);
  }

  async function init() {
    bindEvents();
    renderSceneTabs();
    renderJobFaultOptions();
    try {
      await scan({ silent: true });
    } catch (error) {
      console.error(error);
    }
  }

  init().catch((error) => {
    console.error("预览器初始化失败", error);
    toast(`初始化失败：${error.message}`, "error");
  });

  window.__LP_PREVIEWER = { state, measureAllScenes, renderScenesAndMeasure };
})();
