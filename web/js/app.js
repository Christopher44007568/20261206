import { defaultStorage } from "./storage.js";
import { ManifestOrchestrator } from "./orchestrator.js";
import { POLICY, POLICIES, KIND, sortedCapabilities } from "./policies.js";
import { SimulatorClient } from "./api.js";

const storage = defaultStorage();
// Same-origin by default: the Go simulator serves both the UI and /api,
// so the UI works regardless of the port chosen via SIMULATOR_ADDR.
const client = new SimulatorClient("");

const state = {
  entryId: "entry-a",
  orchestrator: new ManifestOrchestrator(storage, { entryId: "entry-a" }),
  online: navigator.onLine,
};

const $ = (selector) => document.querySelector(selector);

function setEntry(entryId) {
  state.entryId = entryId;
  state.orchestrator = new ManifestOrchestrator(storage, { entryId });
  $("#entry-badge").textContent = entryId;
  renderAll();
}

function policyLabel(policy) {
  return {
    [POLICY.VIEWABLE]: "可查看",
    [POLICY.EDITABLE]: "可编辑",
    [POLICY.DEFERRED]: "必须延后",
  }[policy];
}

function renderStatus() {
  $("#network-status").textContent = state.online ? "在线" : "离线";
  $("#network-status").className = state.online ? "badge online" : "badge offline";
  const manifest = state.orchestrator.loadManifest();
  $("#manifest-version").textContent = `清单 v${manifest.version} · 缓存 v${manifest.cachedVersion}`;
  $("#draft-count").textContent = `本地草稿 ${state.orchestrator.listDrafts().length} 份`;
  $("#conflict-count").textContent = `矛盾结果 ${state.orchestrator.listConflicts().length} 条`;
}

function renderManifest() {
  const manifest = state.orchestrator.loadManifest();
  const host = $("#capability-list");
  host.innerHTML = "";
  for (const capability of sortedCapabilities(manifest)) {
    const row = document.createElement("tr");
    const kindCell = document.createElement("td");
    kindCell.textContent = capability.kind === KIND.PAGE ? "页面" : "操作";
    const nameCell = document.createElement("td");
    nameCell.textContent = `${capability.name} (${capability.id})`;
    const policyCell = document.createElement("td");
    const select = document.createElement("select");
    select.dataset.capability = capability.id;
    for (const policy of POLICIES) {
      const option = document.createElement("option");
      option.value = policy;
      option.textContent = policyLabel(policy);
      if (capability.policy === policy) option.selected = true;
      select.append(option);
    }
    select.addEventListener("change", onPolicyChange);
    policyCell.append(select);
    const draftCell = document.createElement("td");
    const draft = state.orchestrator.getDraft(capability.id);
    draftCell.textContent = draft ? `草稿 r${draft.revision}` : "—";
    row.append(kindCell, nameCell, policyCell, draftCell);
    host.append(row);
  }
}

function onPolicyChange(event) {
  const capabilityId = event.target.dataset.capability;
  const policy = event.target.value;
  try {
    state.orchestrator.setPolicies([{ id: capabilityId, policy }], {
      entryId: state.entryId,
      message: `ui-policy:${capabilityId}`,
    });
    flash(`已更新 ${capabilityId} → ${policyLabel(policy)}，草稿保持不变`);
  } catch (error) {
    flash(error.message, true);
  }
  renderAll();
}

function renderDrafts() {
  const host = $("#draft-list");
  host.innerHTML = "";
  const drafts = state.orchestrator.listDrafts();
  if (!drafts.length) {
    host.innerHTML = "<li class=\"empty\">暂无离线草稿</li>";
    return;
  }
  for (const draft of drafts) {
    const item = document.createElement("li");
    item.textContent = `${draft.id} · r${draft.revision} · 由 ${draft.updatedBy} 更新`;
    host.append(item);
  }
}

function renderQueue() {
  const host = $("#queue-list");
  host.innerHTML = "";
  const queue = state.orchestrator.listQueue();
  if (!queue.length) {
    host.innerHTML = "<li class=\"empty\">暂无延后操作</li>";
    return;
  }
  for (const operation of queue) {
    const item = document.createElement("li");
    item.className = `queue-item status-${operation.status}`;
    const reason = operation.blockingReason ? `（${operation.blockingReason}）` : "";
    item.textContent = `${operation.capabilityId} · ${operation.status}${reason} · ${operation.createdBy}`;
    host.append(item);
  }
}

function renderPreview() {
  const preview = state.orchestrator.recoveryPreview();
  const host = $("#recovery-preview");
  const rows = [...preview.pages, ...preview.operations].map((entry) => {
    const scope = entry.deferred
      ? "恢复后仍需延后"
      : entry.editable
        ? "恢复后可编辑并同步"
        : entry.viewable
          ? "恢复后仅可查看"
          : "不可用";
    return `<tr><td>${entry.kind}</td><td>${entry.id}</td><td>${policyLabel(entry.policy)}</td><td>${scope}</td><td>${entry.hasDraft ? "有草稿" : "—"}</td></tr>`;
  });
  host.innerHTML = `
    <table class="preview-table">
      <thead><tr><th>类型</th><th>能力</th><th>断网策略</th><th>恢复网络后范围</th><th>草稿</th></tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>
    <p class="hint">可编辑页面 ${preview.summary.editablePages} · 可查看页面 ${preview.summary.viewablePages} · 延后操作 ${preview.summary.deferredOperations} · 待同步草稿 ${preview.draftsToSync}</p>
  `;
}

function renderHistory() {
  const host = $("#history-list");
  const history = state.orchestrator.listHistory();
  host.innerHTML = "";
  for (const entry of [...history].reverse()) {
    const item = document.createElement("li");
    item.textContent = `v${entry.version} · ${entry.message} · ${entry.entryId} · ${entry.updatedAt}`;
    host.append(item);
  }
}

function renderConflicts() {
  const host = $("#conflict-list");
  const conflicts = state.orchestrator.listConflicts();
  host.innerHTML = "";
  if (!conflicts.length) {
    host.innerHTML = "<li class=\"empty\">暂无矛盾结果</li>";
    return;
  }
  for (const conflict of conflicts) {
    const item = document.createElement("li");
    item.className = "conflict-item";
    item.innerHTML = `
      <strong>${conflict.capabilityId}</strong> · ${conflict.resolution}
      <div>本地来源: ${conflict.localSource ? `r${conflict.localSource.revision}` : "无"}</div>
      <div>远端来源: ${conflict.remoteSource.message || conflict.remoteSource.serverPolicy || "拒绝"}</div>
    `;
    host.append(item);
  }
}

function renderAll() {
  renderStatus();
  renderManifest();
  renderDrafts();
  renderQueue();
  renderPreview();
  renderHistory();
  renderConflicts();
}

function flash(message, isError = false) {
  const host = $("#flash");
  host.textContent = message;
  host.className = isError ? "flash error" : "flash";
}

function bindEvents() {
  document.querySelectorAll("[data-entry]").forEach((button) => {
    button.addEventListener("click", () => setEntry(button.dataset.entry));
  });

  $("#btn-save-draft").addEventListener("click", () => {
    const capabilityId = $("#draft-capability").value.trim();
    const text = $("#draft-payload").value.trim();
    if (!capabilityId || !text) return flash("请填写能力 ID 和草稿内容", true);
    try {
      state.orchestrator.saveDraft(capabilityId, { text });
      flash(`草稿已保存到 ${capabilityId}，清单修改不会删除它`);
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  $("#btn-enqueue").addEventListener("click", () => {
    const capabilityId = $("#queue-capability").value.trim();
    if (!capabilityId) return flash("请填写操作能力 ID", true);
    try {
      const operation = state.orchestrator.enqueueOperation(capabilityId, {
        requestedBy: state.entryId,
      });
      flash(`操作已入队：${operation.status} / ${operation.blockingReason}`);
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  $("#btn-complete").addEventListener("click", () => {
    const operationId = $("#complete-op").value.trim();
    if (!operationId) return flash("请填写操作 ID", true);
    try {
      state.orchestrator.markCompleted(operationId);
      flash(`操作 ${operationId} 已完成`);
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  $("#btn-rollback").addEventListener("click", () => {
    const version = Number($("#rollback-version").value);
    if (!Number.isInteger(version)) return flash("请填写历史版本号", true);
    try {
      const changes = state.orchestrator.changesSince(version);
      const detail = changes
        .map((change) => `${change.id}: ${change.type} ${change.from ?? "∅"}→${change.to ?? "∅"}`)
        .join("；") || "无变化";
      const ok = window.confirm(`回退到 v${version}，旧版之后的变化：\n${detail}\n\n确认回退？草稿和队列会保留。`);
      if (!ok) return;
      const result = state.orchestrator.rollback(version, { entryId: state.entryId });
      flash(`已回退到 v${result.restoredTo}，列出的 ${result.changes.length} 项变化已还原`);
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  $("#btn-resume").addEventListener("click", () => {
    const result = state.orchestrator.resumeOnline();
    flash(`恢复在线：${result.resumed.length} 项进入待同步，${result.stillPending.length} 项仍在允许范围之外`);
    renderAll();
  });

  $("#btn-check-version").addEventListener("click", async () => {
    try {
      const manifest = state.orchestrator.loadManifest();
      const report = await client.sync(manifest.cachedVersion);
      const local = state.orchestrator.locateVersionMismatch(
        report.serverVersion,
        report.capabilities,
      );
      if (!local.mismatched) {
        flash("缓存版本一致，没有受影响能力");
      } else {
        flash(`版本不一致：受影响能力 ${local.affected.map((a) => a.id).join(", ")}`);
      }
    } catch (error) {
      flash(`模拟器调用失败（本地编排仍可用）：${error.message}`, true);
    }
  });

  $("#btn-apply-version").addEventListener("click", async () => {
    try {
      const report = await client.getManifest();
      const result = state.orchestrator.applyServerVersion(report.cachedVersion, report.capabilities);
      flash(`已对齐缓存 v${report.cachedVersion}，受影响 ${result.affected.length} 项，草稿未删除`);
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  $("#btn-empty-sample").addEventListener("click", async () => {
    try {
      await client.armEmptySample();
      const empty = await client.getManifest();
      flash(`空结果样例（仅本次请求）：返回 ${empty.capabilities.length} 条能力，模拟器状态不变`);
    } catch (error) {
      flash(error.message, true);
    }
  });

  $("#btn-write-back").addEventListener("click", async () => {
    const capabilityId = $("#writeback-capability").value.trim();
    if (!capabilityId) return flash("请填写能力 ID", true);
    try {
      const serverResult = await client.writeBack({
        capabilityId,
        accepted: false,
        serverPolicy: POLICY.DEFERRED,
        message: "模拟器返回矛盾结果",
      }).catch((error) => {
        if (error.status === 409) return error.body.result;
        throw error;
      });
      const result = state.orchestrator.writeBack(serverResult);
      flash(result.status === "conflict"
        ? "检测到矛盾结果：本地与远端两份来源均已保留"
        : "写回被接受，本地草稿已清理");
    } catch (error) {
      flash(error.message, true);
    }
    renderAll();
  });

  window.addEventListener("online", () => {
    state.online = true;
    renderStatus();
  });
  window.addEventListener("offline", () => {
    state.online = false;
    renderStatus();
  });
}

function bootstrap() {
  if (!state.orchestrator.listHistory().length) {
    state.orchestrator.seedManifest(
      [
        { id: "page-home", kind: KIND.PAGE, name: "首页", policy: POLICY.VIEWABLE },
        { id: "page-profile", kind: KIND.PAGE, name: "个人资料", policy: POLICY.EDITABLE },
        { id: "op-pay", kind: KIND.OPERATION, name: "支付", policy: POLICY.DEFERRED },
        { id: "op-tag", kind: KIND.OPERATION, name: "打标签", policy: POLICY.EDITABLE },
      ],
      { cachedVersion: 3, entryId: state.entryId },
    );
  }
  bindEvents();
  renderAll();
}

bootstrap();
