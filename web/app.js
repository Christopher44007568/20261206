(() => {
  "use strict";

  const state = {
    bootstrap: null,
    objects: [],
    groups: [],
    branches: [],
    selectedObjectId: "",
    conditions: { scope: "realtime", window: "24h", warehouse: "current" },
    clientVersion: 0,
    serverVersion: 0,
    generation: 4,
    active: null,
    history: [],
    eventsById: new Map(),
    reasons: [],
    unresolvedCount: 0,
    reasonFilter: "unresolved",
    duplicateRequestIds: [],
    versionState: null,
    reconcileState: null,
    cancelTarget: null,
    hiddenAt: 0,
    hiddenInFlight: [],
    lastRestoreAt: 0,
    requestIds: new Map(),
    attemptIds: new Map(),
    locatedTraceId: "",
    locatedEventId: "",
    toastSeq: 0,
    initializing: true,
  };

  const $ = (id) => document.getElementById(id);
  const branchOrder = ["snapshot", "cancel", "lineage", "acceptance"];
  const triggerIcons = {
    "object-switch": "切",
    "condition-change": "条",
    "manual-refresh": "刷",
    "resume-recheck": "复",
    "locate-source": "定",
    "initial": "启",
  };

  function api(path, options = {}) {
    return fetch(path, {
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    }).then(async (response) => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `HTTP ${response.status}`);
      }
      return payload;
    });
  }

  function identityKey(identity) {
    return [identity.traceId, identity.requestId, identity.attemptId, identity.branch].join("|");
  }

  function identityShort(identity) {
    return `${identity.requestId} · ${identity.attemptId}`;
  }

  function randomId(prefix = "") {
    const bytes = new Uint8Array(5);
    crypto.getRandomValues(bytes);
    return prefix + Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  }

  function stableHash(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function formatClock(value) {
    if (!value) return "—";
    const date = new Date(value);
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  }

  function formatShortTime(value) {
    if (!value) return "—";
    return new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function ago(value) {
    if (!value) return "刚刚";
    const seconds = Math.max(1, Math.round((Date.now() - new Date(value).getTime()) / 1000));
    if (seconds < 60) return `${seconds}s 前`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m 前`;
    return `${Math.round(minutes / 60)}h 前`;
  }

  function objectById(id) {
    return state.objects.find((item) => item.id === id);
  }

  function conditionOption(groupKey, value) {
    const group = state.groups.find((item) => item.key === groupKey);
    return group?.options.find((item) => item.value === value);
  }

  function conditionLabel(conditions = state.conditions) {
    return [
      conditionOption("scope", conditions.scope)?.label || conditions.scope,
      conditionOption("window", conditions.window)?.label || conditions.window,
      conditionOption("warehouse", conditions.warehouse)?.label || conditions.warehouse,
    ];
  }

  function actorInitial(name) {
    return Array.from(String(name || "?").trim())[0] || "?";
  }

  function branchDefinition(key) {
    return state.branches.find((branch) => branch.key === key) || { key, label: key, short: key, tone: "mint" };
  }

  function branchIndex(key) {
    const index = branchOrder.indexOf(key);
    if (index >= 0) return index;
    return Math.max(0, state.branches.findIndex((branch) => branch.key === key));
  }

  function statusLabel(status) {
    const labels = {
      running: "在途",
      accepted: "已完成",
      canceled: "已取消",
      stale: "版本落后",
      unknown: "待核对",
    };
    return labels[status] || status;
  }

  function statusClass(status) {
    if (status === "running") return "running";
    if (status === "canceled") return "canceled";
    if (status === "stale") return "stale";
    return "";
  }

  function triggerKind(trigger) {
    return trigger?.kind || "manual-refresh";
  }

  function sourceFrom(active) {
    return {
      objectId: active.objectId,
      objectName: active.objectName,
      conditions: { ...active.conditions },
      traceId: active.traceId,
      action: active.trigger.label,
    };
  }

  function groupStatus(group) {
    if (!group || !group.events?.length) return "empty";
    const running = group.events.filter((event) => event.status === "running").length;
    const canceled = group.events.filter((event) => event.status === "canceled").length;
    const stale = group.events.filter((event) => event.status === "stale").length;
    if (running > 0) return "running";
    if (stale > 0) return "stale";
    if (canceled > 0) return "partial";
    return "complete";
  }

  function currentRunning(active = state.active) {
    return active ? active.branches.filter((branch) => branch.event.status === "running") : [];
  }

  function acceptedVersion(active = state.active) {
    if (!active) return 0;
    return Math.max(0, ...active.events.filter((event) => event.status === "accepted").map((event) => event.version || 0));
  }

  function elapsedMs(value) {
    if (!value) return 0;
    return Math.max(0, Date.now() - new Date(value).getTime());
  }

  function storeEvent(event) {
    if (!event?.id) return;
    state.eventsById.set(event.id, event);
  }

  function buildHistoryGroups(events) {
    const grouped = new Map();
    for (const event of events) {
      storeEvent(event);
      if (!event.identity?.traceId) continue;
      const traceId = event.identity.traceId;
      if (!grouped.has(traceId)) {
        grouped.set(traceId, {
          traceId,
          generation: event.generation || 0,
          objectId: event.objectId,
          objectName: event.objectName || event.objectId,
          conditions: { ...(event.conditions || {}) },
          trigger: { ...(event.trigger || {}) },
          startedAt: event.startedAt,
          events: [],
          historyOnly: true,
          archivedReason: "",
        });
      }
      grouped.get(traceId).events.push(event);
    }
    return Array.from(grouped.values())
      .map((group) => {
        group.events.sort((left, right) => branchIndex(left.branch) - branchIndex(right.branch));
        const starts = group.events.map((event) => new Date(event.startedAt).getTime()).filter(Boolean);
        if (starts.length) group.startedAt = new Date(Math.min(...starts)).toISOString();
        return group;
      })
      .sort((left, right) => new Date(right.startedAt) - new Date(left.startedAt));
  }

  async function init() {
    bindInteractions();
    try {
      const data = await api("/api/bootstrap");
      state.bootstrap = data;
      state.objects = data.objects;
      state.groups = data.conditionGroups;
      state.branches = data.branches;
      state.selectedObjectId = data.objects[0]?.id || "";
      state.conditions = { ...data.defaults };
      state.clientVersion = data.version;
      state.serverVersion = data.version;
      state.reasons = data.reasons || [];
      state.unresolvedCount = state.reasons.filter((reason) => reason.status === "unresolved").length;
      state.history = buildHistoryGroups(data.events || []);
      state.duplicateRequestIds = findDuplicateRequestIds(data.events || []);
      state.initializing = false;
      renderAll();
      startQuery({
        kind: "initial",
        label: "打开诊断面板",
        actor: "Chen",
        detail: "进入工作区后自动载入当前对象",
      });
    } catch (error) {
      state.initializing = false;
      renderFatal(error);
      showToast("本地模拟器连接失败", error.message, "error");
    }
  }

  function findDuplicateRequestIds(events) {
    const counts = new Map();
    for (const event of events) {
      const id = event.identity?.requestId;
      if (!id) continue;
      const identities = counts.get(id) || new Set();
      identities.add(identityKey(event.identity));
      counts.set(id, identities);
    }
    return Array.from(counts.entries())
      .filter(([, identities]) => identities.size > 1)
      .map(([requestId, identities]) => ({ requestId, count: identities.size }));
  }

  function renderFatal(error) {
    $("requestRows").innerHTML = `
      <div class="request-empty">
        <div class="empty-radar"><span></span></div>
        <strong>无法连接本地模拟器</strong>
        <span>${escapeHtml(error.message)} · 请确认 Go 服务已启动</span>
      </div>`;
    $("heroStatus").className = "hero-status";
    $("heroStatusText").textContent = "连接失败";
  }

  function renderAll() {
    renderObjects();
    renderConditions();
    renderHero();
    renderStats();
    renderRibbon();
    renderRequestRows();
    renderAcceptance();
    renderHistory();
    renderReasons();
    renderVersion();
  }

  function renderObjects() {
    $("objectCount").textContent = String(state.objects.length).padStart(2, "0");
    $("objectList").innerHTML = state.objects
      .map((object) => {
        const active = object.id === state.selectedObjectId;
        const signal = object.signals?.[0] || object.subtitle;
        return `
          <button class="object-item ${active ? "active" : ""}" type="button" data-object-id="${escapeHtml(object.id)}">
            <span class="object-ball">${escapeHtml(object.id.slice(-4))}</span>
            <span class="object-copy">
              <strong>${escapeHtml(object.name)}</strong>
              <span>${escapeHtml(signal)}</span>
            </span>
            <span class="object-tail">
              <span class="object-owner" title="${escapeHtml(object.owner)}">${escapeHtml(actorInitial(object.owner))}</span>
              <span class="object-dot"></span>
            </span>
          </button>`;
      })
      .join("");
  }

  function renderConditions() {
    $("conditionGroups").innerHTML = state.groups
      .map((group) => {
        const selected = state.conditions[group.key];
        return `
          <div class="condition-group">
            <div class="condition-name"><span>${escapeHtml(group.label)}</span><code>${escapeHtml(group.key)}</code></div>
            <div class="segmented">
              ${group.options
                .map(
                  (option) => `<button class="cond-chip ${option.value === selected ? "active" : ""}" type="button"
                    data-condition-key="${escapeHtml(group.key)}" data-condition-value="${escapeHtml(option.value)}"
                    title="${escapeHtml(option.hint)}">${escapeHtml(option.label)}</button>`,
                )
                .join("")}
            </div>
          </div>`;
      })
      .join("");
  }

  function renderHero() {
    const active = state.active;
    const object = active ? objectById(active.objectId) : objectById(state.selectedObjectId);
    const running = currentRunning();
    const total = active?.events.length || 0;
    const complete = active ? active.events.filter((event) => event.status !== "running").length : 0;
    const progress = total ? Math.max(0, Math.min(100, Math.round((complete / total) * 100))) : 0;

    if (!active) {
      $("traceId").textContent = "TRACE · 等待触发";
      $("generationLabel").textContent = `GEN ${String(state.generation).padStart(2, "0")}`;
      $("heroTitle").textContent = object?.name || "等待查询对象";
      $("heroSubtitle").textContent = object?.subtitle || "选择对象或更改条件以创建 trace";
      $("heroTrigger").className = "meta-item";
      $("heroTrigger").innerHTML = `<svg viewBox="0 0 16 16" fill="none"><path d="M8 2v7l4 2" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.2"/></svg>等待触发来源`;
      $("heroStatus").className = "hero-status waiting";
      $("heroStatusText").textContent = "待查询";
      $("gateNumber").textContent = "—";
      $("gateTitle").textContent = "等待证据";
      $("gateDetail").textContent = "完成后校验版本与分支状态";
      $("gateOrbit").style.strokeDasharray = "0 251";
      return;
    }

    const trigger = active.trigger;
    $("traceId").textContent = `TRACE · ${active.traceId}`;
    $("generationLabel").textContent = `GEN ${String(active.generation).padStart(2, "0")}`;
    $("heroTitle").innerHTML = `${escapeHtml(active.objectName)}
      <span class="hero-object-sub">${escapeHtml(object?.subtitle || active.objectId)} · ${escapeHtml(active.conditions ? conditionLabel(active.conditions).join(" / ") : "")}</span>`;
    $("heroSubtitle").textContent = `${trigger.label} · ${trigger.detail || "本地延迟模拟器生成响应"}`;
    $("heroTrigger").className = "meta-item trigger";
    $("heroTrigger").innerHTML = `<svg viewBox="0 0 16 16" fill="none"><path d="M8 2v7l4 2" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.2"/></svg>
      ${escapeHtml(trigger.actor)} · ${escapeHtml(trigger.label)}`;
    $("heroVersion").textContent = `版本 v${active.version || acceptedVersion(active) || state.serverVersion}`;
    $("heroIdentity").textContent = "身份 t / r / a";
    $("heroStatus").className = `hero-status ${running.length ? "live" : complete ? "live" : "waiting"}`;
    $("heroStatusText").textContent = running.length ? `${running.length} 条在途` : `已闭合 ${complete}/${total}`;
    $("gateNumber").textContent = `${progress}%`;
    $("gateTitle").textContent = running.length
      ? "证据链校验中"
      : complete === total
        ? "接受门已通过"
        : "部分结果已接受";
    $("gateDetail").textContent = running.length
      ? `${complete}/${total} 条分支已闭合，等待版本校验`
      : `v${acceptedVersion(active) || state.serverVersion} · 取消证据仍保留`;
    $("gateOrbit").style.strokeDasharray = `${Math.max(progress * 2.51, 4)} 251`;
  }

  function renderStats() {
    const active = state.active;
    const running = active ? currentRunning().length : 0;
    const canceled = active ? active.events.filter((event) => event.status === "canceled").length : 0;
    const peak = active ? peakOverlap(active.events) : 0;
    const accepted = active ? acceptedVersion(active) : 0;
    const version = accepted || active?.version || state.clientVersion;
    const slot = $("statsGrid");

    slot.children[0].className = `stat-card ${running ? "live" : ""}`;
    slot.children[1].className = `stat-card ${peak >= 3 ? "accept" : ""}`;
    slot.children[2].className = `stat-card ${canceled ? "warn" : ""}`;
    slot.children[3].className = `stat-card accept`;

    $("statInflight").textContent = active ? String(running) : "—";
    $("statInflightNote").textContent = running ? `共 ${active.events.length} 条并行分支` : active ? "全部分支已闭合" : "等待查询";
    $("statPeak").textContent = active ? String(peak) : "—";
    $("statPeakNote").textContent = peak ? `窗口内最大重叠 ${peak} 条` : "分支窗口重叠";
    $("statCanceled").textContent = active ? String(canceled) : "—";
    $("statCanceledNote").textContent = canceled ? `仅当前分支，证据保留` : "暂无取消分支";
    $("statVersion").textContent = `v${version || "—"}`;
    $("statVersionNote").textContent = active ? `本地 v${state.clientVersion} · 模拟器 v${state.serverVersion}` : "版本比较门";
  }

  function peakOverlap(events) {
    const points = [];
    events.forEach((event) => {
      const start = new Date(event.startedAt).getTime();
      const end = event.endedAt ? new Date(event.endedAt).getTime() : Date.now();
      if (!Number.isFinite(start) || !Number.isFinite(end)) return;
      points.push({ at: start, delta: 1 });
      points.push({ at: end, delta: -1 });
    });
    points.sort((left, right) => left.at - right.at || left.delta - right.delta);
    let current = 0;
    let peak = 0;
    for (const point of points) {
      current += point.delta;
      peak = Math.max(peak, current);
    }
    return peak;
  }

  function renderRibbon() {
    const ribbon = $("ribbon");
    const active = state.active;
    if (!active?.events?.length) {
      ribbon.innerHTML = `<div class="ribbon-empty">等待分支请求进入时间窗</div>`;
      return;
    }
    const base = Math.min(...active.events.map((event) => new Date(event.startedAt).getTime()));
    const elapsed = active.events.map((event) => {
      const end = event.endedAt ? new Date(event.endedAt).getTime() : Date.now();
      return Math.max(0, end - new Date(event.startedAt).getTime());
    });
    const maxSpan = Math.max(4000, ...elapsed, Date.now() - base);
    const lanes = active.events
      .map((event) => {
        const start = new Date(event.startedAt).getTime();
        const end = event.endedAt ? new Date(event.endedAt).getTime() : Date.now();
        const left = ((start - base) / maxSpan) * 100;
        const width = Math.max(2, ((end - start) / maxSpan) * 100);
        const tone = event.status === "canceled" ? "canceled" : branchDefinition(event.branch).tone;
        return `
          <div class="ribbon-lane">
            <span class="ribbon-lane-label">${escapeHtml(branchDefinition(event.branch).short)}</span>
            <div class="ribbon-track">
              <div class="ribbon-bar ${tone} ${event.status === "running" ? "running" : ""}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></div>
            </div>
          </div>`;
      })
      .join("");
    const reconcilePoint = state.reconcileState?.checkedAt
      ? ((new Date(state.reconcileState.checkedAt).getTime() - base) / maxSpan) * 100
      : -1;
    const nowLine = reconcilePoint >= 0 && reconcilePoint <= 100
      ? `<div class="ribbon-now" style="left:${reconcilePoint.toFixed(2)}%"></div>`
      : "";
    ribbon.innerHTML = lanes + nowLine;
    const axis = Array.from({ length: 5 }, (_, index) => {
      const seconds = ((maxSpan / 1000) * (index / 4)).toFixed(1);
      return `<span>${index === 4 ? "4.0s+" : `${seconds}s`}</span>`;
    }).join("");
    $("ribbonAxis").innerHTML = axis;
  }

  function intervalsOverlap(left, right) {
    const leftStart = new Date(left.startedAt).getTime();
    const leftEnd = left.endedAt ? new Date(left.endedAt).getTime() : Date.now();
    const rightStart = new Date(right.startedAt).getTime();
    const rightEnd = right.endedAt ? new Date(right.endedAt).getTime() : Date.now();
    return leftStart < rightEnd && rightStart < leftEnd;
  }

  function renderRequestRows() {
    const active = state.active;
    if (!active?.events?.length) {
      $("requestRows").innerHTML = `
        <div class="request-empty">
          <div class="empty-radar"><span></span></div>
          <strong>等待第一条 trace</strong>
          <span>四条本地延迟分支将同时进入因果窗口</span>
        </div>`;
      return;
    }
    const base = Math.min(...active.events.map((event) => new Date(event.startedAt).getTime()));
    $("requestRows").innerHTML = active.events
      .map((event) => renderRequestRow(event, active, base))
      .join("");
  }

  function renderRequestRow(event, active, base) {
    const branch = branchDefinition(event.branch);
    const others = active.events.filter((other) => other.id !== event.id && intervalsOverlap(event, other));
    const duplicate = state.duplicateRequestIds.some((item) => item.requestId === event.identity.requestId);
    const startOffset = (new Date(event.startedAt).getTime() - base) / 1000;
    const end = event.endedAt ? new Date(event.endedAt).getTime() : Date.now();
    const duration = Math.max(0, (end - new Date(event.startedAt).getTime()) / 1000);
    const windowNote = `${startOffset.toFixed(1)}s → ${event.status === "running" ? "至今" : `${duration.toFixed(1)}s`}`;
    const triggerSystem = ["System", "恢复策略"].includes(event.trigger.actor);
    const isSystemCancel = event.cancel?.actorType === "system";
    const duplicateTag = duplicate
      ? `<span class="identity-dup" title="相同 requestId 的独立尝试">dup</span>`
      : "";
    const concurrencyChips = others.length
      ? others
          .slice(0, 2)
          .map((other) => `<span class="concurrency-chip">${escapeHtml(branchDefinition(other.branch).short)}</span>`)
          .join("") + (others.length > 2 ? `<span class="concurrency-chip">+${others.length - 2}</span>` : "")
      : `<span class="concurrency-chip">独立</span>`;

    let cancelCell;
    if (event.cancel) {
      cancelCell = `<div class="cancel-info ${isSystemCancel ? "system" : ""}">
        <strong>${escapeHtml(event.cancel.actor)} · ${isSystemCancel ? "系统取消" : "用户取消"}</strong>
        <span title="${escapeHtml(event.cancel.reason)}">${escapeHtml(event.cancel.reason)}</span>
      </div>`;
    } else if (event.status === "running") {
      cancelCell = `<span class="not-canceled">未取消 · 在途</span>
        <button class="cancel-branch" type="button" data-cancel-branch="${escapeHtml(event.branch)}">取消此分支</button>`;
    } else {
      cancelCell = `<span class="not-canceled">未取消</span>`;
    }

    let resultCell;
    if (event.status === "accepted") {
      const reason = event.acceptance?.reason || "版本校验通过，并入最终结果";
      resultCell = `<span class="accept-pill">已接受 · v${event.version}</span>
        <span class="result-note" title="${escapeHtml(reason)}">${escapeHtml(reason)}</span>
        <span class="result-version">compare v${event.version} ↔ v${event.acceptance?.comparedTo ?? state.serverVersion}</span>`;
    } else if (event.status === "canceled") {
      resultCell = `<span class="accept-pill rejected">未接受 · 已取消</span>
        <span class="result-note">取消证据保留，不删除其他查询结果</span>
        <span class="result-version">identity kept for audit</span>`;
    } else if (event.status === "stale") {
      resultCell = `<span class="accept-pill stale">版本落后 · v${event.version}</span>
        <span class="result-note">${escapeHtml(event.acceptance?.reason || "仅作为历史证据")}</span>`;
    } else if (event.status === "running") {
      resultCell = `<span class="status-pill running">等待接受门</span>
        <span class="result-note">与 ${others.length} 条分支并发 · 本地模拟器处理中</span>
        <span class="result-version">${windowNote}</span>`;
    } else {
      resultCell = `<span class="status-pill stale">待核对</span>`;
    }

    return `
      <div class="request-row ${event.id === state.locatedEventId ? "located" : ""}" data-event-id="${escapeHtml(event.id)}">
        <div class="req-cell">
          <span class="branch-icon ${escapeHtml(branch.tone)}">${escapeHtml(Array.from(branch.short || branch.label)[0] || "·")}</span>
          <div class="req-copy">
            <div class="req-title-line">
              <span class="req-title">${escapeHtml(branch.label)}</span>
              <span class="status-pill ${statusClass(event.status)}">${statusLabel(event.status)}</span>
              ${duplicateTag}
            </div>
            <code class="req-path">${escapeHtml(event.method || "GET")} ${escapeHtml(event.path || branch.path)}</code>
            <div class="identity-line">
              <span title="${escapeHtml(identityKey(event.identity))}">${escapeHtml(event.identity.requestId)}</span>
              <span class="identity-sep">/</span>
              <span class="identity-attempt">${escapeHtml(event.identity.attemptId)}</span>
              <span class="identity-sep">/</span>
              <span>${escapeHtml(event.identity.traceId.slice(-6))}</span>
            </div>
          </div>
        </div>
        <div class="trigger-cell">
          <span class="actor-avatar ${triggerSystem ? "system" : ""}">${escapeHtml(actorInitial(event.trigger.actor))}</span>
          <div class="trigger-copy">
            <strong>${escapeHtml(event.trigger.actor)} · ${escapeHtml(event.trigger.label)}</strong>
            <span title="${escapeHtml(event.trigger.detail || "")}">${escapeHtml(event.trigger.detail || "自动生成")}</span>
          </div>
        </div>
        <div class="concurrency-cell">
          <div class="concurrency-chips">${concurrencyChips}</div>
          <span class="concurrency-note">${others.length ? `与 ${others.length} 条分支重叠` : "无重叠窗口"}</span>
        </div>
        <div class="cancel-cell">${cancelCell}</div>
        <div class="result-cell">${resultCell}</div>
        <button class="row-menu" type="button" data-open-event="${escapeHtml(event.id)}" aria-label="查看证据">···</button>
      </div>`;
  }

  function renderAcceptance() {
    const card = $("acceptanceCard");
    const active = state.active;
    if (!active?.events?.length) {
      card.className = "acceptance-card pending";
      $("acceptanceBadge").className = "acceptance-badge muted";
      $("acceptanceBadge").textContent = "PENDING";
      card.querySelector(".acceptance-copy strong").textContent = "等待最终结果与版本比较";
      card.querySelector(".acceptance-copy p").textContent = "接受门会同时检查触发代次、请求身份和版本序。";
      return;
    }
    const running = currentRunning().length;
    const accepted = active.events.filter((event) => event.status === "accepted");
    const canceled = active.events.filter((event) => event.status === "canceled");
    const stale = active.events.filter((event) => event.status === "stale");
    const finalVersion = Math.max(...accepted.map((event) => event.version || 0), active.version || 0);
    if (running > 0) {
      card.className = "acceptance-card pending";
      $("acceptanceBadge").className = "acceptance-badge warn";
      $("acceptanceBadge").textContent = `${running} IN FLIGHT`;
      card.querySelector(".acceptance-copy strong").textContent = "接受门等待证据闭合";
      card.querySelector(".acceptance-copy p").textContent =
        `${accepted.length}/${active.events.length} 条分支已返回 · 版本 v${finalVersion || "?"} 暂不落账`;
      return;
    }
    if (!accepted.length) {
      card.className = "acceptance-card canceled";
      $("acceptanceBadge").className = "acceptance-badge warn";
      $("acceptanceBadge").textContent = "NO RESULT";
      card.querySelector(".acceptance-copy strong").textContent = "全部分支已取消，无可接受结果";
      card.querySelector(".acceptance-copy p").textContent = "取消原因与来源已写入证据库，可稍后重新查询。";
      return;
    }
    const finalEvent = active.events.find((event) => event.branch === "acceptance") || accepted[accepted.length - 1];
    const reason = finalEvent.acceptance?.reason || "版本校验通过且分支证据已闭合";
    card.className = "acceptance-card";
    $("acceptanceBadge").className = `acceptance-badge ${stale.length ? "warn" : ""}`;
    $("acceptanceBadge").textContent = stale.length ? "VERSION GAP" : "ACCEPTED";
    card.querySelector(".acceptance-copy strong").textContent =
      `最终结果已接受 · v${finalVersion}${stale.length ? `（${stale.length} 条版本落后）` : ""}`;
    card.querySelector(".acceptance-copy p").textContent = `${reason}。${accepted.length} 条接受，${canceled.length} 条取消证据保留。`;
  }

  function renderHistory() {
    const list = $("historyList");
    $("historyCount").textContent = `${state.history.length} traces`;
    if (!state.history.length) {
      list.innerHTML = `<div class="history-empty">历史证据为空；切换对象后旧请求会进入这里。</div>`;
      return;
    }
    list.innerHTML = state.history
      .slice(0, 8)
      .map((group) => {
        const canceled = group.events.filter((event) => event.status === "canceled").length;
        const accepted = group.events.filter((event) => event.status === "accepted").length;
        const status = groupStatus(group);
        return `
          <div class="history-item ${group.traceId === state.locatedTraceId ? "located" : ""}" data-history-trace="${escapeHtml(group.traceId)}">
            <span class="history-time">
              <strong>${formatShortTime(group.startedAt)}</strong>
              <span>GEN ${String(group.generation).padStart(2, "0")}</span>
            </span>
            <div class="history-main">
              <strong><span class="history-object">${escapeHtml(group.objectName)}</span>
                <span>${escapeHtml(group.trigger?.label || "历史查询")}</span>
              </strong>
              <span>${escapeHtml(group.archivedReason || `${group.trigger?.actor || "System"} · ${group.trigger?.detail || "历史证据只读"}`)}</span>
            </div>
            <div class="history-branches">
              ${group.events
                .map((event) => `<span class="history-branch ${statusClass(event.status)}" title="${escapeHtml(event.branchLabel)} · ${statusLabel(event.status)}">${escapeHtml(Array.from(branchDefinition(event.branch).short || event.branchLabel)[0] || "·")}</span>`)
                .join("")}
            </div>
            <div class="history-meta">
              <span class="history-readonly">${status === "running" ? "READING" : "READ ONLY"}</span>
              <span class="history-readonly">${accepted}A / ${canceled}C</span>
              <button class="history-open" type="button" data-open-history="${escapeHtml(group.traceId)}" aria-label="打开历史证据">→</button>
            </div>
          </div>`;
      })
      .join("");
  }

  function renderReasons() {
    const list = $("reasonList");
    const unresolved = state.reasons.filter((reason) => reason.status === "unresolved").length;
    state.unresolvedCount = unresolved;
    $("reasonCount").textContent = unresolved;
    $("unresolvedTabCount").textContent = unresolved;
    document.querySelectorAll(".reason-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.filter === state.reasonFilter);
    });
    const visible = state.reasonFilter === "unresolved"
      ? state.reasons.filter((reason) => reason.status === "unresolved")
      : state.reasons;
    if (!visible.length) {
      list.innerHTML = `
        <div class="reason-empty">
          <div class="empty-radar"><span></span></div>
          <strong>没有未处理的取消原因</strong>
          <span>切换对象或更改条件会创建新的 trace，旧请求只进入历史。</span>
        </div>`;
      return;
    }
    list.innerHTML = visible
      .map((reason) => {
        const reasonConditions = conditionLabel(reason.source?.conditions || {});
        const located = reason.source?.traceId === state.locatedTraceId;
        const actorSystem = reason.actorType === "system";
        return `
          <article class="reason-card ${reason.status} ${located ? "located" : ""}" data-reason-id="${escapeHtml(reason.id)}">
            <div class="reason-card-head">
              <span class="reason-type">${reason.status === "unresolved" ? "未处理取消" : "已处理 · 证据保留"}</span>
              <span class="reason-time">${ago(reason.createdAt)}</span>
            </div>
            <h3 class="reason-title">${escapeHtml(reason.title)}</h3>
            <p class="reason-text">${escapeHtml(reason.reason)}</p>
            <div class="reason-source">
              <div class="source-top">
                <span class="source-object">${escapeHtml(reason.source?.objectId || "未知对象")}</span>
                <span class="source-action">${escapeHtml(reason.source?.action || "来源动作")}</span>
              </div>
              <div class="source-conditions">
                ${reasonConditions.map((label) => `<span class="source-condition">${escapeHtml(label)}</span>`).join("")}
              </div>
              <div class="source-trace">${escapeHtml(reason.source?.traceId || reason.traceId || "")} / ${escapeHtml(identityShort(reason.identity))}</div>
              <button class="source-locator" type="button" data-locate-reason="${escapeHtml(reason.id)}">定位来源
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M3 9L9 3M5 3h4v4" stroke="currentColor" stroke-width="1.2"/></svg>
              </button>
            </div>
            <div class="reason-card-foot">
              <div class="reason-actor">
                <span class="actor-avatar ${actorSystem ? "system" : ""}">${escapeHtml(actorInitial(reason.actor))}</span>
                <div class="reason-actor-copy">
                  <strong>${escapeHtml(reason.actor)}</strong>
                  <span>${escapeHtml(reason.branchLabel || reason.branch)} · ${reason.actorType === "system" ? "策略取消" : "用户操作"}</span>
                </div>
              </div>
              <div class="reason-actions">
                <button class="reason-resolve ${reason.status === "resolved" ? "done" : ""}" type="button"
                  data-resolve-reason="${escapeHtml(reason.id)}" ${reason.status === "resolved" ? "disabled" : ""}>
                  ${reason.status === "resolved" ? "已处理" : "标记已处理"}
                </button>
              </div>
            </div>
          </article>`;
      })
      .join("");
  }

  function renderVersion() {
    $("localVersion").textContent = `v${state.clientVersion || "—"}`;
    $("serverVersion").textContent = `v${state.serverVersion || "—"}`;
    const relation = $("versionRelation");
    const delta = state.serverVersion - state.clientVersion;
    relation.className = "version-relation";
    if (delta > 0) {
      relation.classList.add("server-ahead");
      relation.textContent = `服务端 +${delta}`;
    } else if (delta < 0) {
      relation.classList.add("client-ahead");
      relation.textContent = `本地 +${Math.abs(delta)}`;
    } else {
      relation.textContent = state.versionState?.relation === "equal" ? "版本一致" : "已对齐";
    }
  }

  function nextAttempt(stableId) {
    const count = (state.attemptIds.get(stableId) || 0) + 1;
    state.attemptIds.set(stableId, count);
    return `a${count}`;
  }

  function createIdentity(branchKey, objectId, conditions) {
    const stable = `request|${objectId}|${conditions.scope}|${conditions.window}|${conditions.warehouse}|${branchKey}`;
    const requestId = `req_${stableHash(stable)}`;
    const attemptId = nextAttempt(stable);
    return {
      traceId: state.nextTraceId,
      requestId,
      attemptId,
      branch: branchKey,
    };
  }

  function startQuery(trigger) {
    const object = objectById(state.selectedObjectId);
    if (!object) return;
    state.generation += 1;
    state.nextTraceId = `trc_live_${randomId()}`;
    const conditions = { ...state.conditions };
    const traceId = state.nextTraceId;
    const startedAt = new Date().toISOString();
    const active = {
      traceId,
      generation: state.generation,
      objectId: object.id,
      objectName: object.name,
      conditions,
      trigger: { ...trigger },
      startedAt,
      version: state.serverVersion,
      events: [],
      branches: [],
      historyOnly: false,
      archivedReason: "",
    };
    state.active = active;
    state.locatedTraceId = "";
    state.locatedEventId = "";
    state.reconcileState = null;

    active.events = state.branches.map((branch) => {
      const identity = createIdentity(branch.key, object.id, conditions);
      const event = {
        id: `evt_${randomId()}`,
        identity,
        branch: branch.key,
        branchLabel: branch.label,
        method: branch.method,
        path: branch.path.replace("{id}", object.id),
        trigger: { ...trigger },
        status: "running",
        startedAt: new Date().toISOString(),
        serverStartedAt: startedAt,
        version: 0,
        generation: active.generation,
        objectId: object.id,
        objectName: object.name,
        conditions,
        historyOnly: false,
        source: {
          objectId: object.id,
          objectName: object.name,
          conditions,
          traceId,
          action: trigger.label,
        },
      };
      storeEvent(event);
      const controller = new AbortController();
      const branchState = {
        key: branch.key,
        definition: branch,
        identity,
        event,
        controller,
        traceId,
      };
      active.branches.push(branchState);
      return event;
    });
    active.events.sort((left, right) => branchIndex(left.branch) - branchIndex(right.branch));
    renderAll();
    active.branches.forEach((branch) => runBranch(branch, active));
  }

  async function runBranch(branchRef, active) {
    const branch = branchRef.definition;
    try {
      const response = await api("/api/query", {
        method: "POST",
        signal: branchRef.controller.signal,
        body: JSON.stringify({
          objectId: active.objectId,
          objectName: active.objectName,
          conditions: active.conditions,
          identity: branchRef.identity,
          trigger: active.trigger,
          generation: active.generation,
          clientVersion: state.clientVersion,
          source: sourceFrom(active),
        }),
      });
      if (state.active?.traceId !== active.traceId) return;
      if (branchRef.event.status === "canceled") return;
      const event = branchRef.event;
      event.status = response.status;
      event.endedAt = response.completedAt;
      event.serverStartedAt = response.startedAt;
      event.serverEndedAt = response.completedAt;
      event.version = response.version;
      event.acceptance = response.acceptance;
      event.result = response.result;
      event.historyOnly = active.historyOnly;
      active.version = Math.max(active.version, response.traceVersion || response.version || 0);
      state.clientVersion = Math.max(state.clientVersion, response.version || 0);
      state.serverVersion = Math.max(state.serverVersion, response.serverVersion || 0);
      refreshDuplicateIds();
      persistEvent(event);
      renderAll();
      if (!currentRunning(active).length) {
        showToast("查询证据已闭合", `版本 v${acceptedVersion(active) || active.version} · 接受门已完成`, "success", 2800);
      }
    } catch (error) {
      if (error.name === "AbortError") return;
      if (branchRef.event.status === "canceled") return;
      branchRef.event.status = "unknown";
      branchRef.event.endedAt = new Date().toISOString();
      branchRef.event.cancel = {
        actor: "本地模拟器",
        actorType: "system",
        reason: `本地接口异常：${error.message}`,
        at: new Date().toISOString(),
      };
      persistEvent(branchRef.event);
      if (state.active?.traceId === active.traceId) renderAll();
      showToast("分支请求异常", error.message, "error");
    }
  }

  function persistEvent(event) {
    const snapshot = JSON.parse(JSON.stringify(event));
    api("/api/events", {
      method: "POST",
      body: JSON.stringify({ event: snapshot }),
    }).catch(() => {});
  }

  function refreshDuplicateIds() {
    const allEvents = Array.from(state.eventsById.values());
    state.duplicateRequestIds = findDuplicateRequestIds(allEvents);
  }

  async function archiveActive(reason, trigger, options = {}) {
    const active = state.active;
    if (!active) return;
    const running = currentRunning(active);
    const canceledAt = new Date().toISOString();
    for (const branch of running) {
      branch.controller.abort();
      branch.event.status = "canceled";
      branch.event.endedAt = canceledAt;
      branch.event.cancel = {
        actor: trigger.actor || "Chen",
        actorType: "user",
        reason,
        at: canceledAt,
      };
      branch.event.historyOnly = true;
      persistEvent(branch.event);
    }
    active.historyOnly = true;
    active.archivedReason = `${trigger.label} · 旧请求只进入历史`;
    active.events.forEach((event) => {
      event.historyOnly = true;
    });
    state.history = [active, ...state.history.filter((group) => group.traceId !== active.traceId)];
    if (running.length) {
      const primary = running[0].event;
      createCancellationTicket({
        events: running.map((branch) => branch.event),
        primary,
        title: `${trigger.label}接管了 ${running.length} 条在途分支`,
        reason,
        actor: trigger.actor || "Chen",
        actorType: "user",
        source: sourceFrom(active),
      });
    }
    state.active = null;
    renderAll();
  }

  async function createCancellationTicket({ events, primary, title, reason, actor, actorType, source }) {
    const branch = branchDefinition(primary.branch);
    const optimistic = {
      id: `crr_local_${randomId()}`,
      identity: primary.identity,
      branch: primary.branch,
      branchLabel: branch.label,
      title,
      reason: `${reason}${events.length > 1 ? `（影响 ${events.length} 条在途分支，其余证据保留）` : ""}`,
      actor,
      actorType,
      createdAt: new Date().toISOString(),
      status: "unresolved",
      source,
      traceId: primary.identity.traceId,
    };
    state.reasons = [optimistic, ...state.reasons];
    renderReasons();
    try {
      const payload = await api("/api/cancel", {
        method: "POST",
        body: JSON.stringify({
          identity: primary.identity,
          branchLabel: branch.label,
          title,
          reason: optimistic.reason,
          actor,
          actorType,
          source,
          at: optimistic.createdAt,
        }),
      });
      state.reasons = state.reasons.map((item) => (item.id === optimistic.id ? payload.reason : item));
      renderReasons();
    } catch (error) {
      showToast("取消原因写入失败", error.message, "error");
    }
  }

  function cancelOneBranch(branchKey, reason) {
    const active = state.active;
    const branch = active?.branches.find((item) => item.key === branchKey && item.event.status === "running");
    if (!active || !branch) {
      showToast("分支已结束", "该请求已不在途，无需取消", "warn");
      return;
    }
    const canceledAt = new Date().toISOString();
    branch.controller.abort();
    branch.event.status = "canceled";
    branch.event.endedAt = canceledAt;
    branch.event.cancel = {
      actor: "Chen",
      actorType: "user",
      reason,
      at: canceledAt,
    };
    persistEvent(branch.event);
    createCancellationTicket({
      events: [branch.event],
      primary: branch.event,
      title: `用户取消了「${branch.definition.label}」分支`,
      reason,
      actor: "Chen",
      actorType: "user",
      source: sourceFrom(active),
    });
    renderAll();
    showToast("仅取消当前分支", "其他三条请求继续执行，历史证据未删除", "warn");
  }

  function handleObjectSelect(objectId) {
    if (!objectId || objectId === state.selectedObjectId) return;
    const target = objectById(objectId);
    const previous = state.active?.objectName || state.selectedObjectId;
    archiveActive(`用户切换查询对象至 ${objectId}；旧请求只进入历史`, {
      kind: "object-switch",
      label: "切换查询对象",
      actor: "Chen",
      detail: `${previous} → ${target?.name || objectId}`,
    });
    state.selectedObjectId = objectId;
    state.locatedTraceId = "";
    renderObjects();
    startQuery({
      kind: "object-switch",
      label: "切换查询对象",
      actor: "Chen",
      detail: `${previous} → ${target?.name || objectId}`,
    });
  }

  function handleConditionSelect(key, value) {
    if (!state.groups.some((group) => group.key === key && group.options.some((option) => option.value === value))) return;
    if (state.conditions[key] === value) return;
    const oldLabel = conditionOption(key, state.conditions[key])?.label || state.conditions[key];
    const newLabel = conditionOption(key, value)?.label || value;
    const groupLabel = state.groups.find((group) => group.key === key)?.label || key;
    archiveActive(`更改查询条件：${groupLabel} ${oldLabel} → ${newLabel}；旧请求只进入历史`, {
      kind: "condition-change",
      label: "更改查询条件",
      actor: "Chen",
      detail: `${groupLabel} · ${oldLabel} → ${newLabel}`,
    });
    state.conditions = { ...state.conditions, [key]: value };
    state.locatedTraceId = "";
    renderConditions();
    startQuery({
      kind: "condition-change",
      label: "更改查询条件",
      actor: "Chen",
      detail: `${groupLabel} · ${oldLabel} → ${newLabel}`,
    });
  }

  function manualRefresh() {
    archiveActive("用户手动重新查询；在途旧分支只进入历史", {
      kind: "manual-refresh",
      label: "手动重新查询",
      actor: "Chen",
      detail: "同一上下文，创建新 trace 与 attempt",
    });
    startQuery({
      kind: "manual-refresh",
      label: "手动重新查询",
      actor: "Chen",
      detail: "同一上下文，创建新 trace 与 attempt",
    });
    showToast("已创建新 trace", "相同 requestId 可能复用，但 attemptId 保证身份分离", "success");
  }

  async function reconcileInFlight(sourceLabel = "页面恢复", identities = null) {
    const active = state.active;
    const runningSnapshot = identities?.length
      ? identities
      : currentRunning(active).map((branch) => branch.identity);
    if (!active && !runningSnapshot.length) {
      await compareVersion();
      showToast("恢复校验完成", "当前没有在途请求；历史证据保持只读", "warn");
      return;
    }
    if (!runningSnapshot.length) {
      await compareVersion();
      showToast("恢复校验完成", "当前 trace 已无在途分支；不需要重新合并结果", "success");
      return;
    }
    const button = $("reconcileBtn");
    button.disabled = true;
    button.classList.add("is-loading");
    try {
      const payload = await api("/api/reconcile", {
        method: "POST",
        body: JSON.stringify({
          clientVersion: state.clientVersion,
          inFlight: runningSnapshot,
        }),
      });
      state.reconcileState = payload;
      state.lastRestoreAt = Date.now();
      state.serverVersion = payload.serverVersion;
      applyReconcileItems(payload.items || []);
      state.duplicateRequestIds = mergeDuplicateIds(payload.duplicateRequestIds || []);
      state.clientVersion = payload.serverVersion;
      renderAll();
      showToast(`${sourceLabel}校验完成`, payload.summary, "success", 4200);
    } catch (error) {
      showToast("恢复校验失败", error.message, "error");
    } finally {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  }

  function applyReconcileItems(items) {
    for (const item of items) {
      const key = identityKey(item.identity);
      const active = state.active;
      if (!active) continue;
      const branch = active.branches.find((candidate) => identityKey(candidate.identity) === key);
      if (!branch) continue;
      branch.event.reconcile = item;
      if (item.status === "accepted" && branch.event.status === "running") {
        branch.event.status = "accepted";
        branch.event.endedAt = item.endedAt || new Date().toISOString();
        branch.event.version = item.version;
        branch.event.acceptance = {
          accepted: true,
          reason: item.reason || "恢复校验确认服务端已完成",
          version: item.version,
          comparedTo: state.serverVersion,
          acceptanceType: "resume-recheck",
          at: new Date().toISOString(),
        };
        branch.event.lateReconcile = item.lateWrite;
      } else if (item.status === "canceled" && branch.event.status === "running") {
        branch.controller.abort();
        branch.event.status = "canceled";
        branch.event.endedAt = item.endedAt || new Date().toISOString();
        branch.event.cancel = {
          actor: "恢复策略",
          actorType: "system",
          reason: item.reason || "页面恢复校验确认服务端已取消",
          at: new Date().toISOString(),
        };
      }
    }
  }

  function mergeDuplicateIds(ids) {
    const map = new Map(state.duplicateRequestIds.map((item) => [item.requestId, item]));
    const counted = findDuplicateRequestIds(Array.from(state.eventsById.values()));
    counted.forEach((item) => map.set(item.requestId, item));
    ids.forEach((requestId) => {
      if (!map.has(requestId)) map.set(requestId, { requestId, count: 2 });
    });
    return Array.from(map.values());
  }

  async function compareVersion() {
    const button = $("versionBtn");
    button.disabled = true;
    try {
      const payload = await api(`/api/version?seen=${encodeURIComponent(state.clientVersion)}`);
      state.versionState = payload.state;
      state.serverVersion = payload.state.serverVersion;
      renderVersion();
      showToast("版本比较完成", payload.state.message, payload.state.relation === "equal" ? "success" : "warn");
    } catch (error) {
      showToast("版本比较失败", error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function resolveReason(reasonId) {
    const reason = state.reasons.find((item) => item.id === reasonId);
    if (!reason || reason.status === "resolved") return;
    reason.status = "resolved";
    renderReasons();
    try {
      const payload = await api(`/api/reasons/${encodeURIComponent(reasonId)}/resolve`, { method: "POST", body: "{}" });
      state.reasons = state.reasons.map((item) => (item.id === reasonId ? payload.reason : item));
      state.unresolvedCount = payload.unhandledCount;
      renderReasons();
      showToast("取消原因已处理", "证据仍保留，来源仍可再次定位", "success");
    } catch (error) {
      reason.status = "unresolved";
      renderReasons();
      showToast("处理失败", error.message, "error");
    }
  }

  async function locateReason(reasonId) {
    const reason = state.reasons.find((item) => item.id === reasonId);
    if (!reason) return;
    const traceId = reason.source?.traceId || reason.traceId;
    let group = state.history.find((item) => item.traceId === traceId);
    if (!group && traceId) {
      try {
        const payload = await api(`/api/events?traceId=${encodeURIComponent(traceId)}`);
        const loaded = buildHistoryGroups(payload.events || []);
        if (loaded.length) {
          state.history = [...loaded, ...state.history.filter((item) => item.traceId !== traceId)]
            .sort((left, right) => new Date(right.startedAt) - new Date(left.startedAt));
          group = loaded[0];
        }
      } catch (error) {
        showToast("来源事件读取失败", error.message, "error");
      }
    }
    state.locatedTraceId = traceId;
    const target = group?.events.find((event) => identityKey(event.identity) === identityKey(reason.identity));
    state.locatedEventId = target?.id || "";
    if (!state.active) {
      state.selectedObjectId = reason.source?.objectId || state.selectedObjectId;
      state.conditions = { ...state.conditions, ...(reason.source?.conditions || {}) };
    }
    renderAll();
    requestAnimationFrame(() => {
      const selector = state.locatedEventId
        ? `[data-event-id="${CSS.escape(state.locatedEventId)}"]`
        : `[data-history-trace="${CSS.escape(traceId || "")}"]`;
      const node = document.querySelector(selector) || document.querySelector(`[data-history-trace="${CSS.escape(traceId || "")}"]`);
      node?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    showToast(
      "已重新定位来源",
      `${reason.source?.objectId || "对象"} · ${conditionLabel(reason.source?.conditions || {}).join(" / ")} · ${identityShort(reason.identity)}`,
      "success",
      4200,
    );
  }

  function showEventDetail(event) {
    const branch = branchDefinition(event.branch);
    const cancel = event.cancel
      ? `<div class="detail-block wide">
          <span class="detail-block-label">CANCELLATION</span>
          <strong>${escapeHtml(event.cancel.actor)} · ${event.cancel.actorType === "system" ? "系统取消" : "用户取消"}</strong>
          <p>${escapeHtml(event.cancel.reason)}</p>
        </div>`
      : "";
    const acceptance = event.acceptance
      ? `<div class="detail-block wide">
          <span class="detail-block-label">ACCEPTANCE REASON</span>
          <strong>${event.acceptance.accepted ? "已接受" : "未接受"} · v${event.acceptance.version}</strong>
          <p>${escapeHtml(event.acceptance.reason)}</p>
        </div>`
      : "";
    showDialog({
      eyebrow: "REQUEST EVIDENCE",
      title: `${branch.label} · ${statusLabel(event.status)}`,
      body: `
        <div class="detail-stack">
          <div class="detail-status-row">
            <span class="detail-badge ${event.status === "accepted" ? "ok" : event.status === "canceled" ? "bad" : "warn"}">${statusLabel(event.status)}</span>
            <span class="detail-badge">${escapeHtml(event.method)} ${escapeHtml(event.path)}</span>
            <span class="detail-badge">GEN ${String(event.generation).padStart(2, "0")}</span>
            <span class="detail-badge">v${event.version || "—"}</span>
          </div>
          <div class="detail-grid">
            <div class="detail-block wide">
              <span class="detail-block-label">COMPOUND IDENTITY · 不按 requestId 合并</span>
              <div class="identity-code">
                <code>${escapeHtml(event.identity.traceId)}</code>
                <code>${escapeHtml(event.identity.requestId)}</code>
                <code>${escapeHtml(event.identity.attemptId)}</code>
                <code>${escapeHtml(event.identity.branch)}</code>
              </div>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">TRIGGER SOURCE</span>
              <strong>${escapeHtml(event.trigger.actor)} · ${escapeHtml(event.trigger.label)}</strong>
              <p>${escapeHtml(event.trigger.detail || "无补充说明")}</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">CONTEXT SNAPSHOT</span>
              <strong>${escapeHtml(event.objectName || event.objectId)}</strong>
              <p>${escapeHtml(conditionLabel(event.conditions || {}).join(" / "))}</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">STARTED</span>
              <strong>${escapeHtml(formatClock(event.startedAt))}</strong>
              <p>客户端发起当前分支</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">ENDED</span>
              <strong>${escapeHtml(formatClock(event.endedAt))}</strong>
              <p>${event.endedAt ? "本地延迟模拟器已完成写入" : "仍在途"}</p>
            </div>
            ${cancel}
            ${acceptance}
            <div class="detail-block wide">
              <span class="detail-block-label">RESULT PAYLOAD</span>
              <p><code>${escapeHtml(JSON.stringify(event.result || {}, null, 2))}</code></p>
            </div>
          </div>
        </div>`,
    });
  }

  function showHistoryDetail(group) {
    if (!group) return;
    const canceled = group.events.filter((event) => event.status === "canceled").length;
    const accepted = group.events.filter((event) => event.status === "accepted").length;
    const rows = group.events
      .map((event) => `
        <div class="detail-kv">
          <span>${escapeHtml(event.branchLabel)}</span>
          <code>${escapeHtml(identityShort(event.identity))} · ${statusLabel(event.status)}${event.cancel ? ` · ${escapeHtml(event.cancel.reason)}` : ""}</code>
        </div>`)
      .join("");
    showDialog({
      eyebrow: "HISTORY EVIDENCE · READ ONLY",
      title: `${group.objectName} · 历史 trace`,
      body: `
        <div class="detail-stack">
          <div class="detail-grid">
            <div class="detail-block wide">
              <span class="detail-block-label">TRACE IDENTITY</span>
              <code>${escapeHtml(group.traceId)}</code>
              <p>Generation ${String(group.generation).padStart(2, "0")} · ${escapeHtml(group.trigger?.label || "历史查询")} · ${escapeHtml(group.trigger?.actor || "System")}</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">EVIDENCE STATE</span>
              <strong>${accepted} 接受 · ${canceled} 取消</strong>
              <p>旧请求已归档，只读访问，不参与当前在途状态。</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">ARCHIVED REASON</span>
              <strong>${escapeHtml(group.archivedReason || "历史查询已完成")}</strong>
              <p>取消一个分支不会删除同 trace 的其他证据。</p>
            </div>
            <div class="detail-block wide">
              <span class="detail-block-label">BRANCH LEDGER</span>
              ${rows || "<p>暂无分支证据</p>"}
            </div>
          </div>
        </div>`,
    });
  }

  function showIdentityInfo() {
    const duplicates = state.duplicateRequestIds;
    showDialog({
      eyebrow: "IDENTITY & RESUME POLICY",
      title: "重复 ID 为什么不会被合并",
      body: `
        <div class="detail-stack">
          <div class="detail-grid">
            <div class="detail-block wide">
              <span class="detail-block-label">COMPOUND KEY</span>
              <strong>traceId + requestId + attemptId + branch</strong>
              <p>同一个 requestId 重试时会得到新的 attemptId。恢复核对逐身份应用状态，绝不按 requestId 聚合。</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">PAGE RESUME</span>
              <strong>在途身份重新核对</strong>
              <p>页面隐藏不会丢弃请求；恢复时提交未完成身份并比较版本。</p>
            </div>
            <div class="detail-block">
              <span class="detail-block-label">SCOPED CANCELLATION</span>
              <strong>取消只作用于当前分支</strong>
              <p>取消事件写入独立原因票据，其他分支继续完成并保留证据。</p>
            </div>
            <div class="detail-block wide">
              <span class="detail-block-label">DUPLICATE REQUEST IDS DETECTED</span>
              <strong>${duplicates.length} 组</strong>
              <p>${duplicates.map((item) => `${escapeHtml(item.requestId)} (${item.count} attempts)`).join(" · ") || "当前未检测到重复 requestId"}</p>
            </div>
          </div>
        </div>`,
    });
  }

  function showDialog({ eyebrow, title, body }) {
    $("dialogEyebrow").textContent = eyebrow;
    $("dialogTitle").textContent = title;
    $("dialogBody").innerHTML = body;
    $("dialogBackdrop").hidden = false;
    document.body.classList.add("dialog-open");
  }

  function closeDialog() {
    $("dialogBackdrop").hidden = true;
    $("cancelBackdrop").hidden = true;
    state.cancelTarget = null;
    if (!document.querySelector(".dialog-backdrop:not([hidden])")) document.body.classList.remove("dialog-open");
  }

  function openCancelDialog(branchKey) {
    const branch = state.active?.branches.find((item) => item.key === branchKey && item.event.status === "running");
    if (!branch) return;
    state.cancelTarget = branchKey;
    $("cancelIntro").textContent = `对象 ${state.active.objectName} · ${branch.definition.path}。只会中止「${branch.definition.label}」分支。`;
    $("cancelScopeText").textContent = `影响范围：${branch.definition.label} · ${identityShort(branch.identity)}`;
    $("cancelReason").value = "用户主动中止该分支";
    $("cancelNote").value = "保留其他分支证据，仅进入历史。";
    $("cancelBackdrop").hidden = false;
    document.body.classList.add("dialog-open");
  }

  function submitCancel(event) {
    event.preventDefault();
    const branchKey = state.cancelTarget;
    if (!branchKey) return closeDialog();
    const reason = `${$("cancelReason").value}：${$("cancelNote").value.trim() || "无补充说明"}`;
    closeDialog();
    cancelOneBranch(branchKey, reason);
  }

  function showToast(title, detail, type = "success", duration = 3600) {
    const stack = $("toastStack");
    const toast = document.createElement("div");
    const mark = type === "error" ? "×" : type === "warn" ? "!" : "✓";
    toast.className = `toast ${type}`;
    toast.dataset.toastId = String(++state.toastSeq);
    toast.innerHTML = `<span class="toast-mark">${mark}</span><div class="toast-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span></div>`;
    stack.appendChild(toast);
    while (stack.children.length > 3) stack.firstElementChild?.remove();
    window.setTimeout(() => toast.remove(), duration);
  }

  function bindInteractions() {
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const objectButton = target.closest("[data-object-id]");
      if (objectButton) {
        handleObjectSelect(objectButton.dataset.objectId);
        return;
      }
      const conditionButton = target.closest("[data-condition-key]");
      if (conditionButton) {
        handleConditionSelect(conditionButton.dataset.conditionKey, conditionButton.dataset.conditionValue);
        return;
      }
      const cancelButton = target.closest("[data-cancel-branch]");
      if (cancelButton) {
        event.stopPropagation();
        openCancelDialog(cancelButton.dataset.cancelBranch);
        return;
      }
      const openEventButton = target.closest("[data-open-event]");
      if (openEventButton) {
        event.stopPropagation();
        const requestEvent = state.eventsById.get(openEventButton.dataset.openEvent);
        if (requestEvent) showEventDetail(requestEvent);
        return;
      }
      const historyButton = target.closest("[data-open-history]");
      if (historyButton) {
        event.stopPropagation();
        const group = state.history.find((item) => item.traceId === historyButton.dataset.openHistory);
        if (group) showHistoryDetail(group);
        return;
      }
      const historyItem = target.closest("[data-history-trace]");
      if (historyItem) {
        const group = state.history.find((item) => item.traceId === historyItem.dataset.historyTrace);
        if (group) showHistoryDetail(group);
        return;
      }
      const reasonTab = target.closest("[data-filter]");
      if (reasonTab) {
        state.reasonFilter = reasonTab.dataset.filter;
        renderReasons();
        return;
      }
      const resolveButton = target.closest("[data-resolve-reason]");
      if (resolveButton) {
        event.stopPropagation();
        resolveReason(resolveButton.dataset.resolveReason);
        return;
      }
      const locateButton = target.closest("[data-locate-reason]");
      if (locateButton) {
        event.stopPropagation();
        locateReason(locateButton.dataset.locateReason);
        return;
      }
      if (target.closest("[data-close-dialog]")) {
        closeDialog();
        return;
      }
      if (target.closest("[data-close-cancel]")) {
        closeDialog();
      }
    });

    $("refreshBtn").addEventListener("click", manualRefresh);
    $("reconcileBtn").addEventListener("click", () => reconcileInFlight("页面恢复"));
    $("versionBtn").addEventListener("click", compareVersion);
    $("traceInfoBtn").addEventListener("click", showIdentityInfo);
    $("cancelForm").addEventListener("submit", submitCancel);
    $("dialogBackdrop").addEventListener("click", (event) => {
      if (event.target === $("dialogBackdrop")) closeDialog();
    });
    $("cancelBackdrop").addEventListener("click", (event) => {
      if (event.target === $("cancelBackdrop")) closeDialog();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDialog();
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        manualRefresh();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        state.hiddenAt = Date.now();
        state.hiddenInFlight = currentRunning().map((branch) => branch.identity);
        return;
      }
      if (state.hiddenAt) {
        const hiddenFor = Date.now() - state.hiddenAt;
        const hiddenInFlight = state.hiddenInFlight;
        state.hiddenAt = 0;
        state.hiddenInFlight = [];
        if (hiddenFor > 250) {
          reconcileInFlight("页面恢复", hiddenInFlight);
        }
      }
    });
    window.addEventListener("pagehide", () => {
      state.hiddenAt = Date.now();
      state.hiddenInFlight = currentRunning().map((branch) => branch.identity);
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        reconcileInFlight("页面恢复");
      }
    });
    window.setInterval(() => {
      if (currentRunning().length) {
        renderHero();
        renderStats();
        renderRibbon();
      }
    }, 1200);
  }

  init();
})();









