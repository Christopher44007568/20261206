# Worker 任务失败报告中心

从零实现的 Worker 任务失败报告中心（纯 Go 标准库，无外部依赖，离线可测）。
按 **输入 × 当前阶段 × 错误类型** 对失败项分组，展示已完成与未执行范围，
支持对单个失败组单独重试，并保证 Worker/报告中心重建后报告不丢、成功任务不重复执行。

## 目录结构

- `failcenter/`：核心领域服务
  - 事件溯源：所有状态变更先追加到 JSONL 事件日志（`fsync`），再更新内存
  - `center.go`：作业创建、任务认领、租约回收
  - `results.go`：成功/失败上报与冲突检测
  - `retry.go`：失败组重试与取消
  - `report.go`：报告组装（已完成/未执行范围、活动/已解决分组、重试、冲突）
  - `state.go`：事件重放与确定性分组 ID
- `httpapi/`：基于 `httptest` 的本地联调测试端点
  - 中间件记录每次请求的来源（`X-Source-ID`，缺省回退到 `RemoteAddr`）
  - 每个测试用独立 `t.TempDir()`，并发测试天然隔离
- `worker/`：Worker 执行器与 HTTP 客户端
  - 轮询认领任务、执行 `StepHandler`、上报成功或分类失败
  - `Service` 接口同时被进程内 Center 与 HTTP 客户端实现，两种联调方式行为一致
- `cmd/failcenterd/`：端到端演示入口

## 核心保证

- **失败分组**：分组 ID 由 `(inputId, stage, errorType)` 的 SHA-256 确定性生成，
  同一失败在重建后仍落入同一组；同 key 不同错误类型会产生不同组。
- **只重试失败组**：`POST /retries` 仅为该组对应的失败 key 创建新任务，
  成功 key 永远不会重新入队，因此成功任务绝不二次执行。
- **重建不丢报告**：`Open(dir)` 重放 `events.log`，完整恢复报告、已完成范围、
  失败证据、重试记录与未执行队列；`-race` 下有专门测试覆盖。
- **取消不删证据**：取消重试只把仍在排队的重试任务标记为 `canceled`
  （显式 `task_canceled` 事件），历史失败记录、冲突与已取消重试全部保留。
- **冲突可见**：
  - 成功后到达的失败上报 → HTTP 409 + `failure_after_success` 冲突，已完成范围不变
  - 重复成功上报 → `success_after_success` 冲突，幂等忽略
  - 同 key/同错误类型但消息不一致 → `failure_payload_divergence`，
    保留双方载荷与字段级 `FieldDiff`，失败证据仍正常入库
- **并发隔离**：Center 内部互斥；HTTP 测试端点每个实例独立目录；
  并发重试同一组只允许一个生效，其余返回 `ErrRetryInFlight`。
- **租约回收**：Worker 崩溃导致的过期认领由 `ReapExpiredLeases`
  （或 `POST /maintenance/reap`）重新入队，尝试次数保持不变。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/jobs` | 创建作业并按输入×阶段入队 |
| GET | `/report` | 完整失败报告 |
| POST | `/tasks/claim` | Worker 认领下一个待执行任务 |
| POST | `/tasks/{taskId}/success` | 上报成功 |
| POST | `/tasks/{taskId}/failure` | 上报失败（`errorType` + `message`） |
| POST | `/retries` | 仅对指定失败组创建重试任务 |
| POST | `/retries/{retryId}/cancel` | 取消重试（保留证据） |
| GET | `/retries` | 查看重试列表与状态 |
| GET | `/sources` | 查看请求来源审计记录 |
| POST | `/maintenance/reap` | 回收过期租约 |

所有写接口都读取 `X-Source-ID` 请求头并随事件持久化，
因此报告中的每条失败记录、重试与冲突都可追溯到来源。

## 本地运行与测试

```bash
go test -race ./...

# 端到端演示：失败 -> 分组 -> 重试 -> 关闭并从事件日志重建
FAILCENTER_DIR=$(mktemp -d) go run ./cmd/failcenterd
```

在测试代码里联调单个 HTTP 实例：

```go
env := httpapi.NewTestEnv(t)        // 磁盘日志，可验证重建
// 或 httpapi.NewInMemoryTestEnv(t) // 纯内存，速度更快
env.Server.URL                      // httptest 服务地址
```
