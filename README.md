# 20261206

Repository initialized for 20261206.

## 跨会话表单草稿比较器（Go）

纯 Go（仅标准库）实现的表单草稿差异器与比较会话，模块路径 `formdraft`，
无外部依赖。运行：

```bash
go test -race ./...
go run ./cmd/demo
```

### 包结构

- `field.go` / `draft.go`：字段、墓碑、草稿；深拷贝与 SHA-256 校验和。
- `diff.go`：按稳定字段 ID 对齐的纯函数差异计算与报告校验和。
- `differ.go`：`FormDraftDiffer` 接口桩与工厂；并发请求返回不同实例，附审计记录。
- `merge.go`：选择性复制非冲突内容，冲突/墓碑拒绝并给出原因。
- `recovery.go`：待恢复区的显式恢复与确认删除。
- `session.go` / `session_actions.go`：比较会话、过滤、取消、提交。
- `checkpoint.go`：检查点回退与同步状态统计。

### 需求到实现的核对

- 按字段展示增删改、来源时间、恢复状态：`FieldDiff`（`diff.go`）含
  `Change`、两侧 `SourceTime`、`Restore`，并标注冲突/外部删除/同名碰撞。
- 并发请求返回不同实例且有可核对依据：`DifferFactory.NewInstance`
  生成带随机后缀的唯一 ID（`differ.go`），每次 `Compare` 写 `AuditRecord`，
  报告与草稿均带校验和；见 `TestFactoryReturnsDistinctInstancesUnderConcurrency`。
- 比较不覆盖当前草稿：`Compare` 对入参做防御性克隆，只读；复制通过
  `CopyNonConflicting` 返回新草稿，输入草稿校验和不变。
- 已删除字段不被默默重新创建：墓碑字段 `f5` 标记为
  `RejectTombstoned`，只能经 `RestoreFromRecovery` 显式恢复。
- 按稳定字段 ID 对齐，同名不同 ID 不合并：`NameCollides` 标记，
  见 `TestAlignByStableIDNeverMergesSameNameDifferentIDs`。
- 只复制非冲突内容且保留当前草稿来源：已有字段原样保留，新增字段以
  `来源|copied-from:版本` 标注来源；冲突行 `RejectConflict`。
- 外部删除字段进入待恢复区：`RecoveryItem` 状态为 `pending`，
  字段仍留在草稿直到用户显式恢复或确认删除。
- 取消比较后原草稿、焦点、滚动位置不变：`Session.Cancel` 还原进入时的
  `snapshot`（草稿 + `ViewState`），见
  `TestCancelRestoresDraftFocusAndScroll`。
- 回退旧检查点时待审草稿不计已同步：`SummarizeSync` 将
  `pending_review` 单列且排除在 `Synced` 之外，`IsFullySynced` 因此为假。
- 两处同时改动时过滤只隐藏可见项：`Session.Filter` 仅维护 `hidden` 集合，
  报告行数与内容不变，`-race` 下并发安全；见
  `TestConcurrentFilteringKeepsReportStable`。
