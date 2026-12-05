// Field-level dependency graph shared by the UI. It mirrors
// internal/wizard/deps.go so selective invalidation works offline and the
// server can independently re-validate the same rule.

export const STEP_ORDER = ["basics", "targets", "env", "assign", "review"];

export const STEP_INDEX = Object.fromEntries(
  STEP_ORDER.map((step, index) => [step, index]),
);

export const STEP_LABELS = {
  basics: "1. 基础信息",
  targets: "2. 目标对象",
  env: "3. 环境配置",
  assign: "4. 对象→环节",
  review: "5. 复核",
};

const DEPENDENCIES = [
  { upstream: "basics", field: "category", downstream: "targets" },
  { upstream: "basics", field: "region", downstream: "env" },
  { upstream: "targets", field: "hosts", downstream: "assign" },
  { upstream: "env", field: "envType", downstream: "assign" },
  { upstream: "assign", field: "assignments", downstream: "review" },
];

const dependents = {};
const outEdges = {};
const consumed = {};

for (const dep of DEPENDENCIES) {
  const key = `${dep.upstream}/${dep.field}`;
  (dependents[key] ||= []).push(dep.downstream);
  (outEdges[dep.upstream] ||= new Set()).add(dep.downstream);
  (consumed[dep.downstream] ||= []).push(dep);
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Returns the ordered list of downstream steps invalidated by the changed
// fields, using a transitive BFS over the step graph.
export function invalidatedSteps(changed) {
  const hit = new Set();
  const frontier = [];

  for (const [step, fields] of Object.entries(changed)) {
    for (const field of fields) {
      for (const down of dependents[`${step}/${field}`] || []) {
        frontier.push(down);
      }
    }
  }

  while (frontier.length) {
    const next = frontier.shift();
    if (hit.has(next)) continue;
    hit.add(next);
    for (const down of outEdges[next] || []) {
      if (!hit.has(down)) frontier.push(down);
    }
  }

  return STEP_ORDER.filter((step) => hit.has(step));
}

// Diff two field maps and return { changed, invalidated }. Only fields that
// actually changed drive invalidation.
export function diffChanges(step, previous, next) {
  const fields = [];
  for (const key of new Set([
    ...Object.keys(previous || {}),
    ...Object.keys(next || {}),
  ])) {
    if (!deepEqual(previous?.[key], next?.[key])) fields.push(key);
  }
  fields.sort();
  const changed = fields.length ? { [step]: fields } : {};
  return { changed, invalidated: invalidatedSteps(changed) };
}

export function invalidationReasons(step, changed) {
  const reasons = [];
  for (const dep of consumed[step] || []) {
    if ((changed[dep.upstream] || []).includes(dep.field)) {
      reasons.push(`${dep.upstream}.${dep.field} 已变更`);
    }
  }
  return reasons;
}
