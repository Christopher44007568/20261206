// 自动生成，请勿手工编辑。来源：server/samples.json（node scripts/sync-fixtures.mjs）

export const FIXTURE_VERSION = "v1";
export const FIXTURE_STATUS = "ok";
export const RULEBOOK_VERSION = "rulebook-2026-12";
export const RULEBOOK = [
  {
    "id": "R-TITLE-NAME",
    "field": "title",
    "targetField": "name",
    "transform": "identity",
    "description": "字段重命名：title 更名为 name，值原样保留。"
  },
  {
    "id": "R-OWNER-ASSIGNEE",
    "field": "owner",
    "targetField": "assignee",
    "transform": "identity",
    "description": "字段重命名：owner 更名为 assignee，值原样保留。"
  },
  {
    "id": "R-PRIORITY",
    "field": "priority",
    "targetField": "priority",
    "transform": "map",
    "map": {
      "1": "high",
      "2": "medium",
      "3": "low"
    },
    "description": "优先级显式映射：数值 1/2/3 -> 枚举 high/medium/low；未声明的键不得猜测。"
  },
  {
    "id": "R-DUE-DATE",
    "field": "due",
    "targetField": "dueAt",
    "transform": "date-to-rfc3339",
    "description": "日期 YYYY-MM-DD 转为 RFC3339（UTC 零点，例如 2026-12-10 -> 2026-12-10T00:00:00Z）。"
  },
  {
    "id": "R-TAGS-CSV",
    "field": "tags",
    "targetField": "tags",
    "transform": "csv-to-array",
    "description": "逗号分隔字符串转为数组：去首尾空白、丢弃空项。"
  },
  {
    "id": "R-STATUS",
    "field": "status",
    "targetField": "status",
    "transform": "map",
    "map": {
      "open": "todo",
      "doing": "in_progress",
      "done": "done",
      "closed": "done"
    },
    "description": "状态枚举显式映射：open->todo，doing->in_progress，done/closed->done。"
  }
];
export const FALLBACK_SAMPLES = [
  {
    "id": "s1-basic",
    "title": "基础对齐：新增 / 删除 / 冲突 / 规则迁移",
    "status": "ready",
    "description": "同一工作区 ws-team-01 的 v1 旧状态与 v2 新状态：T-1001/T-1002 全部字段可按显式规则迁移；T-1005 三个字段迁移后仍不一致；T-1007 含无规则分歧与未映射旧字段；T-1004 被新状态删除；T-2001 为新增实体。",
    "oldState": {
      "schemaVersion": "v1",
      "workspaceId": "ws-team-01",
      "entities": [
        {
          "id": "T-1001",
          "kind": "task",
          "title": "修复登录闪退",
          "priority": 1,
          "due": "2026-12-10",
          "owner": "u-alice",
          "tags": "bug,auth",
          "status": "open"
        },
        {
          "id": "T-1002",
          "kind": "task",
          "title": "更新首页文案",
          "priority": 2,
          "due": "2026-12-12",
          "owner": "u-bob",
          "tags": "docs",
          "status": "doing"
        },
        {
          "id": "T-1004",
          "kind": "task",
          "title": "旧版报表导出",
          "priority": 3,
          "due": "2026-11-30",
          "owner": "u-carol",
          "tags": "report,legacy",
          "status": "done"
        },
        {
          "id": "T-1005",
          "kind": "task",
          "title": "支付回调重试",
          "priority": 2,
          "due": "2026-12-08",
          "owner": "u-carol",
          "tags": "pay",
          "status": "open"
        },
        {
          "id": "T-1007",
          "kind": "task",
          "title": "补齐无障碍标签",
          "priority": 2,
          "due": "2026-12-15",
          "owner": "u-dave",
          "tags": "a11y",
          "status": "open",
          "description": "按钮缺少 aria-label",
          "legacyFlag": true
        }
      ]
    },
    "newState": {
      "schemaVersion": "v2",
      "workspaceId": "ws-team-01",
      "entities": [
        {
          "id": "T-1001",
          "kind": "task",
          "name": "修复登录闪退",
          "priority": "high",
          "dueAt": "2026-12-10T00:00:00Z",
          "assignee": "u-alice",
          "tags": [
            "bug",
            "auth"
          ],
          "status": "todo",
          "estimateHours": 4
        },
        {
          "id": "T-1002",
          "kind": "task",
          "name": "更新首页文案",
          "priority": "medium",
          "dueAt": "2026-12-12T00:00:00Z",
          "assignee": "u-bob",
          "tags": [
            "docs"
          ],
          "status": "in_progress",
          "estimateHours": 2
        },
        {
          "id": "T-1005",
          "kind": "task",
          "name": "支付回调重试",
          "priority": "high",
          "dueAt": "2026-12-09T00:00:00Z",
          "assignee": "u-carol",
          "tags": [
            "pay",
            "retry"
          ],
          "status": "todo",
          "estimateHours": 6
        },
        {
          "id": "T-1007",
          "kind": "task",
          "name": "补齐无障碍标签",
          "priority": "medium",
          "dueAt": "2026-12-15T00:00:00Z",
          "assignee": "u-dave",
          "tags": [
            "a11y"
          ],
          "status": "todo",
          "description": "所有图标按钮补充 aria-label 与焦点样式",
          "estimateHours": 3
        },
        {
          "id": "T-2001",
          "kind": "task",
          "name": "接入数据看板",
          "priority": "high",
          "dueAt": "2026-12-20T00:00:00Z",
          "assignee": "u-erin",
          "tags": [
            "dashboard",
            "data"
          ],
          "status": "todo",
          "estimateHours": 8
        }
      ]
    },
    "importBundle": {
      "format": "aligner-export",
      "exporterVersion": "1.0.0",
      "exportedAt": "2026-12-05T18:00:00Z",
      "stateRef": "oldState"
    },
    "replayLog": [
      {
        "seq": 1,
        "type": "state.snapshot",
        "at": "2026-12-05T18:00:00Z",
        "stateRef": "oldState"
      }
    ],
    "expect": {
      "added": [
        "T-2001"
      ],
      "deleted": [
        "T-1004"
      ],
      "conflictIds": [
        "C:T-1005:priority:migrated-mismatch",
        "C:T-1005:dueAt:migrated-mismatch",
        "C:T-1005:tags:migrated-mismatch",
        "C:T-1007:description:value-diverged",
        "C:T-1007:legacyFlag:unmapped-legacy"
      ],
      "migratableCount": 27,
      "pathConsistent": true
    }
  },
  {
    "id": "s2-rule-edge",
    "title": "规则边界：脏数据、未声明映射与人工分歧",
    "status": "ready",
    "description": "E-2001 的 tags 是带空白和空项的 CSV，规则可确定性清洗；E-2002 的 priority=urgent 不在显式映射表内，规则失败必须转为冲突而不是猜测；E-2003 的 note 无迁移规则且两侧不同；E-2004 是被删除的旧实体（含 closed 状态映射）；E-2100 为新增。",
    "oldState": {
      "schemaVersion": "v1",
      "workspaceId": "ws-team-02",
      "entities": [
        {
          "id": "E-2001",
          "kind": "task",
          "title": "整理发布清单",
          "priority": 2,
          "due": "2026-12-01",
          "owner": "u-anna",
          "tags": " release , docs ,, ",
          "status": "doing"
        },
        {
          "id": "E-2002",
          "kind": "task",
          "title": "修复优先级映射",
          "priority": "urgent",
          "due": "2026-12-03",
          "owner": "u-bob",
          "tags": "bug",
          "status": "open"
        },
        {
          "id": "E-2003",
          "kind": "task",
          "title": "培训材料",
          "priority": 3,
          "due": "2026-12-05",
          "owner": "u-cara",
          "tags": "train",
          "status": "done",
          "note": "初稿"
        },
        {
          "id": "E-2004",
          "kind": "task",
          "title": "废弃脚本清理",
          "priority": 3,
          "due": "2026-11-20",
          "owner": "u-dan",
          "tags": "chore",
          "status": "closed"
        }
      ]
    },
    "newState": {
      "schemaVersion": "v2",
      "workspaceId": "ws-team-02",
      "entities": [
        {
          "id": "E-2001",
          "kind": "task",
          "name": "整理发布清单",
          "priority": "medium",
          "dueAt": "2026-12-01T00:00:00Z",
          "assignee": "u-anna",
          "tags": [
            "release",
            "docs"
          ],
          "status": "in_progress"
        },
        {
          "id": "E-2002",
          "kind": "task",
          "name": "修复优先级映射",
          "priority": "high",
          "dueAt": "2026-12-03T00:00:00Z",
          "assignee": "u-bob",
          "tags": [
            "bug"
          ],
          "status": "todo"
        },
        {
          "id": "E-2003",
          "kind": "task",
          "name": "培训材料",
          "priority": "low",
          "dueAt": "2026-12-05T00:00:00Z",
          "assignee": "u-cara",
          "tags": [
            "train"
          ],
          "status": "done",
          "note": "终稿"
        },
        {
          "id": "E-2100",
          "kind": "task",
          "name": "新建值班表",
          "priority": "medium",
          "dueAt": "2026-12-18T00:00:00Z",
          "assignee": "u-erin",
          "tags": [
            "ops"
          ],
          "status": "todo"
        }
      ]
    },
    "importBundle": {
      "format": "aligner-export",
      "exporterVersion": "1.0.0",
      "exportedAt": "2026-12-04T09:00:00Z",
      "stateRef": "oldState"
    },
    "replayLog": [
      {
        "seq": 1,
        "type": "state.snapshot",
        "at": "2026-12-04T09:00:00Z",
        "stateRef": "oldState"
      }
    ],
    "expect": {
      "added": [
        "E-2100"
      ],
      "deleted": [
        "E-2004"
      ],
      "conflictIds": [
        "C:E-2002:priority:rule-failed",
        "C:E-2003:note:value-diverged"
      ],
      "migratableCount": 23,
      "pathConsistent": true
    }
  },
  {
    "id": "s3-divergence",
    "title": "导入与重放不一致：并列展示原因",
    "status": "ready",
    "divergenceDemo": true,
    "description": "同一份多版本对齐模块旧数据的两条重建路径：导入包由旧版导出器 aligner 0.9 在 2026-11-20 导出，缺少 11-28 新建的 D-3109，且 D-3102.priority 停留在旧值 3；重放日志包含 11-28 的建实体事件与 11-30 把 priority 修正为 1 的事件。两条路径对齐同一新状态后结论不同，对齐器并列展示差异与原因。",
    "oldState": {
      "schemaVersion": "v1",
      "workspaceId": "ws-diverge",
      "entities": [
        {
          "id": "D-3101",
          "kind": "task",
          "title": "对账规则升级",
          "priority": 2,
          "due": "2026-12-02",
          "owner": "u-fin",
          "tags": "finance",
          "status": "doing"
        },
        {
          "id": "D-3102",
          "kind": "task",
          "title": "退款状态同步",
          "priority": 1,
          "due": "2026-12-04",
          "owner": "u-fin",
          "tags": "pay,sync",
          "status": "open"
        },
        {
          "id": "D-3104",
          "kind": "task",
          "title": "旧对账导出",
          "priority": 3,
          "due": "2026-11-18",
          "owner": "u-fin",
          "tags": "report",
          "status": "done"
        },
        {
          "id": "D-3109",
          "kind": "task",
          "title": "月度审计归档",
          "priority": 1,
          "due": "2026-12-28",
          "owner": "u-audit",
          "tags": "audit,archive",
          "status": "open"
        }
      ]
    },
    "newState": {
      "schemaVersion": "v2",
      "workspaceId": "ws-diverge",
      "entities": [
        {
          "id": "D-3101",
          "kind": "task",
          "name": "对账规则升级",
          "priority": "medium",
          "dueAt": "2026-12-02T00:00:00Z",
          "assignee": "u-fin",
          "tags": [
            "finance"
          ],
          "status": "in_progress"
        },
        {
          "id": "D-3102",
          "kind": "task",
          "name": "退款状态同步",
          "priority": "high",
          "dueAt": "2026-12-04T00:00:00Z",
          "assignee": "u-fin",
          "tags": [
            "pay",
            "sync"
          ],
          "status": "todo"
        },
        {
          "id": "D-3103",
          "kind": "task",
          "name": "新增风控看板",
          "priority": "high",
          "dueAt": "2026-12-22T00:00:00Z",
          "assignee": "u-risk",
          "tags": [
            "risk",
            "dashboard"
          ],
          "status": "todo"
        },
        {
          "id": "D-3109",
          "kind": "task",
          "name": "月度审计归档",
          "priority": "high",
          "dueAt": "2026-12-28T00:00:00Z",
          "assignee": "u-audit",
          "tags": [
            "audit",
            "archive"
          ],
          "status": "todo"
        }
      ]
    },
    "importBundle": {
      "format": "aligner-export",
      "exporterVersion": "0.9.0",
      "exportedAt": "2026-11-20T12:00:00Z",
      "note": "旧版对齐模块导出快照；早于重放日志中的 D-3109 创建与 D-3102 优先级修正。",
      "state": {
        "schemaVersion": "v1",
        "workspaceId": "ws-diverge",
        "entities": [
          {
            "id": "D-3101",
            "kind": "task",
            "title": "对账规则升级",
            "priority": 2,
            "due": "2026-12-02",
            "owner": "u-fin",
            "tags": "finance",
            "status": "doing"
          },
          {
            "id": "D-3102",
            "kind": "task",
            "title": "退款状态同步",
            "priority": 3,
            "due": "2026-12-04",
            "owner": "u-fin",
            "tags": "pay,sync",
            "status": "open"
          },
          {
            "id": "D-3104",
            "kind": "task",
            "title": "旧对账导出",
            "priority": 3,
            "due": "2026-11-18",
            "owner": "u-fin",
            "tags": "report",
            "status": "done"
          }
        ]
      }
    },
    "replayLog": [
      {
        "seq": 1,
        "type": "state.snapshot",
        "at": "2026-11-15T09:00:00Z",
        "state": {
          "schemaVersion": "v1",
          "workspaceId": "ws-diverge",
          "entities": [
            {
              "id": "D-3101",
              "kind": "task",
              "title": "对账规则升级",
              "priority": 2,
              "due": "2026-12-02",
              "owner": "u-fin",
              "tags": "finance",
              "status": "doing"
            },
            {
              "id": "D-3102",
              "kind": "task",
              "title": "退款状态同步",
              "priority": 3,
              "due": "2026-12-04",
              "owner": "u-fin",
              "tags": "pay,sync",
              "status": "open"
            },
            {
              "id": "D-3104",
              "kind": "task",
              "title": "旧对账导出",
              "priority": 3,
              "due": "2026-11-18",
              "owner": "u-fin",
              "tags": "report",
              "status": "done"
            }
          ]
        }
      },
      {
        "seq": 2,
        "type": "entity.upsert",
        "at": "2026-11-28T14:20:00Z",
        "entity": {
          "id": "D-3109",
          "kind": "task",
          "title": "月度审计归档",
          "priority": 1,
          "due": "2026-12-28",
          "owner": "u-audit",
          "tags": "audit,archive",
          "status": "open"
        }
      },
      {
        "seq": 3,
        "type": "field.set",
        "at": "2026-11-30T09:10:00Z",
        "entityId": "D-3102",
        "field": "priority",
        "value": 1,
        "note": "人工修正优先级 3(low) -> 1(high)，与退款高优先级一致"
      }
    ],
    "expect": {
      "added": [
        "D-3103"
      ],
      "deleted": [
        "D-3104"
      ],
      "conflictIds": [],
      "migratableCount": 24,
      "pathConsistent": false,
      "importConflictIds": [
        "C:D-3102:priority:migrated-mismatch"
      ],
      "replayConflictIds": [],
      "divergenceKeys": [
        "entity:D-3109",
        "D-3102#priority"
      ],
      "divergenceReasonCodes": [
        "import-snapshot-stale",
        "replay-correction-event"
      ]
    }
  },
  {
    "id": "s4-empty",
    "title": "边界：空工作区只有新增",
    "status": "ready",
    "description": "旧状态没有任何实体，新状态包含一个 v2 任务；用于验证空集合渲染、全量新增与空计划下的事务应用/回滚。",
    "oldState": {
      "schemaVersion": "v1",
      "workspaceId": "ws-empty",
      "entities": []
    },
    "newState": {
      "schemaVersion": "v2",
      "workspaceId": "ws-empty",
      "entities": [
        {
          "id": "Z-9001",
          "kind": "task",
          "name": "首个任务",
          "priority": "low",
          "dueAt": "2026-12-31T00:00:00Z",
          "assignee": "u-new",
          "tags": [
            "kickoff"
          ],
          "status": "todo"
        }
      ]
    },
    "importBundle": {
      "format": "aligner-export",
      "exporterVersion": "1.0.0",
      "exportedAt": "2026-12-01T00:00:00Z",
      "stateRef": "oldState"
    },
    "replayLog": [
      {
        "seq": 1,
        "type": "state.snapshot",
        "at": "2026-12-01T00:00:00Z",
        "stateRef": "oldState"
      }
    ],
    "expect": {
      "added": [
        "Z-9001"
      ],
      "deleted": [],
      "conflictIds": [],
      "migratableCount": 0,
      "pathConsistent": true
    }
  }
];
