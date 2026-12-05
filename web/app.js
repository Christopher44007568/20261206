import {
  RESULT,
  CODE,
  signLink,
  buildLink,
  verifyLink,
  expectedCategoryFor,
} from "./siglink.js";

// ---------- persistent state (independent generator / verifier state) ----------

const STORE_KEY = "siglink.tool.v1";
const STORE_BACKUP_KEY = "siglink.tool.v1.bak";

const defaultState = () => ({
  generator: {
    path: "/reports/2026",
    ttl: 10,
    ttlUnit: 60,
    scopes: ["read"],
    lastLink: "",
    lastExp: 0,
  },
  verifier: {
    link: "",
    requiredScope: "read",
    lastResult: null, // { category, code, claims?, at }
    actionLog: [],
  },
  boundary: { rows: [], fetchedAt: 0 },
  activeTab: "generate",
});

function loadState() {
  for (const key of [STORE_KEY, STORE_BACKUP_KEY]) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) return { ...defaultState(), ...JSON.parse(raw) };
    } catch {
      // corrupted entry: fall through to the previous version (backup)
    }
  }
  return defaultState();
}

let state = loadState();

function saveState() {
  try {
    const prev = localStorage.getItem(STORE_KEY);
    if (prev !== null) localStorage.setItem(STORE_BACKUP_KEY, prev);
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
    persistStatus.textContent = `状态已保存 ${new Date().toLocaleTimeString()}（关闭后重新进入将恢复）`;
  } catch {
    persistStatus.textContent = "状态保存失败（localStorage 不可用）";
  }
}

// Keys are never persisted or rendered outside password inputs.

// ---------- element handles ----------

const $ = (id) => document.getElementById(id);
const persistStatus = $("persist-status");

// ---------- tabs ----------

function activateTab(name) {
  state.activeTab = name;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === `panel-${name}`));
  saveState();
}
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => activateTab(t.dataset.tab)));

// ---------- masking helpers ----------

function maskLink(link) {
  // Never render the raw signature: keep params visible, mask sig value.
  return link.replace(/([?&]sig=)[^&]*/, (_, p) => `${p}••••••（已隐藏）`);
}

function fmtTime(unixSec) {
  return new Date(unixSec * 1000).toLocaleString();
}
// ---------- generator ----------

const genKey = $("gen-key");
const genPath = $("gen-path");
const genTtl = $("gen-ttl");
const genTtlUnit = $("gen-ttl-unit");
const genResult = $("gen-result");
const genMaskedLink = $("gen-masked-link");
const genExpiry = $("gen-expiry");

function selectedScopes() {
  return [...document.querySelectorAll(".gen-scope:checked")].map((c) => c.value);
}

async function generate() {
  const key = genKey.value;
  if (!key) {
    alert("请先输入签名密钥");
    return;
  }
  const scopes = selectedScopes();
  if (scopes.length === 0) {
    alert("请至少选择一项权限声明");
    return;
  }
  const ttlSec = Math.max(1, Number(genTtl.value) || 0) * Number(genTtlUnit.value);
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = await signLink(key, genPath.value.trim(), exp, scopes.join(","));
  state.generator.lastLink = buildLink(genPath.value.trim(), exp, scopes.join(","), sig);
  state.generator.lastExp = exp;
  renderGenerated();
  saveState();
}

function renderGenerated() {
  const { lastLink, lastExp } = state.generator;
  if (!lastLink) return;
  genResult.classList.remove("hidden");
  genMaskedLink.textContent = maskLink(lastLink);
  tickExpiry();
}

function tickExpiry() {
  const { lastExp } = state.generator;
  if (!lastExp || genResult.classList.contains("hidden")) return;
  const remain = lastExp - Math.floor(Date.now() / 1000);
  genExpiry.textContent =
    remain > 0
      ? `过期时间：${fmtTime(lastExp)}（剩余 ${remain} 秒，到期后链接自动失效）`
      : `已于 ${fmtTime(lastExp)} 过期`;
}
setInterval(tickExpiry, 1000);

$("btn-generate").addEventListener("click", generate);

$("btn-copy").addEventListener("click", async () => {
  // Copy the original text only; copying never extends or refreshes expiry.
  await navigator.clipboard.writeText(state.generator.lastLink);
  $("btn-copy").textContent = "已复制（有效期不变）";
  setTimeout(() => ($("btn-copy").textContent = "复制完整链接"), 1500);
});

$("btn-send-to-verify").addEventListener("click", () => {
  state.verifier.link = state.generator.lastLink;
  $("ver-link").value = state.verifier.link;
  saveState();
  activateTab("verify");
});

function bindGeneratorInputs() {
  genPath.value = state.generator.path;
  genTtl.value = state.generator.ttl;
  genTtlUnit.value = String(state.generator.ttlUnit);
  document.querySelectorAll(".gen-scope").forEach((c) => {
    c.checked = state.generator.scopes.includes(c.value);
  });
  genPath.addEventListener("input", () => { state.generator.path = genPath.value; saveState(); });
  genTtl.addEventListener("input", () => { state.generator.ttl = Number(genTtl.value); saveState(); });
  genTtlUnit.addEventListener("change", () => { state.generator.ttlUnit = Number(genTtlUnit.value); saveState(); });
  document.querySelectorAll(".gen-scope").forEach((c) =>
    c.addEventListener("change", () => { state.generator.scopes = selectedScopes(); saveState(); })
  );
}
// ---------- verifier ----------

const verKey = $("ver-key");
const verLink = $("ver-link");
const verRequired = $("ver-required");
const verResult = $("ver-result");
const verBadge = $("ver-badge");
const verCode = $("ver-code");
const verReason = $("ver-reason");
const verClaims = $("ver-claims");
const btnAction = $("btn-action");
const verBlocknote = $("ver-blocknote");
const actionLog = $("action-log");

const REASONS = {
  [CODE.NOT_A_URL]: "输入不是合法的链接，无法解析。",
  [CODE.MISSING_PARAM]: "链接缺少 exp / scope / sig 参数，结构不完整。",
  [CODE.BAD_EXP]: "exp 参数不是有效的整数时间戳。",
  [CODE.BAD_SIG_ENCODING]: "sig 参数不是合法的 base64url 编码。",
  [CODE.BAD_SIG_LENGTH]: "sig 解码后长度不是 32 字节，不符合 HMAC-SHA256。",
  [CODE.SIGNATURE_MISMATCH]: "签名校验不一致：链接内容被篡改，或密钥不匹配。",
  [CODE.EXPIRED]: "链接已过期：当前时间已超过 exp 声明的过期时间。",
  [CODE.PERMISSION_MISMATCH]: "权限不匹配：链接声明的权限不覆盖业务所需权限。",
};

const CATEGORY_LABEL = {
  [RESULT.OK]: "验证通过",
  [RESULT.FORMAT_ERROR]: "格式错误",
  [RESULT.VERIFY_FAILED]: "验证失败",
};

async function verify() {
  const key = verKey.value;
  if (!key) {
    alert("请先输入验证密钥");
    return;
  }
  const result = await verifyLink(verLink.value, key, verRequired.value);
  state.verifier.lastResult = { ...result, at: Date.now() };
  state.verifier.actionLog = []; // new verification resets any prior action record
  renderVerifyResult();
  saveState();
}

function renderVerifyResult() {
  const r = state.verifier.lastResult;
  if (!r) return;
  verResult.classList.remove("hidden");
  verBadge.textContent = CATEGORY_LABEL[r.category];
  verBadge.className = "badge " + (r.category === RESULT.OK ? "ok" : r.category === RESULT.FORMAT_ERROR ? "fmt" : "fail");
  verCode.textContent = r.code;
  verReason.textContent = REASONS[r.code] || "";

  if (r.claims) {
    verClaims.classList.remove("hidden");
    verClaims.innerHTML = "";
    const pairs = [
      ["资源路径", r.claims.path],
      ["过期时间", fmtTime(r.claims.exp)],
      ["权限声明", r.claims.scope || "(空)"],
      ["签名", "••••••（已隐藏）"],
    ];
    for (const [term, value] of pairs) {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      verClaims.append(dt, dd);
    }
  } else {
    verClaims.classList.add("hidden");
    verClaims.innerHTML = "";
  }

  // Only a fully passing verification unlocks the (simulated) business action.
  // Failures never navigate and never trigger business logic.
  const passed = r.category === RESULT.OK;
  btnAction.disabled = !passed;
  verBlocknote.textContent = passed
    ? "验证通过，业务动作已解锁（仍为模拟，不发生真实跳转）。"
    : "验证未通过：已阻止导航与业务动作。";
  renderActionLog();
}

function renderActionLog() {
  actionLog.innerHTML = "";
  for (const entry of state.verifier.actionLog) {
    const li = document.createElement("li");
    li.textContent = entry;
    actionLog.appendChild(li);
  }
}

btnAction.addEventListener("click", () => {
  const r = state.verifier.lastResult;
  if (!r || r.category !== RESULT.OK) return; // hard guard: no action on failure
  state.verifier.actionLog.push(`已执行业务动作（模拟） ${new Date().toLocaleTimeString()}`);
  renderActionLog();
  saveState();
});

$("btn-verify").addEventListener("click", verify);

function bindVerifierInputs() {
  verLink.value = state.verifier.link;
  verRequired.value = state.verifier.requiredScope;
  verLink.addEventListener("input", () => { state.verifier.link = verLink.value; saveState(); });
  verRequired.addEventListener("change", () => { state.verifier.requiredScope = verRequired.value; saveState(); });
}
// ---------- boundary cross-check panel ----------

const boundaryStatus = $("boundary-status");
const boundaryTable = $("boundary-table");
const boundaryTbody = $("boundary-tbody");

async function fetchAndCheck() {
  boundaryStatus.textContent = "正在获取边界数据…";
  let set;
  try {
    const resp = await fetch("/api/testvectors", { cache: "no-store" });
    if (!resp.ok) throw new Error(String(resp.status));
    set = await resp.json();
  } catch {
    boundaryStatus.textContent = "无法连接 mock server：请先运行 go run ./mockserver";
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  const rows = [];
  for (const v of set.vectors) {
    const actual = await verifyLink(v.link, set.demoKey, v.requiredScope, now);
    const expected = expectedCategoryFor(v, now);
    rows.push({
      id: v.id,
      desc: v.desc,
      expected,
      actual: actual.category,
      code: actual.code,
      match: expected === actual.category,
    });
  }
  state.boundary = { rows, fetchedAt: Date.now() };
  renderBoundary();
  saveState();
}

function renderBoundary() {
  const { rows, fetchedAt } = state.boundary;
  if (!rows.length) return;
  boundaryTable.classList.remove("hidden");
  boundaryTbody.innerHTML = "";
  let allMatch = true;
  for (const row of rows) {
    if (!row.match) allMatch = false;
    const tr = document.createElement("tr");
    const cells = [row.id, row.desc, CATEGORY_LABEL[row.expected], `${CATEGORY_LABEL[row.actual]}（${row.code}）`];
    for (const text of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.appendChild(td);
    }
    const verdict = document.createElement("td");
    verdict.textContent = row.match ? "一致" : "不一致";
    verdict.className = row.match ? "match-ok" : "match-bad";
    tr.appendChild(verdict);
    boundaryTbody.appendChild(tr);
  }
  boundaryStatus.textContent =
    `核对时间 ${new Date(fetchedAt).toLocaleTimeString()}：` +
    (allMatch ? "全部用例与 Go 端预期一致" : "存在不一致用例，请检查");
}

$("btn-fetch-vectors").addEventListener("click", fetchAndCheck);

// ---------- restore previous session ----------

function restore() {
  bindGeneratorInputs();
  bindVerifierInputs();
  renderGenerated();
  renderVerifyResult();
  renderBoundary();
  activateTab(state.activeTab);
}

restore();
