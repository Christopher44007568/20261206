"use strict";

// ---------- 全局状态 ----------
const state = {
  generation: 0,        // 每次发起新预览或离开预览页时 +1，旧响应一律丢弃
  abort: null,          // 进行中的预览请求
  stable: null,         // 最近一次成功的预览结果（失败时保留它）
  sections: new Map(),  // key -> { content, node }，用于增量更新
  downloadUrl: null,    // 临时对象地址
  downloadNode: null,   // 临时下载链接节点
  history: [],          // 历史检查点
  view: "preview",
};

const $ = (id) => document.getElementById(id);
const els = {
  format: $("opt-format"),
  pageFrom: $("opt-page-from"),
  pageTo: $("opt-page-to"),
  title: $("opt-title"),
  linkMode: $("opt-link-mode"),
  exportBtn: $("btn-export"),
  cancelBtn: $("btn-cancel-export"),
  version: $("status-version"),
  msg: $("status-msg"),
  downloadSlot: $("download-slot"),
  previewRoot: $("preview-root"),
  previewError: $("preview-error"),
  previewHint: $("preview-hint"),
  historyList: $("history-list"),
};

function currentConfig() {
  return {
    format: els.format.value,
    pageFrom: Number(els.pageFrom.value) || 1,
    pageTo: Number(els.pageTo.value) || 1,
    tableTitle: els.title.value,
    linkMode: els.linkMode.value,
  };
}

function setMsg(text, kind) {
  els.msg.textContent = text;
  els.msg.className = kind || "";
}

// ---------- 预览：增量更新 + 旧响应隔离 ----------
let debounceTimer = null;
function schedulePreview() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fetchPreview, 200);
}

async function fetchPreview() {
  const gen = ++state.generation; // 使此前所有在途响应失效
  if (state.abort) state.abort.abort();
  const controller = new AbortController();
  state.abort = controller;

  try {
    const resp = await fetch("/api/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentConfig()),
      signal: controller.signal,
    });
    const data = await resp.json();
    // 关键守卫：响应回来时若已切走/已有更新请求/已离开预览页，直接丢弃
    if (gen !== state.generation || state.view !== "preview") return;
    if (!resp.ok) throw new Error(data.error || ("HTTP " + resp.status));

    state.stable = data;
    applySections(data);
    els.previewError.hidden = true;
    els.version.textContent = "版本: " + data.version;
    els.exportBtn.disabled = false;
    setMsg("预览已更新", "ok");
    pushCheckpoint(data);
  } catch (err) {
    if (err.name === "AbortError") return;
    if (gen !== state.generation) return;
    // 预览失败：保留上一稳定结果，仅提示错误
    els.previewError.hidden = false;
    els.previewError.textContent = "预览失败（已保留上一次稳定结果）: " + err.message;
    setMsg("预览失败", "error");
  }
}

// 只替换内容发生变化的 section，未变的 DOM 节点保持不动。
function applySections(rendered) {
  const seen = new Set();
  const isTable = rendered.config.format === "html";
  let container = state.sections.get("__container__");

  if (!container || container.isTable !== isTable) {
    els.previewRoot.innerHTML = "";
    state.sections.clear();
    container = { isTable, node: null, rows: null };
    if (isTable) {
      const table = document.createElement("table");
      const tbody = document.createElement("tbody");
      table.appendChild(tbody);
      els.previewRoot.appendChild(table);
      container.node = table;
      container.rows = tbody;
    } else {
      const pre = document.createElement("pre");
      els.previewRoot.appendChild(pre);
      container.node = pre;
    }
    state.sections.set("__container__", container);
  }

  if (!isTable) {
    const text = rendered.sections.map((s) => s.content).join("\n");
    if (container.content !== text) {
      container.node.textContent = text;
      container.content = text;
      flash(container.node);
    }
    els.previewHint.textContent = "(" + rendered.config.format + ")";
    return;
  }

  const rowCount = rendered.sections.filter((s) => s.key.startsWith("row-")).length;
  els.previewHint.textContent = "(html，" + rowCount + " 行)";
  for (const sec of rendered.sections) {
    seen.add(sec.key);
    const prev = state.sections.get(sec.key);
    if (prev && prev.content === sec.content) continue; // 未变化，跳过

    const tpl = document.createElement("template");
    tpl.innerHTML = sec.key === "head" || sec.key === "footnotes"
      ? sec.content
      : "<tbody>" + sec.content + "</tbody>";
    const node = tpl.content.firstElementChild;

    if (prev && prev.node) {
      prev.node.replaceWith(node);
    } else if (sec.key === "caption") {
      container.node.prepend(node);
    } else if (sec.key === "head") {
      container.node.insertBefore(node, container.rows);
    } else if (sec.key === "footnotes") {
      container.node.after(node);
    } else {
      container.rows.appendChild(node);
    }
    state.sections.set(sec.key, { content: sec.content, node });
    flash(node);
  }
  // 移除本次结果中已不存在的 section（如页范围缩小）
  for (const [key, entry] of state.sections) {
    if (key === "__container__" || seen.has(key)) continue;
    if (entry.node) entry.node.remove();
    state.sections.delete(key);
  }
}

function flash(node) {
  node.classList.add("section-changed");
  setTimeout(() => node.classList.remove("section-changed"), 700);
}

// ---------- 导出：先确认版本，再生成临时下载链接 ----------
async function exportFile() {
  if (!state.stable) return;
  const gen = state.generation;
  setMsg("正在确认内容版本…", "");
  try {
    const resp = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: state.stable.config, version: state.stable.version }),
    });
    if (gen !== state.generation || state.view !== "preview") return;
    if (resp.status === 409) {
      // 内容已变化：拒绝导出，要求重新预览
      els.exportBtn.disabled = true;
      setMsg("内容已变化，请重新预览后再导出", "error");
      return;
    }
    if (!resp.ok) throw new Error("HTTP " + resp.status);

    releaseDownload(); // 先清理上一次未取消的临时链接
    const blob = await resp.blob();
    if (gen !== state.generation || state.view !== "preview") return;

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.stable.config.format === "html" ? "export.html"
      : state.stable.config.format === "markdown" ? "export.md"
      : state.stable.config.format === "csv" ? "export.csv" : "export.json";
    a.textContent = "下载 " + a.download;
    els.downloadSlot.appendChild(a);
    state.downloadUrl = url;
    state.downloadNode = a;
    els.cancelBtn.disabled = false;
    setMsg("文件已生成（临时链接，取消即释放）", "ok");
  } catch (err) {
    if (gen !== state.generation) return;
    setMsg("导出失败: " + err.message, "error");
  }
}

// 取消导出 / 释放临时对象地址，界面上不留下载链接。
function releaseDownload() {
  if (state.downloadUrl) {
    URL.revokeObjectURL(state.downloadUrl);
    state.downloadUrl = null;
  }
  if (state.downloadNode) {
    state.downloadNode.remove();
    state.downloadNode = null;
  }
  els.cancelBtn.disabled = true;
}

function cancelExport() {
  releaseDownload();
  setMsg("已取消导出，临时链接已释放", "");
}

// ---------- 历史检查点 ----------
function pushCheckpoint(rendered) {
  const snap = {
    time: new Date().toLocaleTimeString(),
    config: { ...rendered.config },
    version: rendered.version,
    sections: rendered.sections.map((s) => ({ ...s })),
  };
  const last = state.history[state.history.length - 1];
  if (last && last.version === snap.version) return; // 与上一检查点相同则不重复记录
  state.history.push(snap);
  renderHistoryList();
}

function renderHistoryList() {
  els.historyList.innerHTML = "";
  state.history.forEach((snap, idx) => {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `#${idx + 1} ${snap.time} · ${snap.config.format} · ` +
      `页 ${snap.config.pageFrom}-${snap.config.pageTo} · 版本 ${snap.version}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "返回此检查点";
    btn.addEventListener("click", () => restoreCheckpoint(idx));
    li.append(label, btn);
    els.historyList.appendChild(li);
  });
}

function restoreCheckpoint(idx) {
  const snap = state.history[idx];
  if (!snap) return;
  // 使所有在途请求失效：离开/返回后旧响应不得再改写界面
  state.generation++;
  if (state.abort) state.abort.abort();

  els.format.value = snap.config.format;
  els.pageFrom.value = snap.config.pageFrom;
  els.pageTo.value = snap.config.pageTo;
  els.title.value = snap.config.tableTitle;
  els.linkMode.value = snap.config.linkMode;

  state.stable = { version: snap.version, config: snap.config, sections: snap.sections };
  state.sections.clear();
  els.previewRoot.innerHTML = "";
  applySections(state.stable);
  els.version.textContent = "版本: " + snap.version;
  els.exportBtn.disabled = false;
  els.previewError.hidden = true;
  releaseDownload();
  switchView("preview");
  setMsg("已返回历史检查点 #" + (idx + 1), "ok");
}

// ---------- 视图切换：离开预览页后旧响应失效 ----------
function switchView(view) {
  state.view = view;
  state.generation++; // 任何迟到的响应都不能再改变界面
  if (state.abort) state.abort.abort();
  if (view !== "preview") releaseDownload();
  $("view-preview").hidden = view !== "preview";
  $("view-history").hidden = view !== "history";
  $("nav-preview").classList.toggle("active", view === "preview");
  $("nav-history").classList.toggle("active", view === "history");
}

// ---------- 批量预览：矛盾输入不得静默合并 ----------
async function runBatch() {
  const items = [];
  for (const [lineNo, raw] of $("batch-input").value.split("\n").entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [idStr, format] = line.split(/\s+/);
    items.push({
      id: Number(idStr),
      config: { ...currentConfig(), format: format || "html" },
    });
    void lineNo;
  }
  const out = $("batch-result");
  if (items.length === 0) {
    out.innerHTML = '<span class="conflict">请输入至少一条记录</span>';
    return;
  }
  try {
    const resp = await fetch("/api/preview/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    const data = await resp.json();
    if (resp.status === 409) {
      out.innerHTML = '<div class="conflict">' + escapeHtml(data.error) +
        "<ul>" + (data.conflicts || []).map((c) => "<li>" + escapeHtml(c) + "</li>").join("") +
        "</ul></div>";
      return;
    }
    if (!resp.ok) throw new Error(data.error || ("HTTP " + resp.status));
    out.innerHTML = data.results.map((r) =>
      "<div>记录 " + escapeHtml(String(r.sections[0].content)) +
      " · 版本 " + escapeHtml(r.version) +
      " · " + r.sections.length + " 段</div>"
    ).join("");
  } catch (err) {
    out.innerHTML = '<span class="conflict">批量预览失败: ' + escapeHtml(err.message) + "</span>";
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

// ---------- 事件绑定与初始化 ----------
for (const el of [els.format, els.pageFrom, els.pageTo, els.title, els.linkMode]) {
  el.addEventListener("input", schedulePreview);
}
els.exportBtn.addEventListener("click", exportFile);
els.cancelBtn.addEventListener("click", cancelExport);
$("btn-batch").addEventListener("click", runBatch);
$("nav-preview").addEventListener("click", () => switchView("preview"));
$("nav-history").addEventListener("click", () => switchView("history"));
window.addEventListener("pagehide", releaseDownload); // 离开页面时释放对象地址

fetchPreview();
