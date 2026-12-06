import type { ActivityEvent, RepeatingGroup, SourceObject } from "../types";
import { createGroup } from "../domain/repeatingGroups";

export const INITIAL_SOURCE: SourceObject = {
  id: "src_2026_88",
  name: "白鹭项目 · 协作方档案",
  code: "SRC-2026-88",
  deletedAt: null,
};

export function createInitialGroups(): RepeatingGroup[] {
  const now = Date.now();
  return [
    createGroup(() => "grp_seed_linye", {
      source: "sample",
      now,
      values: {
        displayName: "林野",
        email: "linye@studio.cn",
        role: "客户",
        note: "品牌项目主联系人",
      },
    }),
    createGroup(() => "grp_seed_zhouke", {
      source: "sample",
      now: now + 1,
      values: {
        displayName: "周可",
        email: "zhouke@vendor.example",
        role: "供应商",
        note: "负责交付与验收",
      },
    }),
  ];
}

export function createInitialHistory(): ActivityEvent[] {
  const now = Date.now();
  return [
    {
      id: "event_seed_2",
      kind: "validate",
      title: "草稿校验完成",
      detail: "2 个分组均通过邮箱与姓名检查",
      sourceObjectId: INITIAL_SOURCE.id,
      createdAt: now - 45_000,
    },
    {
      id: "event_seed_1",
      kind: "create",
      title: "从源对象载入分组",
      detail: "载入 2 条协作方记录，生成独立稳定 ID",
      sourceObjectId: INITIAL_SOURCE.id,
      createdAt: now - 120_000,
    },
  ];
}
