import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  applyReorderSnapshot,
  browserIdFactory,
  buildSubmissionSummary,
  createGroup,
  createReorderSnapshot,
  duplicateGroup,
  formatGroupId,
  mergeBatchRecords,
  reorderGroups,
  restoreDeletedGroup,
  snapshotDeletedGroup,
  updateGroupField,
  validateAll,
  validateGroup,
} from "../domain/repeatingGroups";
import { pullNextStubRecord, processStubBatch, resetStub } from "../api/client";
import { createInitialGroups, createInitialHistory, INITIAL_SOURCE } from "./initialState";
import type {
  ActivityEvent,
  ActivityKind,
  BatchResponse,
  DeletedGroupSnapshot,
  FocusRequest,
  FocusTarget,
  GroupField,
  ReorderSnapshot,
  RepeatingGroup,
  SourceObject,
  StubCall,
  StubLogEntry,
} from "../types";
import type { ToastState } from "../components/Toast";

export type Studio = ReturnType<typeof useStudio>;

export function useStudio() {
  const [groups, setGroups] = useState<RepeatingGroup[]>(createInitialGroups);
  const [source, setSource] = useState<SourceObject>(INITIAL_SOURCE);
  const [history, setHistory] = useState<ActivityEvent[]>(createInitialHistory);
  const [reorderStack, setReorderStack] = useState<ReorderSnapshot[]>([]);
  const [deletedSnapshot, setDeletedSnapshot] = useState<DeletedGroupSnapshot | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [hasValidated, setHasValidated] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const [stubPage, setStubPage] = useState(1);
  const [stubBusy, setStubBusy] = useState(false);
  const [nextCall, setNextCall] = useState<StubCall | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResponse | null>(null);
  const [stubLog, setStubLog] = useState<StubLogEntry[]>([]);
  const [stubError, setStubError] = useState<string | null>(null);

  const groupsRef = useRef(groups);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const controlRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusNonce = useRef(0);
  const toastNonce = useRef(0);
  const eventNonce = useRef(0);

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  const summary = useMemo(() => buildSubmissionSummary(groups), [groups]);
  const readOnlyHistory = source.deletedAt !== null;
  const existingBusinessIds = useMemo(
    () => groups.map((group) => group.businessId).filter((businessId): businessId is string => Boolean(businessId)),
    [groups],
  );

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timeout = window.setTimeout(() => setToast(null), 6500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useLayoutEffect(() => {
    if (!focusRequest) {
      return;
    }
    const timer = window.setTimeout(() => {
      const card = cardRefs.current.get(focusRequest.groupId);
      const input = inputRefs.current.get(focusRequest.groupId);
      const duplicate = controlRefs.current.get(`${focusRequest.groupId}:duplicate`);
      const move = controlRefs.current.get(`${focusRequest.groupId}:move-up`);
      let target: HTMLElement | undefined;
      if (focusRequest.target === "first-field") {
        target = input;
      } else if (focusRequest.target === "duplicate-trigger") {
        target = duplicate;
      } else if (focusRequest.target === "move-trigger") {
        target = move && !move.disabled ? move : card;
      } else {
        target = card;
      }
      target = target && !target.hidden ? target : card;
      if (target) {
        target.focus({ preventScroll: true });
        target.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [focusRequest]);

  function requestFocus(groupId: string, target: FocusTarget) {
    focusNonce.current += 1;
    setFocusRequest({ groupId, target, nonce: focusNonce.current });
  }

  function pushHistory(
    kind: ActivityKind,
    title: string,
    detail: string,
    options: { groupId?: string; sourceObjectId?: string } = {},
  ) {
    eventNonce.current += 1;
    const event: ActivityEvent = {
      id: `event_live_${eventNonce.current}_${Date.now()}`,
      kind,
      title,
      detail,
      groupId: options.groupId,
      sourceObjectId: options.sourceObjectId ?? source.id,
      createdAt: Date.now(),
    };
    setHistory((previous) => [event, ...previous].slice(0, 14));
  }

  function notify(tone: ToastState["tone"], title: string, message: string, action?: { label: string; run: () => void }) {
    toastNonce.current += 1;
    setToast({
      id: toastNonce.current,
      tone,
      title,
      message,
      actionLabel: action?.label,
      onAction: action?.run,
    });
  }

  function addGroup() {
    const group = createGroup(browserIdFactory);
    setGroups((previous) => [...previous, group]);
    setReorderStack([]);
    setHasValidated(false);
    requestFocus(group.id, "first-field");
    pushHistory("create", "新增重复分组", `创建默认值草稿 · #${formatGroupId(group.id)}`, { groupId: group.id });
    notify("neutral", "已新增分组", "新分组使用全新稳定 ID 与默认值，焦点已进入首字段。");
  }

  function handleFieldChange(groupId: string, field: GroupField, value: string) {
    setGroups((previous) =>
      previous.map((group) => (group.id === groupId ? updateGroupField(group, field, value) : group)),
    );
    setHasValidated(false);
  }

  function handleBlurField(groupId: string) {
    setGroups((previous) =>
      previous.map((group) =>
        group.id === groupId ? { ...group, errors: validateGroup(group) } : group,
      ),
    );
  }

  function handleDuplicate(groupId: string) {
    const current = groupsRef.current;
    const index = current.findIndex((group) => group.id === groupId);
    if (index === -1) {
      return;
    }
    const duplicate = duplicateGroup(current[index], browserIdFactory);
    const next = [...current];
    next.splice(index + 1, 0, duplicate);
    setGroups(next);
    setReorderStack([]);
    setHasValidated(false);
    requestFocus(duplicate.id, "first-field");
    pushHistory(
      "duplicate",
      "复制分组",
      `源 #${formatGroupId(current[index].id)} → 新 #${formatGroupId(duplicate.id)}，值已重置为默认值`,
      { groupId: duplicate.id },
    );
    notify("success", "已创建分组副本", `新稳定 ID #${formatGroupId(duplicate.id)}，焦点已跟随副本，不会跳到原分组。`);
  }

  function handleDelete(groupId: string) {
    const current = groupsRef.current;
    const snapshot = snapshotDeletedGroup(current, groupId, groupId, "card");
    if (!snapshot) {
      return;
    }
    const index = snapshot.index;
    const neighbor = current[index + 1] ?? current[index - 1];
    setDeletedSnapshot(snapshot);
    setGroups(current.filter((group) => group.id !== groupId));
    setReorderStack([]);
    setHasValidated(false);
    if (neighbor) {
      requestFocus(neighbor.id, "card");
    }
    pushHistory(
      "delete",
      "删除分组并保留快照",
      `#${formatGroupId(groupId)} 的字段、隐藏状态与校验结果已存入草稿快照`,
      { groupId },
    );
    notify("warning", "分组已删除", `#${formatGroupId(groupId)} 的草稿快照已保留，可撤销删除。`, {
      label: "撤销删除",
      run: () => restoreDeleted(snapshot),
    });
  }

  function restoreDeleted(snapshot: DeletedGroupSnapshot) {
    setGroups((previous) => restoreDeletedGroup(previous, snapshot));
    setDeletedSnapshot(null);
    setReorderStack([]);
    requestFocus(snapshot.group.id, "card");
    pushHistory(
      "restore",
      "撤销删除",
      `恢复 #${formatGroupId(snapshot.group.id)}，草稿字段、隐藏状态与校验状态一并恢复`,
      { groupId: snapshot.group.id },
    );
    notify("success", "已恢复草稿快照", "分组回到原位置，焦点回到恢复的分组。");
  }

  function undoLatestDelete() {
    if (deletedSnapshot) {
      restoreDeleted(deletedSnapshot);
    }
  }

  function handleToggleHidden(groupId: string) {
    const group = groupsRef.current.find((candidate) => candidate.id === groupId);
    if (!group) {
      return;
    }
    const hidden = !group.hidden;
    setGroups((previous) =>
      previous.map((candidate) => (candidate.id === groupId ? { ...candidate, hidden } : candidate)),
    );
    requestFocus(groupId, "card");
    pushHistory(
      hidden ? "hide" : "show",
      hidden ? "隐藏分组" : "显示分组",
      hidden ? `#${formatGroupId(groupId)} 已收起，错误仍保留在提交摘要` : `#${formatGroupId(groupId)} 已展开编辑`,
      { groupId },
    );
  }

  function moveGroup(groupId: string, toIndex: number, focusTarget: FocusTarget, via: "button" | "drag") {
    const current = groupsRef.current;
    const fromIndex = current.findIndex((group) => group.id === groupId);
    if (fromIndex === -1 || toIndex < 0 || toIndex >= current.length || fromIndex === toIndex) {
      setDraggingId(null);
      setDropTargetId(null);
      return;
    }
    const snapshot = createReorderSnapshot(current, groupId, focusTarget);
    setReorderStack((previous) => [snapshot, ...previous].slice(0, 10));
    setGroups(reorderGroups(current, fromIndex, toIndex));
    requestFocus(groupId, focusTarget);
    pushHistory(
      "reorder",
      via === "drag" ? "拖动重排分组" : "调整分组顺序",
      `#${formatGroupId(groupId)} 从第 ${fromIndex + 1} 位移到第 ${toIndex + 1} 位，校验按稳定 ID 重新绑定`,
      { groupId },
    );
    notify("neutral", "分组顺序已更新", "焦点停留在被移动的分组；校验结果仍绑定原分组 ID。");
    setDraggingId(null);
    setDropTargetId(null);
  }

  function moveByButton(groupId: string, direction: -1 | 1) {
    const current = groupsRef.current;
    const index = current.findIndex((group) => group.id === groupId);
    if (index === -1) {
      return;
    }
    moveGroup(groupId, index + direction, "move-trigger", "button");
  }

  function handleDrop(targetGroupId: string) {
    if (!draggingId) {
      return;
    }
    const targetIndex = groupsRef.current.findIndex((group) => group.id === targetGroupId);
    moveGroup(draggingId, targetIndex, "card", "drag");
  }

  function undoReorder() {
    const snapshot = reorderStack[0];
    if (!snapshot) {
      return;
    }
    const restored = applyReorderSnapshot(groupsRef.current, snapshot);
    setGroups(restored);
    setReorderStack((previous) => previous.slice(1));
    const fallbackGroupId = snapshot.focusGroupId ?? restored[0]?.id;
    if (fallbackGroupId) {
      requestFocus(fallbackGroupId, snapshot.focusTarget);
    }
    pushHistory(
      "undo-reorder",
      "撤销重排",
      `恢复 ${snapshot.order.length} 个分组的原顺序、焦点位置与校验状态`,
      snapshot.focusGroupId ? { groupId: snapshot.focusGroupId } : {},
    );
    notify("success", "已撤销重排", "组顺序、焦点与各分组校验状态均已恢复。");
  }

  function locateIssue(groupId: string) {
    setGroups((previous) =>
      previous.map((group) =>
        group.id === groupId ? { ...group, hidden: false, errors: validateGroup(group) } : group,
      ),
    );
    requestFocus(groupId, "card");
  }

  function handleSubmit() {
    const validated = validateAll(groupsRef.current);
    setHasValidated(true);
    const checked = buildSubmissionSummary(validated);
    if (!checked.canSubmit) {
      const firstIssue = checked.issues[0];
      if (firstIssue?.hidden) {
        setGroups(validated.map((group) => (group.id === firstIssue.groupId ? { ...group, hidden: false } : group)));
      } else {
        setGroups(validated);
      }
      if (firstIssue) {
        requestFocus(firstIssue.groupId, "card");
      }
      pushHistory(
        "validate",
        "提交检查未通过",
        firstIssue
          ? `${checked.invalid} 个分组存在错误${checked.hidden ? `，其中 ${checked.hidden} 个为隐藏组` : ""}`
          : "至少需要新增一个重复分组",
      );
      notify(
        "warning",
        "提交被拦下",
        firstIssue
          ? `已定位到「${firstIssue.groupLabel}」。隐藏分组的错误同样计入摘要。`
          : "请先新增至少一个分组。",
      );
      return;
    }
    setGroups(validated);
    pushHistory("validate", "提交检查通过", `${checked.total} 个分组（含 ${checked.hidden} 个隐藏组）全部通过`);
    notify("success", "表单已提交", `${checked.total} 个分组通过检查，提交摘要包含隐藏分组。`);
  }

  function handleDeleteSource() {
    if (source.deletedAt) {
      return;
    }
    const deletedAt = Date.now();
    setSource((previous) => ({ ...previous, deletedAt }));
    pushHistory(
      "source-delete",
      "删除源对象",
      `源对象 ${source.code} 已删除；历史事件转为只读，当前分组编辑不受影响`,
      { sourceObjectId: source.id },
    );
    notify("warning", "源对象已删除", "编排历史已锁定为只读；重复字段组的当前操作仍可继续。");
  }

  async function handlePullNext() {
    setStubBusy(true);
    setStubError(null);
    try {
      const call = await pullNextStubRecord();
      setNextCall(call);
      const duplicate = groupsRef.current.some((group) => group.businessId === call.record.businessId);
      setStubLog((previous) => [
        {
          callOrder: call.callOrder,
          businessId: call.record.businessId,
          displayName: call.record.displayName,
          duplicate,
          mode: "single" as const,
        },
        ...previous,
      ].slice(0, 12));
      pushHistory(
        "stub-pull",
        `接口调用 #${call.callOrder}`,
        `按顺序返回 ${call.record.businessId}；页面选择保持为第 ${stubPage} 页`,
      );
      notify("neutral", `已返回 ${call.record.businessId}`, `调用顺序 #${call.callOrder}，页面仍停留在第 ${stubPage} 页。`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "接口调用失败";
      setStubError(message);
      notify("warning", "接口调用失败", message);
    } finally {
      setStubBusy(false);
    }
  }

  async function handleBatch() {
    setStubBusy(true);
    setStubError(null);
    try {
      const currentBusinessIds = groupsRef.current
        .map((group) => group.businessId)
        .filter((businessId): businessId is string => Boolean(businessId));
      const result = await processStubBatch(currentBusinessIds, 4);
      const merged = mergeBatchRecords(groupsRef.current, result.records, browserIdFactory);
      setGroups(merged.groups);
      setReorderStack([]);
      setBatchResult({
        ...result,
        created: merged.created.map((group) => ({
          businessId: group.businessId ?? "",
          displayName: group.values.displayName,
          email: group.values.email,
          role: group.values.role,
          note: group.values.note,
        })),
        skippedDuplicates: Array.from(new Set([...result.skippedDuplicates, ...merged.skippedDuplicates])),
      });
      const firstBatchCall = result.callOrder - result.records.length + 1;
      const seen = new Set(currentBusinessIds);
      const logEntries = result.records.map((record, index) => {
        const duplicate = seen.has(record.businessId);
        if (!duplicate) {
          seen.add(record.businessId);
        }
        return {
          callOrder: firstBatchCall + index,
          businessId: record.businessId,
          displayName: record.displayName,
          duplicate,
          mode: "batch" as const,
        };
      });
      setStubLog((previous) => [...logEntries.reverse(), ...previous].slice(0, 12));
      const skippedCount = new Set([...result.skippedDuplicates, ...merged.skippedDuplicates]).size;
      pushHistory(
        "batch",
        `批量调用 #${result.callOrder}`,
        `处理 ${result.records.length} 条，新增 ${merged.created.length} 个分组，跳过 ${skippedCount} 条重复业务记录；页面保持第 ${stubPage} 页`,
      );
      setHasValidated(false);
      notify(
        "success",
        "批量处理完成",
        `新增 ${merged.created.length} 个分组，跳过 ${skippedCount} 条重复业务记录；页面选择未改变。`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "批量接口调用失败";
      setStubError(message);
      notify("warning", "批量处理失败", message);
    } finally {
      setStubBusy(false);
    }
  }

  async function handleResetStub() {
    setStubBusy(true);
    setStubError(null);
    try {
      await resetStub();
      setNextCall(null);
      setBatchResult(null);
      setStubLog([]);
      notify("neutral", "接口桩已重置", `调用顺序回到 #1，页面仍为第 ${stubPage} 页。`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "重置接口桩失败";
      setStubError(message);
    } finally {
      setStubBusy(false);
    }
  }

  function setCardRef(groupId: string, node: HTMLElement | null) {
    if (node) {
      cardRefs.current.set(groupId, node);
    } else {
      cardRefs.current.delete(groupId);
    }
  }

  function setInputRef(groupId: string, node: HTMLInputElement | null) {
    if (node) {
      inputRefs.current.set(groupId, node);
    } else {
      inputRefs.current.delete(groupId);
    }
  }

  function setControlRef(key: string, node: HTMLButtonElement | null) {
    if (node) {
      controlRefs.current.set(key, node);
    } else {
      controlRefs.current.delete(key);
    }
  }

  return {
    groups,
    source,
    history,
    reorderStack,
    deletedSnapshot,
    focusRequest,
    hasValidated,
    toast,
    draggingId,
    dropTargetId,
    summary,
    readOnlyHistory,
    stubPage,
    stubBusy,
    nextCall,
    batchResult,
    stubLog,
    stubError,
    actions: {
      addGroup,
      handleFieldChange,
      handleBlurField,
      handleDuplicate,
      handleDelete,
      undoLatestDelete,
      handleToggleHidden,
      moveByButton,
      handleDrop,
      undoReorder,
      locateIssue,
      handleSubmit,
      handleDeleteSource,
      handlePullNext,
      handleBatch,
      handleResetStub,
      setStubPage,
      setDraggingId,
      setDropTargetId,
      setCardRef,
      setInputRef,
      setControlRef,
      dismissToast: () => setToast(null),
    },
  };
}
