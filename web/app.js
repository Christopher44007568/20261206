const KIND_LABELS = {
  route: "当前路由",
  draft: "未提交表单",
  lock: "跨标签页锁",
  cache: "缓存版本",
  task: "后台任务",
};
const KIND_ORDER = ["route", "draft", "lock", "cache", "task"];

const sectionsEl = document.getElementById("sections");
const modal = document.getElementById("impact-modal");
const modalTitle = document.getElementById("modal-title");
const modalPages = document.getElementById("modal-pages");
const modalExtra = document.getElementById("modal-extra");
const toast = document.getElementById("toast");

let pendingCleanId = null;
let toastTimer = null;

async function fetchJSON(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `请求失败: ${res.status}`);
  }
  return res.json();
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 4000);
}

// 每次刷新都重新向接口采集，不沿用旧快照。
async function refresh() {
  try {
    const report = await fetchJSON("/api/audit");
    renderReport(report);
  } catch (err) {
    showToast(err.message);
  }
}

function renderReport(report) {
  document.getElementById("report-id").textContent = `报告 ${report.id}`;
  document.getElementById("collected-at").textContent =
    `采集时间 ${new Date(report.collectedAt).toLocaleString()}`;
  document.getElementById("fingerprint").textContent = `指纹 ${report.fingerprint}`;
  document.getElementById("duplicate-badge").classList.toggle("hidden", !report.duplicate);

  sectionsEl.innerHTML = "";
  for (const kind of KIND_ORDER) {
    const sources = (report.sources || []).filter((s) => s.kind === kind);
    sectionsEl.appendChild(renderSection(kind, sources));
  }
}

function renderSection(kind, sources) {
  const section = document.createElement("section");
  section.className = "section";
  const title = document.createElement("h2");
  title.textContent = `${KIND_LABELS[kind]}（${sources.length}）`;
  section.appendChild(title);

  if (sources.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "暂无来源";
    section.appendChild(empty);
    return section;
  }
  for (const src of sources) {
    section.appendChild(renderSource(src));
  }
  return section;
}

function renderSource(src) {
  const item = document.createElement("div");
  item.className = "source";

  const head = document.createElement("div");
  head.className = "source-head";
  const name = document.createElement("span");
  name.className = "source-name";
  name.textContent = src.name;
  const cleanBtn = document.createElement("button");
  cleanBtn.className = "clean-btn";
  cleanBtn.type = "button";
  cleanBtn.textContent = "清理";
  cleanBtn.addEventListener("click", () => openImpact(src));
  head.append(name, cleanBtn);

  const detail = document.createElement("p");
  detail.className = "source-detail";
  detail.textContent = src.detail || "";

  const tags = document.createElement("div");
  tags.className = "source-tags";
  if (src.shared) tags.appendChild(makeTag(`共享 · 引用 ${src.refs}`, "shared"));
  if (src.status === "running") tags.appendChild(makeTag("执行中", "running"));
  if (src.status === "waiting") tags.appendChild(makeTag("等待中", "waiting"));

  const pages = document.createElement("p");
  pages.className = "source-pages";
  pages.textContent = "影响页面：";
  for (const p of src.pages || []) {
    const code = document.createElement("code");
    code.textContent = p;
    pages.appendChild(code);
    pages.appendChild(document.createTextNode(" "));
  }

  item.append(head, detail, tags, pages);
  return item;
}

function makeTag(text, cls) {
  const tag = document.createElement("span");
  tag.className = `tag ${cls}`;
  tag.textContent = text;
  return tag;
}

// 清理前先查询影响页面，向用户说明后再确认。
async function openImpact(src) {
  try {
    const impact = await fetchJSON(`/api/sources/${encodeURIComponent(src.id)}/impact`);
    pendingCleanId = src.id;
    modalTitle.textContent = `清理「${src.name}」`;
    modalPages.innerHTML = "";
    for (const p of impact.affectedPages || []) {
      const li = document.createElement("li");
      li.textContent = p;
      modalPages.appendChild(li);
    }
    const notes = [];
    if (src.shared && src.refs > 1) {
      notes.push(`该状态被 ${src.refs} 处引用共享，仅最后引用会真正释放。`);
    }
    if (src.status === "running") {
      notes.push("任务正在执行，清理后将进入等待状态，结束后自动释放。");
    }
    modalExtra.textContent = notes.join(" ");
    modal.classList.remove("hidden");
  } catch (err) {
    showToast(err.message);
  }
}

async function confirmClean() {
  if (!pendingCleanId) return;
  const id = pendingCleanId;
  modal.classList.add("hidden");
  pendingCleanId = null;
  try {
    const res = await fetchJSON(`/api/sources/${encodeURIComponent(id)}/clean`, { method: "POST" });
    const pages = (res.affectedPages || []).join("、");
    showToast(`${res.message}。影响页面：${pages || "无"}`);
    refresh();
  } catch (err) {
    showToast(err.message);
  }
}

document.getElementById("refresh-btn").addEventListener("click", refresh);
document.getElementById("modal-cancel").addEventListener("click", () => {
  modal.classList.add("hidden");
  pendingCleanId = null;
});
document.getElementById("modal-confirm").addEventListener("click", confirmClean);

refresh();
