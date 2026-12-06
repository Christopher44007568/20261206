# 本地化文案优先级排队器（uid5-0021）

一个零第三方 Go 依赖的本地全栈联调样例：Go 标准库提供版本化接口桩、优先级计算、多来源聚合、人工锁定/延后、内容核对、版本恢复和并发操作；原生 HTML/CSS/JavaScript 提供队列看板、只读页面原文、冲突来源、临时稿、历史抽屉和 Go 桩版本面板。

默认地址：`http://127.0.0.1:18021`。

## 需求覆盖

- **四维优先级**：每条来源按页面访问顺序 `visitOrder`、可见区域 `visibleRatio`、内容重要度 `importance`、到期时间 `deadline` 计算 0–100 分；权重为访问 `0.26`、可见 `0.20`、重要度 `0.34`、到期 `0.20`。得分相同时按最佳来源 ID 和队列 ID 稳定排序。
- **队列与原文隔离**：`internal/copyqueue.PageResource` 是页面/CMS 原资源，队列只保存派生条目、人工状态、冲突、临时稿和历史；锁定、延后、排序、草稿保存均不会写回页面正文。Go 测试会比较队列操作前后的资源 JSON 指纹。
- **人工锁定/延后**：锁定项进入人工 lane 并按锁定序号固定在自动评分项之前；延后项进入 deferred lane，到期后由 `List` 自动归队。两类操作只改变队列顺序。
- **同文多来源**：以 `语言 + 规范化文本` 的 SHA-256 前缀生成稳定 `TextKey`；例如首页和定价页的“开始免费试用”聚合为一个条目，保留两个来源、最高优先级来源、得分和指纹，并保留重复来源及访问顺序/可见比例/重要度/到期时间差异冲突。
- **页面更新后重新核对**：`POST /api/page/update` 模拟外部页面新版本；`POST /api/queue/reconcile` 比对来源内容指纹并追加 `content_drift` 冲突；`POST /api/queue/mutations` 的 `adopt_content` 可采用最新内容复核，冲突记录仍保留并标记已核对。
- **清空不删资源**：`POST /api/queue/clear` 先创建 `QV-SAFETY-*` 安全快照，再清空队列项和临时稿；`GET /api/queue/resources` 仍返回 10 个原资源，安全快照可完整恢复队列。
- **Go 桩响应版本**：所有队列状态响应带 `apiVersion`、`responseVersion`、`resultVersion` 和响应头 `X-Response-Version`。`v1` 返回扁平 legacy `queue[]`（整数 `priority`，无冲突/草稿/历史）；`v2` 返回完整聚合、冲突、草稿、版本和操作。`POST /api/stub/plan` 同样按 `apiVersion` 返回不同结构和 `RESULT-V1-*` / `RESULT-V2-*`。
- **旧版本恢复携带临时稿**：种子包含 `QV-OLD-20261206-01`，其中有 `TR-HERO-01`、`TR-DOCS-QS-01` 两份 v1 临时稿；当前草稿已更新到 v2。恢复旧版本时先保存当前安全快照，再深拷贝旧快照的队列和临时稿，草稿按原任务 `TaskID` 一起还原。
- **两处同时改动与历史查看**：`POST /api/queue/operations` 启动带延迟的异步操作；服务端用互斥锁和条目 `ItemVersion` CAS 仲裁。页面“两处同时改动演练”会并发发起 A 锁定、B 延后（各 1.2s）并打开历史抽屉；查看 `/api/queue/history`、版本和操作不会阻塞在途操作。旧基准提交返回 `409 version_conflict`。

## 快速运行

```bash
go run .
# 打开 http://127.0.0.1:18021

PORT=18022 go run .
ADDR=127.0.0.1:18023 go run .
```

前端由 `web/embed.go` 通过 `//go:embed` 打包进 Go 二进制，不需要 Node 构建或 CDN。

## 验证命令

```bash
go test ./...
go test -race ./...
go vet ./...
npm run check:js

# 终端 1：go run .
npm run smoke:api

# 终端 2：启动带 CDP 的 Chromium（端口 29222）
# 终端 3：
CDP_URL=http://127.0.0.1:29222 npm run smoke:browser
```

当前环境已验证：`go test -race ./...`、`go vet ./...`、`npm run check:js`、`scripts/api-smoke.mjs`（32 项断言）和 Chromium CDP `scripts/browser-smoke.mjs`（17 项断言）均通过；首屏截图见 `artifacts/ui-overview.png`。
## 目录结构

```text
main.go                         Go 入口、优雅关闭、端口解析
go.mod                          仅使用 Go 标准库
internal/copyqueue/model.go     资源、来源、队列项、冲突、草稿、版本、操作模型
internal/copyqueue/score.go     四维评分、稳定排序、结果版本指纹
internal/copyqueue/seed.go      10 个只读页面资源与同文 CTA 多来源种子
internal/copyqueue/service.go   并发安全服务、视图组装、历史与计数
internal/copyqueue/aggregate.go 文本归一化、多来源聚合、冲突和状态指纹
internal/copyqueue/bootstrap.go 旧版本/当前版本、锁定/延后和临时稿种子编排
internal/copyqueue/actions.go   锁定、延后、草稿、清空、重扫、页面更新
internal/copyqueue/reconcile.go 页面内容核对、漂移冲突、采用最新内容
internal/copyqueue/versions.go  追加式快照、安全快照、旧版本恢复
internal/copyqueue/operations.go 延迟异步操作、轮询、取消
internal/stub/stub.go           版本目录和 v1/v2 接口桩计划结果
internal/server/server.go       路由、JSON/错误映射、版本头、静态资源
internal/server/handlers_*.go   队列、桩和 HTTP 端到端处理器
web/index.html                  页面骨架与历史抽屉
web/styles.css                  响应式视觉样式
web/dom.js                      DOM/格式化/toast 工具
web/api.js                      fetch API 客户端
web/render.js                   原文资源、队列卡片、评分因子渲染
web/panels.js                   临时稿、历史、版本、桩输出、详情弹窗
web/app.js                      状态加载、徽章和刷新编排
web/events.js                   事件委托、并发演练、恢复/清空/桩交互
scripts/api-smoke.mjs           无依赖 Node API 冒烟（32 项）
scripts/browser-smoke.mjs       无依赖 CDP Chromium 冒烟（17 项）
```

## API 速查

所有接口返回 JSON；写接口使用 `POST` 和 JSON body。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查、功能名、当前响应版本和计数 |
| `GET /api/stub/versions` | Go 桩支持的 v1/v2 版本目录 |
| `POST /api/stub/plan` | 提交来源信号，按 `apiVersion` 返回版本化评分计划 |
| `GET /api/queue/state?api_version=v1\|v2` | 队列完整视图或 v1 扁平 legacy 视图；也支持 `X-Queue-Api-Version` |
| `GET /api/v1/queue/state`、`GET /api/v2/queue/state` | 固定版本别名 |
| `GET /api/queue/resources` | 只读页面原资源，清空队列后仍保留 |
| `GET /api/queue/history` | 追加式操作历史 |
| `GET /api/queue/versions` | 版本快照摘要 |
| `POST /api/queue/versions` | 创建手动快照，body `{label,actor}` |
| `GET /api/queue/versions/{id}` | 查看快照中的条目和临时稿 |
| `POST /api/queue/versions/{id}/restore` | 先建安全快照，再恢复旧队列和随任务临时稿 |
| `POST /api/queue/mutations` | 同步动作：`lock/unlock/defer/undefer/save_draft/adopt_content/clear/rescan/reconcile` |
| `POST /api/queue/operations` | 创建带 `delayMs` 的异步协作操作，返回 `202` 和 operation |
| `GET /api/queue/operations/{id}` | 轮询异步操作状态和结果/错误 |
| `POST /api/queue/operations/{id}/cancel` | 取消仍处于 pending 的操作 |
| `POST /api/queue/reconcile` | 比对当前页面资源与队列来源指纹 |
| `POST /api/queue/clear` | 创建安全快照后清空队列，不删除资源 |
| `POST /api/queue/rescan` | 从当前页面资源重新扫描并入队 |
| `POST /api/page/update` | 本地桩模拟外部页面更新一个文案和 revision |

写操作的 `baseVersion` 对应队列条目的 `itemVersion`；旧基准提交返回 `409 version_conflict`。草稿保存使用草稿自身版本作为 `baseVersion`。

## 演示路径

1. 打开页面，查看左侧 10 个只读页面资源和右侧 8 个活动队列项；Hero 因人工锁定位于锁定 lane 首位，CTA 因访问顺序和评分最高在自动排序中领先。
2. 展开“开始免费试用”卡片，查看两个来源、最高优先级来源和 5 条重复/元数据冲突。
3. 点击卡片上的“人工锁定”或“延后 1/3/7 天”，观察队列顺序和计数变化；左侧原文资源文本保持不变。
4. 点击“两处同时改动演练”，历史抽屉自动打开；观察 A/B 两个 1.2s 操作从 pending/running 到 succeeded，历史列表追加锁定和延后。
5. 在历史面板恢复 `QV-OLD-20261206-01`，确认当前 v2 临时稿被旧版 v1 临时稿替换，且 `TR-HERO-01`、`TR-DOCS-QS-01` 任务和草稿一起恢复。
6. 点击“模拟页面更新”，系统自动核对并出现内容漂移冲突；点击“采用最新内容核对”后待核对计数归零，但漂移冲突保留为已核对记录。
7. 点击“调用 v1/v2 桩计划”，对比 `responseVersion`、`resultVersion` 和返回结构。
8. 点击“清空队列”，确认队列为空、10 个页面资源仍在；可在历史中恢复清空前安全快照。
## 设计说明

- 服务端状态为内存态，进程重启回到确定性种子；快照、历史和操作台账用于本次运行内的可核对证据。
- `Service` 使用单互斥锁串行化状态变更；延迟操作在锁外等待，提交时再进入临界区，因此查看历史和轮询不会被 1.2s 延迟阻塞。
- 快照和视图通过 JSON 深拷贝返回，避免调用方修改服务端内部切片/指针；空集合在 API JSON 中统一输出为 `[]`。
- 前端无框架、无 npm 运行时依赖；`npm run check:js` 只做语法检查，`scripts/*smoke.mjs` 使用 Node 内置 fetch/WebSocket 和本机 Chromium CDP。
- 若共享 `/tmp` 空间不足，可将 Go 临时目录指到工作区：`GOTMPDIR=$PWD/.tmp TMPDIR=$PWD/.tmp go test -race ./...`。

## 测试覆盖

Go 测试覆盖：

- 10 个资源聚合为 9 个条目；重复 CTA 保留两个来源、最高优先级和字段冲突。
- 锁定 lane 优先于自动评分，解锁后恢复评分顺序；延后进入 deferred lane。
- 锁定/延后/草稿/清空均不改变页面资源 JSON。
- 条目 CAS：旧基准返回 `409`；16 个同基准并发锁定只有一个成功，其余得到版本冲突。
- 旧版本恢复会还原两份 v1 临时稿及其原任务，并创建恢复前安全快照。
- 清空保留 10 个资源，安全快照可恢复 9 个条目和 2 份草稿。
- 页面更新、重复核对幂等、漂移冲突保留、采用最新内容后标记已解决。
- 两个 40ms 异步操作执行期间并发读取历史/队列，操作均成功且历史包含动作。
- HTTP 层覆盖 v1/v2 版本头与载荷、桩版本结果差异、409、恢复、清空、资源保护、静态嵌入资源和异步轮询。

浏览器冒烟使用本机 Chromium 的 CDP，不依赖 npm 包：

```bash
# 终端 1
go run .

# 终端 2
/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome \
  --headless=new --no-sandbox --disable-dev-shm-usage \
  --remote-debugging-port=29222 --remote-allow-origins=* \
  --user-data-dir=/tmp/lpq-chrome about:blank

# 终端 3
CDP_URL=http://127.0.0.1:29222 npm run smoke:browser
```

预期输出分别为 `API_SMOKE_OK (32 assertions)` 和 `BROWSER_SMOKE_OK`。
