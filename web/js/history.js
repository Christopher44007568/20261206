// History adapter that unifies UI-button navigation and browser
// back/forward onto a single flow driver.
//
// Rules implemented here:
//  - every history node carries { step, flowId, nodeId }
//  - moving to a different step pushes exactly one node; repeating the same
//    step (save/cancel/clear, double click) only replaces state, never
//    creating a duplicate history entry
//  - popstate (browser buttons) goes through the same lock guard as the UI
//  - a stale/invalidated entry can never bypass the lock: we resync history
//    back to the current authoritative step

import { STEP_INDEX } from "./deps.js";

let counter = 0;
function nodeId() {
  counter += 1;
  return `n-${Date.now().toString(36)}-${counter}`;
}

export function makeNode(step, flowId) {
  return { step, flowId, nodeId: nodeId() };
}

export function createHistoryRouter({ getFlow, onStepChange, onReject }) {
  let applying = false;

  function currentNode() {
    return history.state || {};
  }

  // Authoritative guard shared by buttons and browser history.
  function isReachable(step) {
    const flow = getFlow();
    const idx = STEP_INDEX[step];
    if (idx === undefined) return { ok: false, reason: "UNKNOWN_STEP" };
    if (idx > flow.maxUnlocked) return { ok: false, reason: "BEYOND_LOCK" };
    const data = flow.steps[step];
    if (data && data.invalidated) return { ok: false, reason: "INVALIDATED" };
    return { ok: true };
  }

  // Button-driven transition: pushState when the step actually changes,
  // replaceState otherwise so no duplicate node is created.
  async function go(step) {
    const flow = getFlow();
    const guard = isReachable(step);
    if (!guard.ok) {
      onReject(step, guard.reason);
      return false;
    }
    if (currentNode().step === step) {
      // Same node: persist refreshed state without a new history entry.
      history.replaceState({ ...currentNode(), step }, "");
      await onStepChange(step, { source: "button", duplicated: false });
      return true;
    }
    applying = true;
    history.pushState(makeNode(step, flow.flowId), "");
    applying = false;
    await onStepChange(step, { source: "button" });
    return true;
  }

  // Browser back/forward entry point. Rejected entries are repaired in place
  // instead of allowing a jump past the lock.
  window.addEventListener("popstate", async (event) => {
    if (applying) return;
    const node = event.state || currentNode();
    if (!node || !node.step) return;
    const guard = isReachable(node.step);
    if (guard.ok) {
      await onStepChange(node.step, { source: "history" });
      return;
    }
    // Stale history entry (step invalidated or beyond lock): resync to the
    // authoritative current step without stacking another node.
    const flow = getFlow();
    history.replaceState(makeNode(flow.currentStep, flow.flowId), "");
    onReject(node.step, guard.reason);
    await onStepChange(flow.currentStep, { source: "history-resync" });
  });

  function replaceNode(step, flowId) {
    history.replaceState(makeNode(step, flowId), "");
  }

  function countNodes() {
    // history.length is approximate but sufficient to assert no growth on
    // save/cancel/clear in manual verification.
    return history.length;
  }

  return { go, replaceNode, countNodes, currentNode };
}
