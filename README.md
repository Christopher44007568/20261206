# 前端定时器清理向导（Timer Cleanup Wizard）

本地独立运行的前端定时器清理演练工具。它包装浏览器原生 `setInterval`、`setTimeout`、`requestAnimationFrame` 及对应取消函数，记录每个任务的**类型、创建堆栈位置、所属组件、预期清理点、持有方和生命周期状态**；组件卸载后重新检测，列出仍未停止的任务。用户可固定一个任务，按“核对证据 → 确认外部持有 → 执行清理 → 重新检测”的步骤逐项处理。

清理流程与 Go 标准库 mock server 联动：指定的 `TMR-CHART-1` 服务端校验分支第一次确定性返回 `503`，同一失败分支重试时返回成功；每次响应都有 `replayKey`，可通过回放接口取回同一 HTTP 状态和同一 JSON。前端审计中成功与失败分别留痕，“重试失败分支”只提交 `failed` 分支，不会再次停止已清理的定时器，也不会重复提交成功分支。

## 需求对照

| 需求 | 实现位置与行为 |
| --- | --- |
| 跟踪 interval、timeout、rAF 的创建位置 | `web/timer-tracker.js` 的 `installTimerTracking()` 包装三类创建 API；`parseStackLocation()` 解析 V8 堆栈中的文件、行、列、函数名，记录完整 frames |
| 记录所属组件 | `TimerRegistry` 维护组件 owner；`DemoComponent` 通过 `runWithOwner()` 在挂载/创建调用链中绑定 `CMP-CLOCK`、`CMP-FEED`、`CMP-CHART`、`CMP-TELEMETRY` |
| 记录预期清理点 | 每条记录包含 `expectedCleanup.label/method/location`，例如 `LegacyFeedPanel#cancelRetry() → clearTimeout(TMR-FEED-2)（未接入 dispose）` |
| 卸载后列出仍未停止任务 | `scenario.unmountAll()` 后 `registry.detect()` 得到 3 个残留：`TMR-FEED-2` timeout、`TMR-CHART-1` rAF 循环、`TMR-TELEMETRY-1` 外部持有 interval |
| 固定一个定时器逐步清理并重跑检测 | 列表“固定”为排他固定；`#pinned-panel` 展示三步向导；顶部“重新运行检测”刷新计数和清单 |
| 逐个清理后重新检测 | 每次清理后控制器立即 `renderAll()`；也可点击“重新运行检测”，残留计数和状态实时变化 |
| 已被其他代码持有的任务需要确认 | `TMR-TELEMETRY-1` 带 `externalHolders=[SharedTelemetryBus]`；未勾选/未传 `confirmed` 时 `registry.stop()` 与工作流都返回 `confirmation-required`，不调用取消函数 |
| 重复清理不报成功 | 已 `cleaned`、`stopped-externally`、`fired` 的任务再次清理返回 `already-cleaned` 等拦截码，并追加 `duplicate-cleanup-blocked` 审计；UI 横幅明确“未报告成功” |
| 组件卸载后不能重新创建遗漏定时器 | 已卸载 owner 的新注册在 `observe()` 抛 `ComponentUnmountedError`；包装器会立即取消刚创建的原生句柄；组件面板“尝试补建遗漏定时器”只产生 `timer-creation-blocked` 记录 |
| rAF 循环不被每一帧拆成噪声 | 同一 `loopKey` 的后续帧归并到稳定任务 `TMR-CHART-1`，保留 `generation` 与每代堆栈；卸载后已存在循环的后续帧作为同一任务世代延续，停止后的循环不能复活 |
| 恢复可见且成功/失败各有可追踪记录 | `CleanupWorkflow.audit` 是只追加事件流；分支保存每次 attempt、HTTP 状态、错误码、replayKey；页面右侧“清理分支”和“定时器清理追踪记录”双视图展示 |
| 重试只补做失败分支 | `retryFailedBranches()` 仅选择 `status:"failed"` 的分支；服务端校验失败后的重试只调用提交接口，不再次调用 `registry.stop()`；测试断言取消次数不变 |
| Go mock 处理失败重试并可回放同一结果 | `server/main.go` 提供固定剧本、首次 503、第二次 200、requestId 幂等、`GET /api/cleanup/replay/{key}` 原样回放、CORS 和静态托管；`server/main_test.go` 与 `test/server_smoke.mjs` 覆盖 |

## 技术栈与目录

- 前端：零运行时依赖的原生 ESM + HTML/CSS，可直接由 Go 服务托管。
- 核心：`web/timer-tracker.js`（追踪/状态机/堆栈）、`web/cleanup-workflow.js`（审计/分支/重试/API 客户端）、`web/scenario.js`（确定性演练组件）、`web/app.js`（DOM 控制器）。
- Mock：Go 1.24+ 标准库，无第三方依赖；`server/main.go`、`server/main_test.go`。
- 测试：Node 内置 `node:test` 核心测试、Node HTTP E2E、真实 Chromium Playwright 交互冒烟、Go 单元/契约测试。

```text
web/
  index.html              向导页面骨架与稳定 testid
  style.css               响应式状态化样式
  timer-tracker.js        全局定时器包装、堆栈解析、注册表、组件 owner、状态机、rAF 归并
  cleanup-workflow.js     清理分支、只追加审计、确认/重复守卫、失败重试、回放客户端
  scenario.js             四个演示组件与外部遥测总线，固定 7 条定时器记录
  app.js                  DOM 渲染、事件委托、浏览器启动引导
server/
  go.mod                  module timercleanupmock（仅标准库）
  main.go                 HTTP mock、失败剧本、回放存储、CORS、静态托管
  main_test.go            Go 契约测试
test/
  timer-tracker.test.mjs 追踪、堆栈、确认、重复、卸载禁建、rAF 归并、场景残留
  cleanup-workflow.test.mjs 工作流成功/失败、批量只重试失败、网络故障
  server_smoke.mjs        真实 go build + 启动 + HTTP 断言
  browser_smoke.mjs      真实 Chromium 25 项交互断言与截图
artifacts/
  browser-report.json     最近一次浏览器冒烟结构化结果
  screenshots/            关键流程截图
```

## 快速运行

```bash
npm run start:server
# 或：cd server && go run . -web ../web -addr 127.0.0.1:18472
```

打开 <http://127.0.0.1:18472/>。Go 服务同源托管页面和 API；页面右上角显示 `/api/cleanup/script` 的在线状态。若用其他静态服务器打开 `web/index.html`，可通过 `web/index.html?api=http://127.0.0.1:18472` 指定 Mock 地址。

推荐演练路径：

1. 页面初始挂载 4 个组件、7 条受跟踪定时器；顶部统计为追踪 7、活跃 7、外部持有 1。
2. 点击“卸载全部组件”或逐个卸载组件；检测后残留固定为 `TMR-FEED-2`、`TMR-CHART-1`、`TMR-TELEMETRY-1`。
3. 在 `CMP-FEED` 卡片点击“尝试补建遗漏定时器”，可见卸载后重建被阻止并写入失败审计。
4. 固定 `TMR-FEED-2`，在顶部向导点击“执行清理”，然后点击“重新运行检测”。
5. 固定 `TMR-TELEMETRY-1`；先直接清理会被确认闸门拦截，勾选外部持有确认后清理成功。
6. 再次点击该任务的清理按钮，验证重复清理被拦截且不新增分支尝试。
7. 固定 `TMR-CHART-1` 并清理：Go Mock 首次返回 503，分支记录失败；点击“重试失败分支”后仅补做该校验分支并成功。
8. 在分支记录中点击失败/成功回放键，右侧审计出现 `result-replayed`，横幅显示相同 HTTP 状态。
9. 点击“重置演练场景”可在新注册表中重建完整场景；重置不会让已卸载组件自行补建。

## 测试与验证

```bash
npm test                 # Node 核心 10 项：追踪状态机 + 清理工作流
npm run test:go          # Go 单元/契约测试（4 个测试函数）
npm run test:server      # 真实构建并启动 Go server 的 11 项 HTTP E2E
npm run test:browser     # 真实 Chromium 的 25 项端到端交互与截图
npm run test:all         # 依次运行以上全部套件
```

当前环境已验证：Node `v24.22.3`、Go `go1.27.4 linux/amd64`、Chromium 1255。核心 10 项、Go 4 个测试函数（含多个子断言）、server E2E 11 项、浏览器 25 项全部通过；浏览器无 `pageerror` 或意外 console error。最近结果见 `artifacts/browser-report.json`，截图见 `artifacts/screenshots/uid5-0027-01-mounted.png` 至 `uid5-0027-04-retry-success.png`。

浏览器冒烟使用本机 `/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome` 与 `/home/hj/pwtest/node_modules/playwright/index.mjs`；如路径不同，可用 `CHROMIUM_PATH` 和 `PLAYWRIGHT_ENTRY` 环境变量覆盖。Go/Node 测试默认把 Go 临时目录和构建缓存放到 `$HOME/.cache/timer-cleanup-go-*`，避免受限 `/tmp` 满盘影响。

## Go Mock API

所有 API 响应带 `X-API-Version: v1` 和 `Access-Control-Allow-Origin: *`；成功信封为 `status:"ok"`，失败为明确 HTTP 状态与 `status:"error"`、`code`、`message`。

- `GET /api/health`：服务名、剧本 ID、故障目标、回放数量和服务时间。
- `GET /api/cleanup/script`：固定失败规则。目标为 `TMR-CHART-1` / `BR-TMR-CHART-1`，第 1 次尝试返回 `503 MOCK_TRANSIENT_CLEANUP_VERIFY`，第 2 次返回 `200 CLEANUP_BRANCH_VERIFIED`。
- `POST /api/cleanup/branches`：提交一个定时器清理分支。请求体包含 `runId`、`branchId`、`timerId`、`kind`、`attempt`、`requestId`、`replayKey`、本地是否已停止及创建/清理点证据。相同 `requestId` 重放已记录响应；服务端按 `branchId` 维护尝试序号。
- `GET /api/cleanup/replay/{replayKey}`：返回该键记录的原始 HTTP 状态和 JSON；失败键回放仍为 503，成功键回放仍为 200。
- `GET /api/cleanup/replays`：列出回放键与调用日志。
- `POST /api/cleanup/reset`：清空 Mock 内存状态（测试/重复演练用）。
- `GET /` 与静态资源：`-web` 指向 `web/` 时托管页面和 ESM 模块。

固定演练数据不是外部随机样例：7 条记录的 ID、组件归属、遗漏点和外部持有关系都在 `web/scenario.js` 中确定性生成；Go 故障剧本只针对 `TMR-CHART-1` 的第一次服务端校验，因此无论用户先清理哪个任务，失败/重试语义都可重复。

## 核心状态语义

定时器记录状态：

- `active`：注册表认为句柄仍可能运行；rAF 循环以稳定 ID 表示当前世代。
- `cleaning`：正在执行取消。
- `cleaned`：向导或组件通过注册表取消成功。
- `stopped-externally`：包装后的原生取消函数被其他代码调用，注册表对账结果。
- `fired`：一次性 timeout/非循环 rAF 回调已完成。
- `failed`：取消函数抛错等本地失败。

清理分支状态：`pending → verifying → succeeded/failed`；需要外部确认时为 `confirmation-required`。审计事件只追加，包含 `cleanup-requested`、`confirmation-required`、`local-timer-stopped`、`duplicate-cleanup-blocked`、`timer-creation-blocked`、`cleanup-branch-failed`、`cleanup-branch-succeeded`、`retry-started`、`retry-batch-finished`、`result-replayed` 等类型。

重试边界：本地取消成功后才提交服务端校验；若 Mock 校验失败，定时器已经停止，重试只重新提交同一 `branchId` 的校验分支。若本地取消本身失败，重试才会再次进入本地清理路径。批量重试从 `branches` 中筛选 `failed`，成功分支不会进入请求列表。

## 设计说明

- 不依赖 React/Vue：题目中的“组件”用轻量生命周期 owner 表示，可直接在 Node 测试和真实浏览器中运行；若接入 React，只需在组件 `mount`/`effect` 中用 `registry.runWithOwner(componentId, ...)` 包裹创建调用，并在 cleanup 中调用 `registry.stop(record.id)`。
- 堆栈解析会过滤 `timer-tracker.js`、`cleanup-workflow.js`、Node 内部帧和 Playwright `InjectedScript` 运行时帧；页面应用代码帧保留为创建位置。
- 向导自身的横幅自动隐藏使用安装追踪前保存的原生 `setTimeout`，不会把 UI 基础设施误报为业务定时器。
- 不提交 git commit；如需重新运行全部验证，执行 `npm run test:all`。

Repository initialized for 20261206.
