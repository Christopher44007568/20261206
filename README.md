# 页面冻结 / 恢复状态机（Page Freeze-Resume State Machine）

Go 实现的页面冻结与恢复状态机，以及为其生成**结构固定样例回包**、支持
**版本比较**的 HTTP 请求代理。仅使用标准库。

## 设计要点（对应需求）

- **四阶段落盘**：`hidden`（隐藏）、`sleep`（休眠）、`left`（离开）都会把
  草稿（`drafts`）、计时（`timers`）、待执行操作（`pending_ops`）写入结构固定的
  `Snapshot`；`closed` 为终态。
- **恢复只重放安全操作**：`Resume` 仅自动执行 `safety=safe` 的操作；
  `safety=dangerous` 的危险提交保持 `needs_confirmation`，必须调用
  `ConfirmDangerous` 由用户再次确认后才会执行，绝不会自动重放。
- **幂等恢复 / 单例**：同一 `pageID` 在 `Registry` 中只有一个 `Machine`；重复
  `Resume` 返回缓存的 `ReplayReport` 并带 `ErrAlreadyResumed`，不会构建第二个
  状态机，也不会重复执行。
- **成功失败不混淆**：`ResultBoard` 用独立桶保存 success / failure / held /
  expired，每个操作只存在于当前所属桶；重试恢复后该操作从失败桶移到成功桶。
- **重试只补失败分支**：`RetryFailed` 只重新执行状态为 `failed` 的操作，成功、
  待确认、已过期的分支都不会被触碰。
- **关闭即入历史**：`Close` 时超过截止时间的待执行任务被扫入 `history`
  （`deadline_exceeded`），永不重试；未过期任务保留在最终快照中。
- **过期不执行**：恢复或确认时已过 `deadline` 的操作直接标记 `expired`。

## 目录结构

- `freeze/`：状态机核心库（无任何框架依赖）
  - `phase.go` 生命周期阶段与合法状态迁移
  - `machine.go` / `resume.go` 冻结落盘、恢复重放、确认、重试、关闭
  - `model.go` 固定结构的快照、操作、`ReplayReport`
  - `resultboard.go` 成功/失败严格分离的结果区
  - `registry.go` 每个页面一个状态机（单例）
  - `version.go` 语义化版本比较 `CompareVersions` 与最低版本校验
  - `executor.go` 执行器抽象与内存实现（可注入脚本化失败）
- `proxy/`：HTTP 请求代理，统一返回固定 `Envelope`，含确定性样例回包
- `cmd/freezed/`：可运行的演示服务

## HTTP 接口

所有请求都需带 `X-Client-Version: MAJOR.MINOR.PATCH`（也支持
`?client_version=`）。版本低于 `1.0.0` 返回 `426 Upgrade Required`，格式非法
返回 `400`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/sample/freeze` | 结构固定的样例冻结回包（内容确定性，可做版本对比） |
| POST | `/v1/pages/{id}/phases/hide` | 进入隐藏阶段并落盘 |
| POST | `/v1/pages/{id}/phases/sleep` | 进入休眠阶段并落盘 |
| POST | `/v1/pages/{id}/phases/leave` | 离开阶段并落盘 |
| POST | `/v1/pages/{id}/resume` | 恢复，仅重放安全操作（重复调用幂等） |
| POST | `/v1/pages/{id}/confirm` | 确认并执行一个危险操作 `{"op_id":"..."}` |
| POST | `/v1/pages/{id}/retry` | 仅重试失败分支 |
| POST | `/v1/pages/{id}/close` | 关闭，过期任务进入历史 |
| GET | `/v1/pages/{id}/snapshot` | 读取最近一次快照 |

固定回包信封字段：`ok, code, message, protocol, schema_version, trace_id,
page_id, timestamp, data`。`code` 为稳定机器码（`OK`、`ILLEGAL_PHASE`、
`NEEDS_CONFIRMATION`、`ALREADY_RESUMED`、`UNSUPPORTED_VERSION` 等），客户端不应
解析 `message` 文本做分支。

## 运行与测试

```bash
go test ./...                 # 单元 + HTTP 端到端测试
go test -race ./...           # 竞态检测
PORT=19091 go run ./cmd/freezed
curl -H 'X-Client-Version: 1.0.0' http://localhost:19091/v1/sample/freeze
```

## 典型代码用法

```go
registry := freeze.NewRegistry()
m := registry.Get("page-1")
m.SaveDraft("comment", "草稿内容")
m.RegisterTimer("autosave", 250*time.Millisecond)
m.EnqueueOperation("safe-1", "prefetch", "/api/x", freeze.SafetySafe)
m.EnqueueOperation("pay-1", "payment", "order-7", freeze.SafetyDangerous)

m.Hide()                      // 隐藏：落盘草稿/计时/待办
m.Sleep()                     // 休眠：再次落盘
report, _ := m.Resume(ctx)    // 只执行 safe-1，pay-1 进入待确认
m.ConfirmDangerous(ctx, "pay-1") // 用户再次确认后才执行危险提交
m.RetryFailed(ctx)            // 仅补做失败的操作
m.Close()                     // 过期任务进入 history
```
