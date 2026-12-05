# 20261206

Repository initialized for 20261206.

## 审阅筛选操作时间线

把审阅筛环节的连续条件修改合并为可解释操作块，支持回退到任意阶段；时间线与暂存记录按文档隔离，不存在全局撤销栈。Go 标准库提供本地 API，每个响应都标明版本，作为可核对依据。

### 运行

```bash
go run ./cmd/server          # 默认 :8080，可用 PORT 覆盖
go test ./...                # 单元 + HTTP 接口测试
```

打开 `http://localhost:8080` 使用界面，预置 `doc-alpha`、`doc-beta` 两份文档用于演示隔离。

### 需求对应

- 操作块合并：同一文档、同一任务身份、30 秒合并窗口、同一文档版本内的连续修改并入同一块，块内保留逐条可读变更（`internal/review/timeline.go`）。
- 回退任意阶段：`POST .../timeline/{blockId}/rollback` 恢复该块条件并重算结果，丢弃其后的块；前端回退与删块均弹确认框。
- 文档隔离：时间线、暂存任务、当前筛选/选择均挂在各文档状态下，切换文档只读取该文档数据，清空一份不影响另一份。
- 删除/清空语义：删块需确认；清空历史只移除时间线，当前筛选与选择保留（`ClearHistory` 不动这两个字段）。
- 版本标明与核对：每个响应带 `X-Review-Api-Version` 与 `X-Review-Doc-Version`；写请求用 `X-Expected-Doc-Version` 核对，版本落后返回 `409 stale_version`，旧结果不写入时间线，响应头回传当前版本供重跑。
- 结果隔离与核对：结果哈希由「文档 ID + 版本 + 条件 + 命中 ID」派生（`resultHash`），新版本重跑得到不同哈希；历史块永久保留其产生时的版本号。
- 暂存可续作：暂存任务带 `taskId` 身份，筛选变化后用同一身份 `resume`，记录 `resumedFrom`；任务同样按文档隔离并接受版本核对。

### API 概览（前缀 `/api/documents/{docId}`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/documents` | 文档列表，各文档版本随响应体返回 |
| GET | `/api/documents/{docId}` | 文档元信息、当前筛选与选择 |
| GET | `/items` | 审阅条目 + 当前版本 |
| POST | `/version-bump` | 模拟后台推送新版本 |
| POST | `/filter-runs` | 执行筛选并记录/合并操作块 |
| GET | `/timeline` | 该文档专属操作时间线 |
| POST | `/timeline/{blockId}/rollback` | 回退到指定阶段 |
| DELETE | `/timeline/{blockId}` | 删除单个操作块（需前端确认） |
| DELETE | `/timeline` | 清空历史，保留当前筛选与选择 |
| PUT | `/selection` | 更新当前选择 |
| POST | `/staging-tasks` | 创建/更新暂存任务 |
| POST | `/staging-tasks/{taskId}/resume` | 凭任务身份续作 |
| GET | `/staging-tasks`、`/staging-tasks/{taskId}` | 查询暂存记录 |

### 目录

- `cmd/server`：HTTP 服务入口，托管 API 与 `web/` 静态页。
- `internal/review`：领域模型、存储、时间线合并/回退、版本核对、暂存任务与 HTTP Handler。
- `web`：无构建步骤的原生 HTML/CSS/JS 界面。
