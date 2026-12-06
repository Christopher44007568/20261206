const api = {
  async get(path) {
    const res = await fetch(path);
    return res.json();
  },
  async post(path, body) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return res.json();
  },
};

const els = {
  scenarioSelect: document.getElementById("scenarioSelect"),
  scenarioDesc: document.getElementById("scenarioDesc"),
  bizFilter: document.getElementById("bizFilter"),
  recomputeBtn: document.getElementById("recomputeBtn"),
  reportBody: document.getElementById("reportBody"),
  pinnedList: document.getElementById("pinnedList"),
  unpinnedList: document.getElementById("unpinnedList"),
  pinnedCount: document.getElementById("pinnedCount"),
  unpinnedCount: document.getElementById("unpinnedCount"),
  batchBtn: document.getElementById("batchBtn"),
  batchResults: document.getElementById("batchResults"),
  replayList: document.getElementById("replayList"),
  errorTableBody: document.querySelector("#errorTable tbody"),
  toast: document.getElementById("toast"),
};

const selected = new Set();

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add("show");
  setTimeout(() => els.toast.classList.remove("show"), 2200);
}

function tag(text, cls) {
  return `<span class="tag ${cls || ""}">${esc(text)}</span>`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  }[c]));
}

async function refresh() {
  const biz = els.bizFilter.value.trim();
  const state = await api.get("/api/state" + (biz ? `?bizId=${encodeURIComponent(biz)}` : ""));
  renderScenario(state);
  renderGroups(state);
  renderBatches(state.batches || []);
  renderReplays(state.replays || []);
  renderErrors(state.errors || []);
}

function renderScenario(state) {
  if (!els.scenarioSelect.dataset.ready) {
    for (const sc of state.scenarios) {
      const opt = document.createElement("option");
      opt.value = sc.id;
      opt.textContent = `${sc.name}（${sc.id}）`;
      els.scenarioSelect.appendChild(opt);
    }
    els.scenarioSelect.dataset.ready = "1";
  }
  els.scenarioSelect.value = state.current;
  const cur = state.scenarios.find((s) => s.id === state.current);
  els.scenarioDesc.textContent = cur ? cur.description : "";
}

function groupCard(g, pinned) {
  const entries = g.entries.map((e) => tag(e, "entry")).join("");
  const pages = g.pages.map((p) => tag("页面 " + p)).join("");
  const comps = g.components.map((c) => tag("组件 " + c)).join("");
  const biz = g.bizIds.map((b) => tag("业务 " + b)).join("");
  const time = tag(`时间窗 ${g.firstSeen} ~ ${g.lastSeen}`, "time");
  const actions = g.actions.length ? `<div class="muted">操作轨迹：${esc(g.actions.join(" → "))}</div>` : "";
  const checkbox = pinned ? "" :
    `<label><input type="checkbox" data-gid="${g.id}" ${selected.has(g.id) ? "checked" : ""}/> 选择</label>`;
  return `
    <div class="group-card ${pinned ? "pinned" : ""}">
      <div class="group-head">
        <span class="group-title">${esc(g.title)}</span>
        <span class="badge">${g.count} 次</span>
      </div>
      <div class="muted">指纹 ${g.fingerprint} · ${g.id}</div>
      <div class="tags">${pages}${comps}${biz}${entries}${time}</div>
      ${actions}
      <pre class="stack">${esc(g.stack)}</pre>
      <div class="group-actions">
        ${checkbox}
        <button data-act="pin" data-gid="${g.id}" data-pinned="${pinned}">${pinned ? "取消固定" : "固定分组"}</button>
        <button data-act="summary" data-gid="${g.id}">复制诊断摘要</button>
        <button data-act="replay" data-gid="${g.id}">运行复现样例</button>
        <button data-act="clear" data-gid="${g.id}">清理分组</button>
      </div>
    </div>`;
}

function renderGroups(state) {
  const pinned = state.pinned || [];
  const unpinned = state.unpinned || [];
  els.pinnedCount.textContent = pinned.length;
  els.unpinnedCount.textContent = unpinned.length;
  els.pinnedList.innerHTML = pinned.map((g) => groupCard(g, true)).join("") ||
    '<div class="muted">暂无固定分组。</div>';
  els.unpinnedList.innerHTML = unpinned.map((g) => groupCard(g, false)).join("") ||
    '<div class="muted">未固定队列为空，新异常会进入这里。</div>';
}

function renderBatches(batches) {
  if (!batches.length) {
    els.batchResults.innerHTML = '<div class="muted">暂无批处理记录。</div>';
    return;
  }
  els.batchResults.innerHTML = batches.map((b) => {
    const ok = b.items.filter((i) => i.status === "success");
    const fail = b.items.filter((i) => i.status === "failed");
    const item = (i, cls) =>
      `<div class="batch-item ${cls}">${esc(i.groupId)} · 尝试 ${i.attempts} 次 · ${esc(i.detail)}</div>`;
    const retryBtn = fail.length
      ? `<button data-act="retry" data-batch="${b.batchId}">仅重试失败分支（${fail.length}）</button>` : "";
    return `
      <div class="batch-block">
        <div><strong>${esc(b.batchId)}</strong> · 动作 ${esc(b.action)} · ${esc(b.updatedAt)}</div>
        <div class="batch-cols">
          <div><h3>成功（${ok.length}）</h3>${ok.map((i) => item(i, "ok")).join("") || '<div class="muted">无</div>'}</div>
          <div><h3>失败（${fail.length}）</h3>${fail.map((i) => item(i, "fail")).join("") || '<div class="muted">无</div>'}</div>
        </div>
        ${retryBtn}
      </div>`;
  }).join("");
}

function renderReplays(replays) {
  if (!replays.length) {
    els.replayList.innerHTML = '<div class="muted">暂无复现运行。</div>';
    return;
  }
  els.replayList.innerHTML = replays.map((r) => `
    <div class="batch-item">
      <strong>${esc(r.id)}</strong> · ${esc(r.groupId)} · ${esc(r.output)}
      <div class="muted">${esc(r.note)}</div>
    </div>`).join("");
}

function renderErrors(errors) {
  els.errorTableBody.innerHTML = errors.map((e) => `
    <tr>
      <td>${esc(e.timestamp.slice(11, 19))}</td>
      <td>${esc(e.bizId)}</td>
      <td>${esc(e.page)}</td>
      <td>${esc(e.component)}</td>
      <td>${esc(e.entry)}${e.source && e.source !== e.entry ? ` ← ${esc(e.source)}` : ""}</td>
      <td>${esc(e.message)}</td>
    </tr>`).join("");
}

async function runRecompute() {
  const rep = await api.post("/api/groups/recompute");
  els.reportBody.innerHTML =
    `本次重算范围 <strong>${rep.scopeSize}</strong> 条错误` +
    `（新增 ${rep.newErrors} 条），重建未固定分组 ${rep.groupIds.length} 个，` +
    `跳过固定分组 ${rep.pinnedSkip} 个。` +
    (rep.scopeSize === 0 ? " 数据无变化，范围已收缩为 0。" : "");
  await refresh();
}

async function handleAction(act, target) {
  const gid = target.dataset.gid;
  if (act === "pin") {
    await api.post("/api/groups/pin", { groupId: gid, pinned: target.dataset.pinned !== "true" });
    toast("固定状态已更新");
  } else if (act === "summary") {
    const res = await api.get(`/api/groups/summary?groupId=${encodeURIComponent(gid)}`);
    await navigator.clipboard.writeText(res.summary);
    toast("诊断摘要已复制到剪贴板");
    return;
  } else if (act === "replay") {
    const res = await api.post("/api/reproduce", { groupId: gid });
    toast(res.untouched ? "复现完成，生产记录未受影响" : "警告：生产记录发生变化");
  } else if (act === "clear") {
    const res = await api.post("/api/groups/clear", { groupId: gid });
    toast(`已清理分组，原始错误保留 ${res.errorsKept} 条`);
  } else if (act === "retry") {
    const res = await api.post("/api/batch/retry", { batchId: target.dataset.batch });
    toast(`已补做失败分支 ${res.retried} 条`);
  }
  await refresh();
}

document.addEventListener("click", (e) => {
  const act = e.target.dataset && e.target.dataset.act;
  if (act) handleAction(act, e.target);
});

document.addEventListener("change", (e) => {
  if (e.target.matches('input[type="checkbox"][data-gid]')) {
    e.target.checked ? selected.add(e.target.dataset.gid) : selected.delete(e.target.dataset.gid);
  }
});

els.scenarioSelect.addEventListener("change", async () => {
  selected.clear();
  await api.post("/api/scenario", { id: els.scenarioSelect.value });
  els.reportBody.textContent = "场景已切换，请重新执行分组。";
  await refresh();
});

els.bizFilter.addEventListener("input", () => refresh());
els.recomputeBtn.addEventListener("click", runRecompute);

document.getElementById("ingestBtn").addEventListener("click", async () => {
  const res = await api.post("/api/errors/ingest");
  toast(`新异常 ${res.ingested} 已上报，重算后进入未固定队列`);
  await refresh();
});

els.batchBtn.addEventListener("click", async () => {
  if (!selected.size) {
    toast("请先勾选未固定分组");
    return;
  }
  const res = await api.post("/api/batch", { action: "推送诊断通知", groupIds: [...selected] });
  selected.clear();
  const fail = res.items.filter((i) => i.status === "failed").length;
  toast(`批处理完成：成功 ${res.items.length - fail}，失败 ${fail}`);
  await refresh();
});

refresh();
