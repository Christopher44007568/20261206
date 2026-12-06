# 跨路由批量选择保持

本地优先的跨路由批量选择应用。列表、详情、批量任务、结果对比和失效清单共享同一份按稳定记录 ID 保存的状态；从列表进入详情再返回时，选择集合、筛选条件、页码和滚动位置都会恢复。

## 快速运行

要求 Go 1.22+；单元测试与浏览器脚本使用 Node 20+。

```bash
go run .
```

打开 `http://127.0.0.1:18035`。默认监听 `127.0.0.1:18035`，可用 `PORT=18036` 或 `ADDR=127.0.0.1:18036` 覆盖，静态目录可用 `-web web` 指定。

也可以使用 npm 脚本：

```bash
npm run test:all      # Go 测试 + Node 纯状态核心测试
npm run check:js      # 所有浏览器 JS 语法检查
npm run smoke:e2e     # 构建并启动 Go 服务，运行 Playwright 真实路由场景
```

`cmd/server/main.go` 提供相同的独立入口；浏览器冒烟脚本显式构建该入口。浏览器冒烟脚本会自动构建并启动 Go 服务；当前机器上若项目未安装 Playwright，它会回退使用 `/home/hj/pwtest/node_modules/playwright` 或相邻任务的 Playwright。

## 路由与状态

- `#/list`：筛选工具栏、稳定 ID 复选框、分页、滚动位置和“模拟途中删除”。
- `#/records/REC-xxx?from=list`：详情与 Go 固定字段契约；返回列表恢复原筛选和滚动。
- `#/batch`：选择篮、可取消任务、进度、继续未完成、再次执行同类动作和结果对象。
- `#/compare`：选择任意两次运行，展示新增/缺失/更新差异；每个差异都有 `#/records/...?from=compare` 来源链接。
- `#/invalid`：途中删除记录的失效清单、重新校验、恢复到选择和本地条目移除。

浏览器状态保存在 `localStorage` 的 `cross-route-batch-selection:v1`，包含选择 ID、筛选、分路由滚动检查点、目录元数据、失效清单、任务、运行快照和对比选择。清空选择只修改该本地集合，不调用业务记录删除接口。

## Go 固定字段代理

`GET /api/proxy/cross-route-batch-selection` 是面向功能名“跨路由批量选择保持”的本地请求代理，返回稳定契约 `cross-route-batch-selection-v1`。记录 DTO 始终只有以下固定字段：

`id`、`title`、`category`、`status`、`updatedAt`、`version`、`detailRoute`、`source`。

必要元数据放在信封中：`feature`、`featureKey`、`contractVersion`、`requestId`、`servedAt`、`fixedFields`、`metadata`（视图、总数、页码、页大小、筛选、来源路由、上游）和 `items`。

其他本地接口：

- `GET /api/health`：服务与契约健康状态。
- `GET /api/records/availability?ids=REC-001,REC-002`：返回仍存在和已缺失的稳定 ID。
- `POST /api/admin/records/delete`：显式模拟业务记录在往返途中被删除。
- `POST /api/admin/reset`：重置 24 条本地种子台账。
- `POST /api/batch/actions/apply`：按 `action + recordId` 对结果对象做创建或更新。
- `GET /api/batch/objects?action=mark-review`：查看幂等 upsert 后的服务端对象。

## 关键行为

- 跨路由选择只保存稳定记录 ID，并使用保序去重集合；多次列表/详情往返不会重复加入同一记录。
- 列表滚动位置在 `scroll` 帧回调中按路由保存，点击详情链接前立即落盘；返回并渲染当前页后恢复像素位置。
- 进入列表或失效清单时调用可用性接口；选中记录若已被删除，会从活动选择移入去重的失效清单，并保留其他选择。
- 失效清单记录 `reason=record_deleted`、首次/最近发现时间、标题、来源路由；重置台账后可重新校验并恢复。
- “清空选择”只清空 `selection.ids`，不会调用 `/api/admin/records/delete`；E2E 会在清空后再次读取业务记录确认仍存在。
- 批量任务逐项调用 Go action 接口，支持取消标志和进度；取消后可继续未完成项，也可从任务卡再次执行同类动作。
- Go 端以 `action:recordId` 为对象键执行 upsert：已有对象增加 `revision` 并更新，不创建复制对象；浏览器结果表也按记录 ID 覆盖。
- 每次执行生成运行快照；对比两次运行时按稳定 ID 比较 outcome、operation、revision 和值签名，差异项携带详情来源路由，可进入差异源并返回对比页。

## 代码结构

- `cmd/server/main.go`：HTTP 服务入口、端口和静态目录参数。
- `internal/crossselect/model.go`：固定契约、领域记录和 API 类型。
- `internal/crossselect/store.go`：并发安全种子台账、筛选分页、删除/重置、可用性和批量对象 upsert。
- `internal/crossselect/proxy.go`：固定字段投影、筛选解析、代理和可用性处理器。
- `internal/crossselect/server.go`：路由、健康检查、管理操作、批量动作和静态资源。
- `web/js/state-core.js`：本地状态工厂、持久化、选择/筛选/滚动/失效清单纯函数。
- `web/js/task-core.js`：任务生命周期、取消/恢复、结果 upsert、运行快照和差异比较。
- `web/js/api.js`：Go API 客户端。
- `web/js/router.js`：哈希路由解析、导航和订阅。
- `web/js/list-view.js`、`detail-view.js`、`batch-view.js`、`invalid-view.js`、`compare-view.js`：各路由视图。
- `web/js/app.js`：事件委托、异步加载、滚动恢复、任务执行器和控制器。
- `test/selection-core.test.mjs`：浏览器状态核心的 Node 测试。
- `internal/crossselect/server_test.go`：Go 契约、API 和 upsert 测试。
- `scripts/browser-smoke.mjs`：真实浏览器端到端场景，输出 `artifacts/browser-smoke-result.json` 和截图。

## 验证记录

- `go test ./...`：5 个 Go 测试通过。
- `node --test test/*.test.mjs`：7 个状态/任务核心测试通过。
- `node scripts/browser-smoke.mjs`：23 个真实浏览器检查全部通过，覆盖 23 项需求中的主链路和回归点。

该应用不依赖外部服务、数据库或前端构建步骤；Go 标准库提供本地代理和静态服务，浏览器端使用原生 ES Modules。
