/* 审阅路由面包屑联动：路由版本 v1，批次/文档/批注写入同一路由 */
const ROUTE_VERSION = "v1";
const BIZ_ID = "review-route-breadcrumb";

const state = {
  samples: null,          // 服务端样例数据（获取后不改变页面选择）
  scroll: new Map(),      // routeKey -> scrollY
  listQuery: new Map(),   // 列表路径 -> 筛选查询串
  drafts: new Map(),      // annId -> 未保存草稿
  annVersion: new Map(),  // annId -> 编辑依赖版本
  currentKey: null,
};

const $ = (sel) => document.querySelector(sel);

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const seg = pathPart.split("/").filter(Boolean);
  const route = { version: seg[0] || ROUTE_VERSION, batch: "", doc: "", ann: "", params: new URLSearchParams(queryPart || "") };
  for (let i = 1; i + 1 < seg.length; i += 2) {
    if (seg[i] === "batch") route.batch = decodeURIComponent(seg[i + 1]);
    if (seg[i] === "doc") route.doc = decodeURIComponent(seg[i + 1]);
    if (seg[i] === "ann") route.ann = decodeURIComponent(seg[i + 1]);
  }
  return route;
}

function buildHash(route, query) {
  let p = `#/${ROUTE_VERSION}`;
  if (route.batch) p += `/batch/${encodeURIComponent(route.batch)}`;
  if (route.doc) p += `/doc/${encodeURIComponent(route.doc)}`;
  if (route.ann) p += `/ann/${encodeURIComponent(route.ann)}`;
  const q = query || "";
  return q ? `${p}?${q}` : p;
}

function routeKey(route) {
  return buildHash(route, route.params ? route.params.toString() : "");
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  return { status: res.status, body: await res.json() };
}

async function loadSamples() {
  const { body } = await api(`/api/samples/${BIZ_ID}`);
  state.samples = body; // 仅更新数据，不改变当前页面选择
}

function findBatch(id) { return (state.samples?.batches || []).find((b) => b.id === id); }
function findDoc(b, id) { return (b?.documents || []).find((d) => d.id === id); }
function findAnn(d, id) { return (d?.annotations || []).find((a) => a.id === id); }

function showNotice(msg) {
  const el = $("#notice");
  if (!msg) { el.classList.add("hidden"); return; }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function saveScroll() {
  if (state.currentKey) state.scroll.set(state.currentKey, window.scrollY);
}

function restoreScroll(key) {
  const y = state.scroll.get(key);
  requestAnimationFrame(() => window.scrollTo(0, y || 0));
}

/* ---------- 路由解析与祖先回退 ---------- */

async function navigate() {
  saveScroll();
  const route = parseHash();

  // 记录列表筛选查询，供返回上级时恢复
  if (!route.ann) {
    const listPath = buildHash({ batch: route.batch, doc: route.doc });
    state.listQuery.set(listPath, route.params.toString());
  }

  const qs = new URLSearchParams();
  if (route.batch) qs.set("batch", route.batch);
  if (route.doc) qs.set("doc", route.doc);
  if (route.ann) qs.set("ann", route.ann);
  const { body: resolved } = await api(`/api/route/resolve?${qs}`);

  if (!resolved.valid) {
    // 路径失效：替换到最近可用祖先并说明原因
    const ancestor = { batch: resolved.batch || "", doc: resolved.doc || "", ann: resolved.ann || "" };
    const listPath = buildHash({ batch: ancestor.batch, doc: ancestor.doc });
    const q = state.listQuery.get(listPath) || "";
    history.replaceState(null, "", buildHash(ancestor, q));
    showNotice(resolved.message || "路径已失效，已停留在最近的可用祖先节点");
    await navigate();
    return;
  }
  showNotice(null);

  if (resolved.ann) {
    state.annVersion.set(resolved.ann, resolved.annVersion);
    renderAnnView(route, resolved);
  } else if (resolved.doc) {
    renderDocView(route);
  } else if (resolved.batch) {
    renderBatchView(route);
  } else {
    renderRootView(route);
  }
  renderBreadcrumb(route);
  state.currentKey = routeKey(route);
  restoreScroll(state.currentKey);
}

function renderBreadcrumb(route) {
  const nav = $("#breadcrumb");
  nav.innerHTML = "";
  const crumbs = [{ label: "全部批次", hash: buildHash({}) }];
  const batch = findBatch(route.batch);
  if (route.batch && batch) {
    const listPath = buildHash({ batch: route.batch });
    crumbs.push({ label: batch.title, hash: buildHash({ batch: route.batch }, state.listQuery.get(listPath) || "") });
  }
  const doc = findDoc(batch, route.doc);
  if (route.doc && doc) {
    const listPath = buildHash({ batch: route.batch, doc: route.doc });
    crumbs.push({ label: doc.title, hash: buildHash({ batch: route.batch, doc: route.doc }, state.listQuery.get(listPath) || "") });
  }
  const ann = findAnn(doc, route.ann);
  if (route.ann && ann) crumbs.push({ label: ann.title, hash: null });

  crumbs.forEach((c, i) => {
    if (i > 0) {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "/";
      nav.appendChild(sep);
    }
    const isLast = i === crumbs.length - 1;
    if (isLast || !c.hash) {
      const span = document.createElement("span");
      span.className = "current";
      span.textContent = c.label;
      nav.appendChild(span);
    } else {
      const a = document.createElement("a");
      a.href = c.hash;
      a.textContent = c.label;
      nav.appendChild(a);
    }
  });
}

/* ---------- 视图 ---------- */

function cardHTML(title, meta) {
  return `<div class="card"><div>${title}</div>${meta ? `<div class="meta">${meta}</div>` : ""}</div>`;
}

function renderRootView() {
  const batches = (state.samples?.batches || []).filter((b) => !b.deleted);
  $("#view").innerHTML = `<h2>审阅批次</h2><div class="long-list">` +
    batches.map((b) => `<a href="${buildHash({ batch: b.id })}">${cardHTML(b.title, `文档数：${b.documents.length}`)}</a>`).join("") +
    `</div>`;
}

function renderBatchView(route) {
  const batch = findBatch(route.batch);
  const docs = (batch?.documents || []).filter((d) => !d.deleted);
  $("#view").innerHTML = `<h2>${batch.title}</h2><div class="long-list">` +
    docs.map((d) => {
      const meta = d.forbidden ? "无访问权限" : `批注数：${d.annotations.length}`;
      return `<a href="${buildHash({ batch: route.batch, doc: d.id })}">${cardHTML(d.title, meta)}</a>`;
    }).join("") + `</div>`;
}

function renderDocView(route) {
  const batch = findBatch(route.batch);
  const doc = findDoc(batch, route.doc);
  const status = route.params.get("status") || "";
  const author = route.params.get("author") || "";
  let anns = (doc?.annotations || []).filter((a) => !a.deleted);
  if (status) anns = anns.filter((a) => a.status === status);
  if (author) anns = anns.filter((a) => a.author.includes(author));

  const view = $("#view");
  view.innerHTML = `<h2>${doc.title}</h2>
    <div class="toolbar">
      <label>状态 <select id="f-status">
        <option value="">全部</option>
        <option value="open">待处理</option>
        <option value="resolved">已解决</option>
      </select></label>
      <label>作者 <input id="f-author" type="text" placeholder="按作者筛选"></label>
      <button class="ghost" id="copy-link">复制链接</button>
    </div>
    <div class="long-list" id="ann-list"></div>`;
  $("#f-status").value = status;
  $("#f-author").value = author;
  $("#ann-list").innerHTML = anns.map((a) =>
    `<a href="${buildHash({ batch: route.batch, doc: route.doc, ann: a.id })}">${cardHTML(a.title, `${a.author} · ${a.status} · v${a.version}`)}</a>`
  ).join("");

  const applyFilter = () => {
    const p = new URLSearchParams();
    if ($("#f-status").value) p.set("status", $("#f-status").value);
    if ($("#f-author").value) p.set("author", $("#f-author").value);
    saveScroll();
    history.replaceState(null, "", buildHash({ batch: route.batch, doc: route.doc }, p.toString()));
    route.params = p;
    state.listQuery.set(buildHash({ batch: route.batch, doc: route.doc }), p.toString());
    renderDocView(route);
    renderBreadcrumb(route);
    state.currentKey = routeKey(route);
    restoreScroll(state.currentKey);
  };
  $("#f-status").addEventListener("change", applyFilter);
  $("#f-author").addEventListener("change", applyFilter);
  $("#copy-link").addEventListener("click", () => {
    navigator.clipboard?.writeText(location.href);
    showNotice("链接已复制，可在新页面重建当前上下文");
  });
}

function renderAnnView(route, resolved) {
  const batch = findBatch(route.batch);
  const doc = findDoc(batch, route.doc);
  const ann = findAnn(doc, route.ann);
  const draft = state.drafts.get(route.ann);
  const content = draft !== undefined ? draft : (resolved.annBody ?? ann?.body ?? "");

  const view = $("#view");
  view.innerHTML = `<h2>${ann?.title || route.ann}</h2>
    <div class="meta">版本 v${resolved.annVersion ?? ann?.version} · ${ann?.author || ""}
      ${draft !== undefined ? '<span class="draft-tag">未保存草稿已保留</span>' : ""}</div>
    <p><textarea id="editor"></textarea></p>
    <div class="toolbar">
      <button id="save">保存</button>
      <button class="ghost" id="copy-link">复制链接</button>
    </div>`;
  const editor = $("#editor");
  editor.value = content;
  editor.addEventListener("input", () => {
    // 未保存内容进入草稿，面包屑跳转不会丢弃
    state.drafts.set(route.ann, editor.value);
  });
  $("#save").addEventListener("click", async () => {
    const res = await api("/api/review-route/edits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch: route.batch, doc: route.doc, ann: route.ann,
        content: editor.value,
        baseVersion: state.annVersion.get(route.ann) ?? 0,
      }),
    });
    if (res.status === 200 && res.body.applied) {
      state.drafts.delete(route.ann);
      state.annVersion.set(route.ann, res.body.version);
      await loadSamples();
      showNotice(`已保存，当前版本 v${res.body.version}`);
      renderBreadcrumb(route);
    } else if (res.body.queued) {
      // 依赖不满足：已转入可恢复队列，未补造默认值
      showNotice(`并发修改冲突：${res.body.item.reason}，已转入可恢复队列`);
      await refreshQueue();
    }
  });
  $("#copy-link").addEventListener("click", () => {
    navigator.clipboard?.writeText(location.href);
    showNotice("链接已复制，可在新页面重建当前上下文");
  });
}

/* ---------- 可恢复队列 ---------- */

async function refreshQueue() {
  const { body } = await api("/api/review-route/queue");
  const panel = $("#queue-panel");
  const list = $("#queue-list");
  const items = body.queue || [];
  panel.classList.toggle("hidden", items.length === 0);
  list.innerHTML = "";
  for (const item of items) {
    const li = document.createElement("li");
    li.innerHTML = `<div>${item.ann}：${item.reason}</div>`;
    const btn = document.createElement("button");
    btn.textContent = "重试应用";
    btn.className = "ghost";
    btn.addEventListener("click", async () => {
      const res = await api(`/api/review-route/queue/${item.id}/retry`, { method: "POST" });
      showNotice(res.body.applied ? `队列项已恢复应用，版本 v${res.body.version}` : (res.body.reason || "仍无法应用"));
      await loadSamples();
      await refreshQueue();
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

/* ---------- 启动 ---------- */

window.addEventListener("hashchange", navigate);
window.addEventListener("beforeunload", saveScroll);

(async function boot() {
  await loadSamples();
  await refreshQueue();
  if (!location.hash) history.replaceState(null, "", buildHash({}));
  await navigate();
})();
