export const TX_STATUS = {
  ready: "ready",
  running: "running",
  committed: "committed",
  canceled: "canceled",
  failed: "failed",
};

export const STEP_STATUS = {
  queued: "queued",
  staging: "staging",
  staged: "staged",
  committed: "committed",
  rolled_back: "rolled_back",
  untouched: "untouched",
};

const OUTCOME = {
  staged: "staged",
  committed: "committed",
  rolledBack: "rolled_back",
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function copyVersions(versions) {
  return { ...versions };
}

export class CacheTransaction {
  constructor(plan, baseline, options = {}) {
    if (!plan?.executable || plan.status !== "ready") {
      throw new Error("blocked plan cannot start a transaction");
    }
    if (!Array.isArray(plan.updates) || plan.updates.length === 0) {
      throw new Error("plan has no modules to replace");
    }
    this.plan = clone(plan);
    this.id = plan.transactionId;
    this.baseline = copyVersions(baseline);
    this.working = copyVersions(baseline);
    this.status = TX_STATUS.ready;
    this.reason = "";
    this.audit = [];
    this.clock = options.now || (() => new Date().toISOString());
    this.steps = plan.updates.map((update) => ({
      module: update.module,
      moduleName: update.moduleName,
      fromVersion: update.fromVersion,
      toVersion: update.toVersion,
      businessNo: update.businessNo,
      source: update.source,
      reason: update.reason,
      status: STEP_STATUS.queued,
      outcome: "",
    }));
  }

  get doneCount() {
    return this.steps.filter((step) => step.status === STEP_STATUS.staged || step.status === STEP_STATUS.committed).length;
  }

  get progress() {
    if (this.status === TX_STATUS.committed) return 100;
    if (this.steps.length === 0) return 0;
    return Math.round((this.doneCount / this.steps.length) * 100);
  }

  beginNext() {
    if (this.status === TX_STATUS.ready) {
      this.status = TX_STATUS.running;
    }
    if (this.status !== TX_STATUS.running) {
      throw new Error(`transaction is ${this.status}`);
    }
    if (this.steps.some((step) => step.status === STEP_STATUS.staging)) {
      throw new Error("a step is already staging");
    }
    const step = this.steps.find((item) => item.status === STEP_STATUS.queued);
    if (!step) {
      throw new Error("all steps have started");
    }
    step.status = STEP_STATUS.staging;
    return clone(step);
  }

  completeStep(module) {
    if (this.status !== TX_STATUS.running) {
      throw new Error(`transaction is ${this.status}`);
    }
    const step = this.steps.find((item) => item.module === module);
    if (!step) throw new Error(`unknown step ${module}`);
    if (step.status !== STEP_STATUS.staging) {
      throw new Error(`step ${module} is ${step.status}, not staging`);
    }
    step.status = STEP_STATUS.staged;
    step.outcome = OUTCOME.staged;
    this.working[module] = step.toVersion;
    this.audit.push(this.auditRecord(step, OUTCOME.staged));
  }

  commit() {
    if (this.status !== TX_STATUS.running) {
      throw new Error(`transaction is ${this.status}`);
    }
    if (this.steps.some((step) => step.status !== STEP_STATUS.staged)) {
      throw new Error("not all steps have completed");
    }
    this.status = TX_STATUS.committed;
    for (const step of this.steps) {
      step.status = STEP_STATUS.committed;
      step.outcome = OUTCOME.committed;
    }
    for (const record of this.audit) {
      record.outcome = OUTCOME.committed;
    }
    return this.result();
  }

  cancel() {
    if (![TX_STATUS.committed, TX_STATUS.canceled, TX_STATUS.failed].includes(this.status)) {
      this.rollback(TX_STATUS.canceled, "用户取消切换");
    }
    return this.result();
  }

  fail(reason = "本地缓存写入失败") {
    if (![TX_STATUS.committed, TX_STATUS.canceled, TX_STATUS.failed].includes(this.status)) {
      this.rollback(TX_STATUS.failed, reason);
    }
    return this.result();
  }

  rollback(status, reason) {
    this.status = status;
    this.reason = reason;
    this.working = copyVersions(this.baseline);
    for (const step of this.steps) {
      if (step.status === STEP_STATUS.queued) {
        step.status = STEP_STATUS.untouched;
        step.outcome = "not_started";
      } else if (step.status === STEP_STATUS.staging || step.status === STEP_STATUS.staged) {
        step.status = STEP_STATUS.rolled_back;
        step.outcome = OUTCOME.rolledBack;
      }
    }
    for (const record of this.audit) {
      if (record.outcome !== OUTCOME.committed) {
        record.outcome = OUTCOME.rolledBack;
      }
    }
  }

  result() {
    const affected = this.steps.map((step) => step.module);
    const restored = this.steps.filter((step) => step.status === STEP_STATUS.rolled_back).map((step) => step.module);
    const untouched = this.steps.filter((step) => step.status === STEP_STATUS.untouched).map((step) => step.module);
    const active = this.status === TX_STATUS.committed
      ? copyVersions(this.working)
      : copyVersions(this.baseline);
    return {
      transactionId: this.id,
      status: this.status,
      reason: this.reason,
      active,
      baseline: copyVersions(this.baseline),
      staging: copyVersions(this.working),
      steps: clone(this.steps),
      audit: clone(this.audit),
      affected,
      restored,
      untouched,
      progress: this.progress,
    };
  }

  auditRecord(step, outcome) {
    return {
      transactionId: this.id,
      module: step.module,
      moduleName: step.moduleName,
      fromVersion: step.fromVersion,
      toVersion: step.toVersion,
      businessNo: step.businessNo,
      source: step.source,
      reason: step.reason,
      outcome,
      at: this.clock(),
    };
  }
}

export function compareVersions(left, right) {
  const parse = (raw) => {
    const clean = String(raw || "").replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map((part) => Number.parseInt(part, 10) || 0);
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] < b[index]) return -1;
    if (a[index] > b[index]) return 1;
  }
  return 0;
}

export function relationLabel(value) {
  if (value < 0) return "较当前更新";
  if (value > 0) return "较当前更旧";
  return "与当前相同";
}
