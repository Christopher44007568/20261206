export class CleanupApiClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || "").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
  }

  async request(path, options = {}) {
    if (typeof this.fetchImpl !== "function") {
      throw new Error("当前环境没有可用的 fetch 实现");
    }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...(options.headers || {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let body = null;
    const text = await response.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { rawText: text };
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      body,
      headers: response.headers,
      replayKey: body?.replayKey || null,
    };
  }

  getScript() {
    return this.request("/api/cleanup/script");
  }

  submitBranch(payload) {
    return this.request("/api/cleanup/branches", { method: "POST", body: payload });
  }

  replay(replayKey) {
    return this.request(`/api/cleanup/replay/${encodeURIComponent(replayKey)}`);
  }

  resetMock() {
    return this.request("/api/cleanup/reset", { method: "POST" });
  }
}

function stableBranchId(timerId) {
  return `BR-${String(timerId).replace(/[^A-Za-z0-9_.-]+/g, "-")}`;
}

function outcomeForType(type, fallback = "info") {
  if (type.includes("succeeded")) return "success";
  if (type.includes("failed") || type.includes("duplicate")) return "failure";
  if (type.includes("required")) return "blocked";
  if (type.includes("blocked")) return "blocked";
  return fallback;
}

export class CleanupWorkflow {
  constructor(options = {}) {
    this.registry = options.registry;
    this.api = options.api || new CleanupApiClient(options.apiOptions || {});
    this.now = options.now || (() => Date.now());
    this.runId = options.runId || `RUN-${new Date(this.now()).toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}`;
    this.storage = options.storage || null;
    this.audit = [];
    this.branches = new Map();
    this.listeners = new Set();
    this.auditSequence = 0;
    this.requestSequence = 0;
    this.serverScript = null;
    this.restoredAudit = [];
    this.restore();
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of this.listeners) listener(event);
  }

  timestamp() {
    return new Date(this.now()).toISOString();
  }

  log(type, message, details = {}) {
    const event = {
      seq: (this.auditSequence += 1),
      at: this.timestamp(),
      runId: this.runId,
      type,
      outcome: details.outcome || outcomeForType(type),
      message,
      ...details,
    };
    delete event.outcome;
    event.outcome = details.outcome || outcomeForType(type);
    this.audit.push(event);
    this.persistAudit();
    this.emit({ type: "audit", event });
    return event;
  }

  persistAudit() {
    if (!this.storage || typeof this.storage.setItem !== "function") return;
    try {
      this.storage.setItem("timer-cleanup-audit-v1", JSON.stringify({
        runId: this.runId,
        savedAt: this.timestamp(),
        events: this.audit.slice(-200),
      }));
    } catch {}
  }

  restore() {
    if (!this.storage || typeof this.storage.getItem !== "function") return;
    try {
      const raw = this.storage.getItem("timer-cleanup-audit-v1");
      if (!raw) return;
      const parsed = JSON.parse(raw);
      this.restoredAudit = Array.isArray(parsed.events) ? parsed.events : [];
    } catch {}
  }

  getRestoredAudit() {
    return this.restoredAudit;
  }

  async loadScript() {
    try {
      const response = await this.api.getScript();
      this.serverScript = response.ok ? response.body : null;
      return response;
    } catch (error) {
      this.serverScript = null;
      return { ok: false, status: 0, body: { status: "error", message: error.message } };
    }
  }

  pinTimer(timerId, pinned = true) {
    if (pinned) {
      for (const record of this.registry.list()) {
        if (record.id !== timerId) record.pinned = false;
      }
    }
    const record = this.registry.pin(timerId, pinned);
    this.log("pin-changed", pinned ? `已固定 ${record.id}，可按向导逐步清理` : `已取消固定 ${record.id}`, {
      timerId: record.id,
      pinned,
      branchId: stableBranchId(record.id),
    });
    return record;
  }

  detect() {
    return this.registry.detect();
  }

  getBranch(timerId) {
    const id = stableBranchId(timerId);
    if (!this.branches.has(id)) {
      this.branches.set(id, {
        id,
        timerId,
        status: "pending",
        phase: "local",
        attempts: [],
        replayKeys: [],
        lastError: null,
        serverRecordId: null,
        updatedAt: this.timestamp(),
      });
    }
    return this.branches.get(id);
  }

  branchesList() {
    return [...this.branches.values()].map((branch) => ({ ...branch, attempts: [...branch.attempts], replayKeys: [...branch.replayKeys] }));
  }

  auditSummary() {
    const counts = { total: this.audit.length, success: 0, failure: 0, blocked: 0, info: 0 };
    for (const event of this.audit) counts[event.outcome] = (counts[event.outcome] || 0) + 1;
    return counts;
  }

  async cleanupTimer(timerId, options = {}) {
    const record = this.registry.get(timerId);
    if (!record) {
      this.log("cleanup-missing", `清理失败：找不到定时器 ${timerId}`, { timerId, outcome: "failure" });
      return { ok: false, code: "timer-not-found" };
    }

    const branch = this.getBranch(timerId);
    if (record.status === "cleaned") {
      this.log("duplicate-cleanup-blocked", `重复清理 ${record.id} 未执行，不计成功`, {
        timerId, branchId: branch.id, outcome: "blocked", code: "already-cleaned",
      });
      return { ok: false, code: "already-cleaned", duplicate: true, branch: this.snapshotBranch(branch), record };
    }
    if (record.status === "stopped-externally") {
      this.log("duplicate-cleanup-blocked", `${record.id} 已被其他代码停止；重复清理不报成功`, {
        timerId, branchId: branch.id, outcome: "blocked", code: "already-stopped-external",
      });
      return { ok: false, code: "already-stopped-external", duplicate: true, branch: this.snapshotBranch(branch), record };
    }
    if (record.status === "fired") {
      this.log("duplicate-cleanup-blocked", `${record.id} 的一次性回调已完成；再次清理不报成功`, {
        timerId, branchId: branch.id, outcome: "blocked", code: "already-fired",
      });
      return { ok: false, code: "already-fired", duplicate: true, branch: this.snapshotBranch(branch), record };
    }

    if (this.registry.requiresConfirmation(record) && !options.confirmed) {
      branch.status = "confirmation-required";
      branch.updatedAt = this.timestamp();
      this.log("confirmation-required", `${record.id} 被 ${record.externalHolders.map((holder) => holder.name).join("、")} 持有，需用户确认`, {
        timerId, branchId: branch.id, outcome: "blocked", externalHolders: record.externalHolders,
      });
      return { ok: false, code: "confirmation-required", needsConfirmation: true, branch: this.snapshotBranch(branch), record };
    }

    this.log("cleanup-requested", `开始逐步清理 ${record.id}（${record.kindLabel} · ${record.ownerName}）`, {
      timerId, branchId: branch.id, kind: record.kind, ownerId: record.ownerId,
      creationLocation: record.creation.location, expectedCleanup: record.expectedCleanup,
      confirmed: Boolean(options.confirmed),
    });

    const stopResult = this.registry.stop(record.id, {
      source: options.source || "wizard",
      actor: options.actor || "user",
      confirmed: Boolean(options.confirmed),
    });
    if (!stopResult.ok) {
      branch.status = "failed";
      branch.phase = "local";
      branch.lastError = { code: stopResult.code, message: stopResult.message };
      branch.updatedAt = this.timestamp();
      this.log("local-cleanup-failed", `${record.id} 本地取消失败：${stopResult.message}`, {
        timerId, branchId: branch.id, outcome: "failure", errorCode: stopResult.code,
      });
      return { ok: false, code: stopResult.code, branch: this.snapshotBranch(branch), record };
    }

    this.log("local-timer-stopped", `${record.id} 已调用 ${record.expectedCleanup.method}，本地任务停止`, {
      timerId, branchId: branch.id, outcome: "success", handle: String(record.handle),
      cleanupPoint: record.expectedCleanup.label,
    });

    branch.phase = "verify";
    branch.status = "verifying";
    branch.updatedAt = this.timestamp();
    return this.submitBranchAttempt(branch, record, { isRetry: false });
  }

  snapshotBranch(branch) {
    return { ...branch, attempts: [...branch.attempts], replayKeys: [...branch.replayKeys] };
  }

  buildBranchPayload(branch, record, attemptNumber) {
    return {
      runId: this.runId,
      branchId: branch.id,
      timerId: record.id,
      kind: record.kind,
      phase: branch.phase,
      attempt: attemptNumber,
      requestId: `${this.runId}:${branch.id}:attempt-${attemptNumber}:${++this.requestSequence}`,
      replayKey: branch.replayKeys.at(-1) || `CLIENT-${branch.id}`,
      localStopped: record.status === "cleaned",
      timer: {
        id: record.id,
        label: record.label,
        kind: record.kind,
        ownerId: record.ownerId,
        ownerName: record.ownerName,
        delay: record.delay,
      },
      creation: record.creation,
      expectedCleanup: record.expectedCleanup,
      externalHolders: record.externalHolders,
    };
  }

  async submitBranchAttempt(branch, record, options = {}) {
    const attemptNumber = branch.attempts.length + 1;
    const payload = this.buildBranchPayload(branch, record, attemptNumber);
    let response;
    try {
      response = await this.api.submitBranch(payload);
    } catch (error) {
      branch.status = "failed";
      branch.lastError = { code: "network-error", message: error.message, retryable: true };
      branch.attempts.push({ at: this.timestamp(), attempt: attemptNumber, phase: branch.phase, ok: false, error: error.message });
      branch.updatedAt = this.timestamp();
      this.log("cleanup-branch-failed", `${branch.id} 服务端记录失败：${error.message}；本地清理结果保留，可只重试该分支`, {
        timerId: record.id, branchId: branch.id, outcome: "failure", attempt: attemptNumber,
        errorCode: "network-error", retryable: true, isRetry: Boolean(options.isRetry),
      });
      this.emit({ type: "branch-updated", branch: this.snapshotBranch(branch) });
      return { ok: false, code: "server-unavailable", retryable: true, branch: this.snapshotBranch(branch) };
    }

    const body = response.body || {};
    const attempt = {
      at: this.timestamp(),
      attempt: attemptNumber,
      phase: branch.phase,
      ok: response.ok && body.status === "ok",
      httpStatus: response.status,
      code: body.code || null,
      message: body.message || "",
      replayKey: body.replayKey || null,
      response: body,
      isRetry: Boolean(options.isRetry),
    };
    branch.attempts.push(attempt);
    if (body.replayKey && !branch.replayKeys.includes(body.replayKey)) branch.replayKeys.push(body.replayKey);
    branch.updatedAt = this.timestamp();

    if (attempt.ok) {
      branch.status = "succeeded";
      branch.lastError = null;
      branch.serverRecordId = body.recordId || body.branch?.recordId || null;
      this.log("cleanup-branch-succeeded", body.message || `${branch.id} 清理分支成功并留下可追踪记录`, {
        timerId: record.id, branchId: branch.id, outcome: "success", attempt: attemptNumber,
        serverRecordId: branch.serverRecordId, replayKey: body.replayKey || null, isRetry: Boolean(options.isRetry),
      });
      this.emit({ type: "branch-updated", branch: this.snapshotBranch(branch) });
      return { ok: true, branch: this.snapshotBranch(branch), response };
    }

    branch.status = "failed";
    branch.lastError = {
      code: body.code || `HTTP_${response.status}`,
      message: body.message || `Mock server 返回 ${response.status}`,
      status: response.status,
      retryable: body.retryable !== false && response.status >= 500,
      replayKey: body.replayKey || null,
    };
    this.log("cleanup-branch-failed", `${branch.id} 清理分支失败：${branch.lastError.code} ${branch.lastError.message}`, {
      timerId: record.id, branchId: branch.id, outcome: "failure", attempt: attemptNumber,
      errorCode: branch.lastError.code, httpStatus: response.status, replayKey: branch.lastError.replayKey,
      retryable: branch.lastError.retryable, isRetry: Boolean(options.isRetry),
    });
    this.emit({ type: "branch-updated", branch: this.snapshotBranch(branch) });
    return { ok: false, code: branch.lastError.code, retryable: branch.lastError.retryable, branch: this.snapshotBranch(branch), response };
  }

  async retryBranch(branchId, options = {}) {
    const branch = [...this.branches.values()].find((item) => item.id === branchId || item.timerId === branchId);
    if (!branch) {
      this.log("retry-missing", `重试失败：找不到分支 ${branchId}`, { outcome: "failure", branchId });
      return { ok: false, code: "branch-not-found" };
    }
    if (branch.status !== "failed") {
      this.log("retry-skipped", `分支 ${branch.id} 当前状态为 ${branch.status}，不重复补做`, {
        branchId: branch.id, timerId: branch.timerId, outcome: "blocked",
      });
      return { ok: false, code: "not-failed-branch", branch: this.snapshotBranch(branch) };
    }

    const record = this.registry.get(branch.timerId);
    if (!record) {
      branch.status = "failed";
      branch.lastError = { code: "timer-missing", message: `定时器 ${branch.timerId} 已不在注册表` };
      this.log("retry-failed", `分支 ${branch.id} 无法重试：定时器记录缺失`, {
        branchId: branch.id, timerId: branch.timerId, outcome: "failure",
      });
      return { ok: false, code: "timer-missing", branch: this.snapshotBranch(branch) };
    }

    if (branch.phase === "local" || record.status === "active") {
      this.log("retry-started", `仅补做本地失败分支 ${branch.id}（${record.id}）`, {
        branchId: branch.id, timerId: record.id, phase: "local", outcome: "info",
      });
      return this.cleanupTimer(record.id, { ...options, confirmed: true, retry: true });
    }

    this.log("retry-started", `仅补做服务端校验失败分支 ${branch.id}（${record.id}），不重复停止定时器`, {
      branchId: branch.id, timerId: record.id, phase: "verify", outcome: "info",
      previousAttempts: branch.attempts.length,
    });
    return this.submitBranchAttempt(branch, record, { isRetry: true });
  }

  async retryFailedBranches(options = {}) {
    const targets = [...this.branches.values()]
      .filter((branch) => branch.status === "failed")
      .filter((branch) => !options.branchId || branch.id === options.branchId || branch.timerId === options.branchId)
      .map((branch) => branch.id);

    if (targets.length === 0) {
      this.log("retry-batch-empty", "当前没有失败分支；成功分支不会重复执行", { outcome: "info" });
      return { ok: true, requested: [], results: [], succeeded: [], failed: [] };
    }

    this.log("retry-batch-started", `开始重试 ${targets.length} 个失败分支：${targets.join(", ")}`, {
      outcome: "info", branchIds: targets,
    });
    const results = [];
    for (const branchId of targets) {
      results.push(await this.retryBranch(branchId, options));
    }
    const succeeded = results.filter((result) => result.ok).map((result) => result.branch?.id).filter(Boolean);
    const failed = results.filter((result) => !result.ok).map((result) => result.branch?.id || result.code);
    this.log("retry-batch-finished", `重试完成：成功补做 ${succeeded.length} 个，仍失败 ${failed.length} 个；未触碰成功分支`, {
      outcome: failed.length ? "failure" : "success", requested: targets, succeeded, failed,
    });
    this.emit({ type: "retry-batch", requested: targets, succeeded, failed });
    return { ok: failed.length === 0, requested: targets, results, succeeded, failed };
  }

  async replayResult(replayKey) {
    if (!replayKey) return { ok: false, code: "missing-replay-key", message: "缺少回放键" };
    let response;
    try {
      response = await this.api.replay(replayKey);
    } catch (error) {
      this.log("result-replay-failed", `回放 ${replayKey} 失败：${error.message}`, {
        replayKey, outcome: "failure", errorCode: "network-error",
      });
      return { ok: false, code: "network-error", message: error.message };
    }
    this.log("result-replayed", `已从 Go mock 回放同一结果：${replayKey}（HTTP ${response.status}）`, {
      replayKey, httpStatus: response.status, outcome: response.ok ? "success" : "failure",
      body: response.body,
    });
    return response;
  }

  resetRun() {
    this.audit = [];
    this.branches.clear();
    this.auditSequence = 0;
    this.requestSequence = 0;
    this.restoredAudit = [];
    this.runId = `RUN-${new Date(this.now()).toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
    if (this.storage && typeof this.storage.removeItem === "function") {
      try {
        this.storage.removeItem("timer-cleanup-audit-v1");
      } catch {}
    }
    this.log("run-reset", "清理记录已开始新的追踪轮次", { outcome: "info" });
  }
}
