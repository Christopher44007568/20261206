# 跨页面选择快照工作台（uid5-0042）

Go 标准库后端 + 原生 ES Module 前端的本地演示。系统把跨页面勾选记录、排除项、筛选条件及筛选来源、跨页面环节检查点保存为不可变快照；支持两个快照双向比较、按差异勾选恢复、删除记录失效拦截、快照外当前选择保留、重复恢复去重，以及跨页面步骤部分失败后的断点重试。

## 运行

```bash
cd /home/hj/userfeedback2/uid5-0042
go run .
# 打开 http://127.0.0.1:18042
PORT=18042 ADDR=127.0.0.1:18042 go run .
```

也可以构建后运行：

```bash
go build -o .tmp/snapshot-workbench .
.tmp/snapshot-workbench
```

服务启动时会调用 `SeedDemo()`，预置三个页面、13 条记录（含 1 条已删除记录）、两份快照和一个在 `validate-selection` 步骤一次失败的跨页面运行。界面右上角“重置演示”或 `POST /api/reset` 可恢复该初始场景。

## 测试与验证

```bash
gofmt -w main.go internal/snapshot
go vet ./...
go test -count=1 ./...
go test -race -count=1 ./internal/snapshot
for f in web/js/*.js; do node --check "$f"; done

# 服务运行在 127.0.0.1:18042 时：
node scripts/browser-smoke.mjs
```

最近一次真实 Chromium 冒烟结果写入 `artifacts/browser-smoke.json`，截图写入 `artifacts/browser-smoke.png`：20 项断言全部通过，包含单字段筛选后跨页 DOM 行节点身份不变、恢复续跑阶段 `fullContainerRedraws=0` 且 `targetedRunPatches=3`、最终摘要显示 6 个已执行步骤、重复恢复仍为 7 条唯一选择、持久故障部分失败保留 7 条合并明细、清障后重试只完成未成功步骤。

## 需求对应

- **跨页面选择快照**：`Snapshot` 保存 `selection`（含记录所在页面与选择来源）、`exclusions`（含原因与来源）、`filter`（每个条件带 `source`，并保留筛选整体来源）和 `crossPage` 检查点。
- **两个快照比较**：`Compare` 生成稳定 ID 的 `DiffEntry`，分类为选中增删、排除增删改、筛选字段/来源变化、跨页步骤状态；响应同时原样返回 `baseExclusions/targetExclusions` 与 `baseFilter/targetFilter`，不会在差异计算中丢失来源。
- **选择性恢复**：恢复请求必须携带比较方向和勾选的 `diffIds`；服务端重新计算比较并只应用这些补丁。未勾选的查询字段、页面条件、排除项和当前选择均不被整体覆盖。
- **不复活已删除记录**：`add_selection` 补丁先核对 `Store.records` 墓碑；记录不存在或 `deleted=true` 时不加入选择，返回 `skipped.code=record_deleted`，并写入 `InvalidRecords` 失效清单。
- **不影响快照外当前选择**：恢复采用集合合并/精确补丁。例如当前存在快照外的 `REC-1004`、`REC-3004` 时，恢复 A→B 的选中差异后它们仍保留；未选择的筛选条件也保持现值。
- **重复恢复幂等**：选择与排除均按记录 ID 去重；同一批差异重复应用不会产生重复条目。带相同 `idempotencyKey` 的请求直接回放首次回执并标记 `replayed=true`。
- **失效清单**：比较快照和恢复拦截都会把已删除/不存在的快照引用写入 `State.invalidRecords` 与 `GET /api/invalid-records`，条目带 `snapshotId`、来源、原因和时间。
- **Go 空结果样例**：`GET /api/cross-page/samples/empty` 返回稳定的六步空结果样例（`sampleId=empty-cross-page-result-v1`、`repeatable=true`）；`POST /api/cross-page/runs` 传 `{"sample":"empty"}` 可跑完整空流程，便于重复测试。
- **单字段更新不全量重绘**：前端 `cross-page-ui.js` 以 `data-step-id` 和行内部件引用做键控 patch；筛选字段更新只调用筛选 API、刷新筛选 chips 和记录表，不调用跨页渲染器。恢复后续跑只对已有步骤行做状态/明细补丁，遥测记录 `fullContainerRedraws` 与 `targetedRunPatches`。
- **部分失败与断点重试**：Go 执行器按六个固定步骤顺序执行；某步失败后已成功步骤的 `StepDetail` 保留，失败步骤和后续步骤状态可查。`POST /api/cross-page/runs/{id}/retry` 跳过所有 `succeeded` 步骤，只重试 `failed/pending`；成功步骤 `Attempts` 不增加。支持 `once/persistent/clear` 故障模式。

## HTTP API

所有 `/api/*` 响应带 `X-CrossPage-Snapshot-API-Version: cross-page-selection-snapshot/v1`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查与 API 版本 |
| `GET` | `/api/bootstrap` | 一次获取状态、记录、快照、运行、故障、失效清单和流程定义 |
| `GET` | `/api/records?pageId=&query=&tag=&includeDeleted=` | 跨页面记录查询 |
| `POST` | `/api/records/{id}/delete` | 软删除记录并登记失效来源 |
| `POST` | `/api/selection/toggle` | 单条跨页勾选/取消 |
| `PUT` | `/api/state/selection` | 以去重后的完整选择集合更新当前选择 |
| `PATCH` | `/api/state/filter` | 局部更新一个筛选条件或 `__source__` 筛选来源 |
| `PUT` | `/api/state/filter` | 替换完整筛选对象 |
| `POST` / `DELETE` | `/api/exclusions`、`/api/exclusions/{recordId}` | 新增/更新或移除排除项 |
| `GET` | `/api/invalid-records` | 已删除/不存在记录的失效清单 |
| `GET` / `POST` | `/api/snapshots` | 列出快照 / 保存当前状态与可选跨页检查点 |
| `GET` | `/api/snapshots/{id}` | 读取不可变快照 |
| `POST` | `/api/snapshots/compare` | `{baseSnapshotId,targetSnapshotId}` 返回保留上下文的差异 |
| `POST` | `/api/snapshots/restore` | 按 `diffIds` 选择性恢复，支持 `idempotencyKey` |
| `GET` | `/api/cross-page/flow` | 六个跨页步骤定义 |
| `GET` | `/api/cross-page/samples/empty` | 可重复的 Go 空结果样例 |
| `GET` / `POST` | `/api/cross-page/runs` | 列出运行 / 按当前状态、快照或 `sample:"empty"` 创建运行 |
| `GET` | `/api/cross-page/runs/{id}` | 读取步骤、尝试次数、错误和成功明细 |
| `POST` | `/api/cross-page/runs/{id}/retry` | 只重试未成功步骤 |
| `POST` | `/api/cross-page/snapshots/{snapshotId}/run` | 从快照中的跨页检查点创建运行并续跑 |
| `GET` / `POST` | `/api/cross-page/faults` | 查询或设置 `once/persistent/clear` 步骤故障 |
| `POST` | `/api/reset` | 重置为确定性演示数据 |

## 目录结构

- `main.go`：服务入口、端口配置和 `//go:embed web` 静态资源。
- `internal/snapshot/model.go`：记录、筛选、排除、快照、差异、恢复结果、跨页运行等类型。
- `internal/snapshot/store.go` / `seed.go` / `demo.go`：并发安全内存存储、种子数据和演示快照/部分失败运行。
- `internal/snapshot/snapshot.go`：快照创建、双向比较、差异分类与来源保留。
- `internal/snapshot/restore.go`：选择性补丁合并、删除守卫、失效登记和幂等回执。
- `internal/snapshot/crosspage.go` / `steps.go`：六步跨页执行器、故障注入、断点重试和空结果样例。
- `internal/snapshot/server.go` / `handlers_*.go`：HTTP 路由、JSON 契约和错误映射。
- `internal/snapshot/*_test.go`、`main_test.go`：领域规则、race 和 HTTP/内嵌资源测试。
- `web/index.html`、`web/css/styles.css`：工作台布局与响应式样式。
- `web/js/api.js`：同源 API 客户端。
- `web/js/views.js`：快照差异、记录、失效清单和恢复结果模板。
- `web/js/cross-page-ui.js`：键控步骤行渲染与重绘遥测。
- `web/js/workbench.js` / `app.js`：事件绑定、状态加载和页面控制器。
- `scripts/browser-smoke.mjs`：真实 Chromium 端到端冒烟与报告/截图生成。
- `artifacts/browser-smoke.json`、`artifacts/browser-smoke.png`：最近一次浏览器验证证据。

## 推荐手工演练

1. 打开页面，确认右侧跨页环节 `RUN-0001` 在“校验记录有效性与排除项”失败，前四步成功明细可见。
2. 点击“重试未完成步骤”，失败校验和后续生成步骤执行，前四步尝试次数仍为 1。
3. 在筛选栏把标签改为 `VIP`：记录列表刷新，但跨页步骤行 DOM 节点身份和容器不变，遥测显示容器全量重绘为 0。
4. 保持默认 `SNAP-0001 → SNAP-0002` 比较，查看 9 个可恢复差异及保留的 A/B 排除项与筛选来源；取消不需要的差异。
5. 点击“应用勾选差异并续跑环节”：只应用勾选补丁，恢复结果列出新增/移除和失效拦截；新运行从快照检查点续跑，仍使用同一批步骤行节点。
6. 再次点击“应用勾选的差异”，选择集合仍为 7 条且无重复。
7. 在故障区选择 `build-result + 持续性失败`，运行当前选择可看到 5/6 成功且合并明细保留；改为“清除故障”后重试，仅构建步骤再次执行并成功。
8. 点击“Go 空结果样例”，可重复获得六个空步骤明细；也可用 `curl http://127.0.0.1:18042/api/cross-page/samples/empty` 重复验证。
