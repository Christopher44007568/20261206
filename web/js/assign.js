// Object -> stage (步骤向环节) grid. Batch edits are sent together but the
// response contains only affected rows, so the DOM updates and recomputation
// are restricted to that region rather than rebuilding the whole table.

import { api } from "./api.js";

export const SKIP_REASONS = [
  { code: "DELETED_SOURCE", label: "源对象已删除" },
  { code: "MANUAL_SKIP", label: "人工跳过" },
  { code: "NO_ELIGIBLE_STAGE", label: "无可用环节" },
];

// Client-side guard mirroring the server validation.
export function validateRow(row, request) {
  if (row.deleted) {
    if (!request.skipped) {
      return `源对象 ${row.object} 已被删除，只能跳过`;
    }
    if (!request.skipReason) {
      return `跳过已删除对象 ${row.object} 必须记录原因`;
    }
    if (request.skipReason === "MANUAL_SKIP" && !request.skipNote) {
      return `人工跳过 ${row.object} 需要填写说明`;
    }
    return null;
  }
  if (request.skipped && !request.skipReason) {
    return `记录 ${row.id} 跳过必须选择原因`;
  }
  if (request.skipped && request.skipReason === "MANUAL_SKIP" && !request.skipNote) {
    return `记录 ${row.id} 人工跳过需要填写说明`;
  }
  if (!request.skipped && !request.stage) {
    return `记录 ${row.id} 必须选择环节`;
  }
  return null;
}

// Collect pending row edits from the table without mutating state.
export function collectRequests(rows, edited) {
  return [...edited].map((rowId) => {
    const row = rows[rowId];
    const stageEl = document.querySelector(`[data-stage="${rowId}"]`);
    const skipEl = document.querySelector(`[data-skip="${rowId}"]`);
    const reasonEl = document.querySelector(`[data-reason="${rowId}"]`);
    const noteEl = document.querySelector(`[data-note="${rowId}"]`);
    return {
      rowId,
      stage: skipEl.checked ? "" : stageEl.value,
      skipped: skipEl.checked,
      skipReason: reasonEl ? reasonEl.value : "",
      skipNote: noteEl ? noteEl.value : "",
      _object: row.object,
    };
  });
}

// Apply only the affected region returned by the incremental batch API.
export function applyIncremental(flow, result) {
  const affectedIds = result.affectedIds || [];
  for (const id of affectedIds) {
    flow.assignments[id] = result.affected[id];
  }
  return affectedIds;
}

export async function submitBatch(flowId, flow, requests) {
  // Validate the whole batch before any network work, matching the server's
  // all-or-nothing semantics.
  for (const request of requests) {
    const error = validateRow(flow.assignments[request.rowId], request);
    if (error) throw { code: "ASSIGN_REJECTED", message: error };
  }
  const payload = requests.map(({ rowId, stage, skipped, skipReason, skipNote }) => ({
    rowId, stage, skipped, skipReason, skipNote,
  }));
  return api.assignBatch(flowId, payload);
}

// Recompute a derived summary only for affected rows (eligible/skipped counts).
export function recomputeRegion(rows, affectedIds) {
  let skipped = 0;
  let assigned = 0;
  for (const id of affectedIds) {
    const row = rows[id];
    if (row.skipped) skipped += 1;
    else if (row.stage) assigned += 1;
  }
  return { region: affectedIds, recomputed: affectedIds.length, assigned, skipped };
}
