// Rendering layer. The assignment table supports row-level patching so an
// incremental batch never rebuilds untouched rows.

import { STEP_ORDER, STEP_LABELS } from "./deps.js";
import { SKIP_REASONS } from "./assign.js";

export function renderStepper(flow, onTab) {
  const nav = document.getElementById("stepper");
  nav.innerHTML = "";
  STEP_ORDER.forEach((step) => {
    const idx = STEP_ORDER.indexOf(step);
    const data = flow.steps[step];
    const tab = document.createElement("button");
    tab.className = "step-tab";
    tab.type = "button";
    const locked = idx > flow.maxUnlocked || data?.invalidated;
    if (step === flow.currentStep) tab.classList.add("active");
    if (locked) tab.classList.add("locked");
    if (data?.invalidated) tab.classList.add("invalid");
    tab.innerHTML = `${STEP_LABELS[step]}${
      data?.invalidated ? `<span class="badge">待重填</span>` : ""
    }`;
    tab.title = locked
      ? data?.invalidated ? "上游条件已变更，结果已失效" : "尚未解锁"
      : "点击切换";
    tab.addEventListener("click", () => onTab(step));
    nav.appendChild(tab);
  });
}

function field(label, inputHtml) {
  return `<div class="field"><label>${label}</label>${inputHtml}</div>`;
}

const STEP_FIELDS = {
  basics: (f) => [
    field("发布类别 category",
      `<input data-k="category" value="${f.category || ""}" placeholder="canary / full" />`),
    field("区域 region",
      `<input data-k="region" value="${f.region || ""}" placeholder="cn / eu / us" />`),
  ].join(""),
  targets: (f) => field("目标主机 hosts（逗号分隔）",
    `<input data-k="hosts" value="${f.hosts || ""}" placeholder="host-a,host-b" />`),
  env: (f) => [
    field("环境类型 envType",
      `<select data-k="envType">
         <option value="">请选择</option>
         <option ${f.envType === "prod" ? "selected" : ""}>prod</option>
         <option ${f.envType === "staging" ? "selected" : ""}>staging</option>
       </select>`),
  ].join(""),
};

export function renderStepForm(flow) {
  const panel = document.getElementById("panel");
  const step = flow.currentStep;

  if (step === "assign") return renderAssignGrid(flow);
  if (step === "review") return renderReview(flow);

  const committed = flow.steps[step]?.fields || {};
  const draft = flow.draft?.step === step ? flow.draft.fields : committed;
  const invalid = flow.steps[step]?.invalidated;

  panel.innerHTML = `
    <h2>${STEP_LABELS[step]}</h2>
    ${invalid ? `<p class="lock-note">${(flow.steps[step].reasons || []).join("；")}，请重新确认本步骤</p>` : ""}
    <form id="stepForm">${STEP_FIELDS[step](draft)}</form>`;

  panel.querySelectorAll("[data-k]").forEach((input) => {
    input.addEventListener("input", () => {
      const fields = collectForm();
      window.__store.saveDraft(step, fields);
    });
  });
}

export function collectForm() {
  const out = {};
  document.querySelectorAll("[data-k]").forEach((el) => {
    out[el.dataset.k] = el.value;
  });
  return out;
}

function renderReview(flow) {
  const panel = document.getElementById("panel");
  const rows = Object.values(flow.steps)
    .map((s) => `<li>${STEP_LABELS[s.step]}: ${JSON.stringify(s.fields)}</li>`)
    .join("");
  panel.innerHTML = `<h2>${STEP_LABELS.review}</h2><ul>${rows}</ul>`;
}

function renderAssignGrid(flow) {
  const panel = document.getElementById("panel");
  const rows = Object.values(flow.assignments);
  panel.innerHTML = `
    <h2>${STEP_LABELS.assign}</h2>
    <p class="row-version">被删除的源对象只能跳过且必须记录原因；批量提交仅重算受影响行。</p>
    <table class="assign">
      <thead><tr>
        <th>对象</th><th>环节</th><th>跳过</th><th>原因</th><th>说明</th><th>版本</th>
      </tr></thead>
      <tbody>
        ${rows.map((row) => assignRowHtml(row)).join("")}
      </tbody>
    </table>
    <div id="assignSummary" class="row-version"></div>`;
}

function assignRowHtml(row) {
  const reasonOptions = SKIP_REASONS.map(
    (r) => `<option value="${r.code}" ${row.skipReason === r.code ? "selected" : ""}>${r.label}</option>`,
  ).join("");
  return `
  <tr data-row="${row.id}" class="${row.deleted ? "row-deleted" : ""}">
    <td>${row.object}${row.deleted ? "（已删除）" : ""}</td>
    <td><select data-stage="${row.id}" ${row.skipped ? "disabled" : ""}>
      <option value="">选择环节</option>
      <option value="stage-canary" ${row.stage === "stage-canary" ? "selected" : ""}>金丝雀环节</option>
      <option value="stage-full" ${row.stage === "stage-full" ? "selected" : ""}>全量环节</option>
    </select></td>
    <td><input type="checkbox" data-skip="${row.id}" ${row.skipped ? "checked" : ""} /></td>
    <td><select data-reason="${row.id}"><option value="">选择原因</option>${reasonOptions}</select></td>
    <td><input data-note="${row.id}" value="${row.skipNote || ""}" placeholder="跳过说明" /></td>
    <td class="row-version">v<span data-version="${row.id}">${row.version}</span></td>
  </tr>`;
}

// Patch only the affected rows returned from the incremental batch call.
export function patchAffectedRows(flow, affectedIds) {
  for (const id of affectedIds) {
    const existing = document.querySelector(`tr[data-row="${id}"]`);
    if (!existing) continue;
    const wrapper = document.createElement("tbody");
    wrapper.innerHTML = assignRowHtml(flow.assignments[id]);
    const fresh = wrapper.firstElementChild;
    fresh.classList.add("delta-flash");
    existing.replaceWith(fresh);
  }
}
