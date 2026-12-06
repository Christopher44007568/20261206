# 延迟路由加载错误恢复（UID5-0034）

按路由延迟加载的阅读模块演示：可取消的加载占位、`资源 / 代码 / 版本` 三类失败区分、
单模块重试隔离、表单与选择跨重试/跨路由保留、连续失败熔断、版本不匹配强制刷新、
迟到结果与 Go mock server 真实结果对账、取消后任一分支异常都停在明确节点。

## 需求对照

| 需求 | 实现 | 核对方式 |
| --- | --- | --- |
| 按路由延迟加载阅读模块 | 哈希路由 `#/read/tech|literature|history` 首次进入时动态 `import('/js/modules/<key>.js')`；演练区 `drill-a/drill-b` 走 `plan → entry → content → render` 管线 | `tools/e2e-lazy-route.mjs` 路由断言；`npm test` |
| 可取消的加载占位 | loading 占位含旋转块、阶段文案与「取消加载」按钮；取消后进入显式 `canceled` 节点与「重新加载该模块」 | E2E `cancel commits...`；`controller.test.js` 取消用例 |
| 区分资源 / 代码 / 版本 | `web/js/errors.js` 分类器：409 `MODULE_VERSION_MISMATCH`→version；404/502/503/分块导入失败/网络错误→resource；模块求值抛出（`CODE_MODULE_EVAL_THREW`/SyntaxError 等）→code；Abort→canceled | `errors.test.js` 6 例；E2E 四类面板断言 |
| 重试只重建失败模块 | 每个模块一个 `LazyRouteController`，独立 generation/cycleToken/AbortController；A 重试不动 B | E2E `other module B is not rebuilt`；`controller.test.js` 隔离用例 |
| 表单和选择保留 | `web/js/prefs.js` 持久化到 localStorage，位于所有模块控制器之外；字号/主题/行距/书/分类/批注/滚动开关统一绑定并生成摘要 | E2E 表单与跨重试/跨路由断言；`prefs.test.js` |
| 连续失败停止自动重试 | 资源错误初始 + 最多 2 次自动重试（共 3 次），熔断文案「已连续失败 3 次」；版本/代码为终态不自动重试 | `controller.test.js` 熔断用例；E2E 账本恰好 3 条 plan |
| 版本不匹配提示刷新 | 409 v9 vs v3 面板只提供「刷新页面 · 加载新版代码」与「重新检测版本」，不提供旧代码重试 | E2E version 检查（含无 retry-module 断言） |
| Go mock server 请求/返回顺序一致、可核对 | `internal/lazyroute/ledger.go` 互斥账本按到达分配 `seq`，记录 requestId/cycleToken/label/status/resultToken/clientCanceled；`/api/ledger` 与左侧「请求返回顺序」面板逐条展示 | `server_test.go` 顺序/竞态/取消迟到用例；E2E 账本配对 |
| 迟到结果展示与真实结果一致 | cycleToken 端到端关联；DOM 令牌与账本 `resultToken` 比对；取消后卡片保持 `canceled`，核对行展示服务器真实结果（含 `请求被取消`） | E2E late/cancel 对账 4 项；`ledger-client.test.js` |
| 取消后任一分支异常停在明确节点 | cancel 立即提交 `canceled` 并递增 generation、abort 信号、清重试；迟到成功/资源/代码/版本 rejection 全部被 generation/状态守卫拦截 | `controller.test.js` 4 个取消分支用例 + 定时器用例 |

## 快速开始

```bash
# 1. 安装前端测试/E2E 依赖（Playwright 1.65.2；Chromium 优先使用 ~/.cache/ms-playwright/chromium-1255）
npm install

# 2. 启动 Go mock server（同时托管 web/ 静态资源与 /api；默认 127.0.0.1:18034）
go run ./cmd/server -web ./web
# 打开 http://127.0.0.1:18034/#/lazy-error

# 3. 一键自检（JS 语法 + 27 个 Node 测试 + go vet + Go 测试）
npm run verify

# 4. 浏览器端到端（自动构建 Go server、随机端口、Playwright 跑 29 项检查，
#    写出 artifacts/e2e-result.json 与三张截图；无需手动启动 server）
npm run smoke

# 5. 并发竞态检查
GOCACHE=$PWD/.build/gocache GOTMPDIR=$PWD/.build/tmp go test -race -count=1 ./...
```

> 容器内 `/tmp` 为接近写满的 tmpfs 时，构建/测试请把 `GOTMPDIR`、`TMPDIR` 指向
> 工作区 `.build/tmp`（`npm run smoke` 内部已自动处理）。

## 架构

- `cmd/server/main.go`：Go 入口，`-addr/-web/-late-delay` 参数。
- `internal/lazyroute/`：
  - `ledger.go`：并发安全的顺序账本（`Begin/Complete/Snapshot`）、requestId/结果令牌生成、每模块顺序令牌。
  - `server.go`：HTTP 路由、JSON 信封、静态 ES Module 托管（`.js` 显式 `text/javascript`）。
  - `scenarios.go`：场景脚本与 `plan/content/article` 处理器、三类错误契约、1.4s 迟到延迟、取消后仍跑完并记录真实结果。
  - `server_test.go`：健康/静态、版本 409、自动失败顺序、取消后迟到真实结果、20 并发账本竞态、特殊入口与文章。
- `web/`：原生 ES Module 前端，无框架、无打包步骤。
  - `js/config.js`：版本常量、场景/选项、偏好枚举。
  - `js/errors.js`：`ModuleLoadError` 与 `classifyError` 分类器。
  - `js/prefs.js`：`ReaderPrefs` 持久化仓库（表单唯一数据源）。
  - `js/ledger-client.js`：账本客户端 + `findRealOutcome/reconcileView/orderRows` 纯对账函数。
  - `js/controller.js`：`LazyRouteController` 状态机（idle/loading/ready/error/canceled、generation 守卫、AbortController、自动重试熔断、取消终态、账本对账）。
  - `js/pipeline.js`：浏览器管线 `BrowserPipelineLoader`（真实 fetch + 动态 import）与路由 `RouteModuleLoader`。
  - `js/view.js`：`CardView` 状态渲染（全部 `data-testid` 钩子与中文文案）、轨迹/账本面板。
  - `js/lab.js`：错误恢复演练页（场景栏、A/B 双卡、三个一键演练）。
  - `js/reader.js`：`#/read/:key` 阅读视图与书架。
  - `js/app.js`：表单绑定、哈希路由、账本轮询、`window.__LRR__` 验证钩子。
  - `js/modules/*.js`：真正的懒加载模块：`drill-entry.js`、故意求值抛错的 `broken-code.js`、路由块 `tech/literature/history.js`。
  - `js/*.test.js`：27 个 `node:test` 用例（errors 6 / prefs 4 / ledger-client 4 / controller 13）。
- `tools/e2e-lib.mjs`、`tools/e2e-checks.mjs`、`tools/e2e-checks-late.mjs`、`tools/e2e-lazy-route.mjs`：Playwright 端到端。

## Mock API 与场景契约

| 端点 | 说明 |
| --- | --- |
| `GET /api/health` | 服务名 `lazy-route-error-recovery-mock`、页面代码版本 `v3` |
| `GET /api/plan?module&scenario&cycle&attempt` | 清单阶段；成功返回 `entry/contentUrl/requestId/seq`；失败返回 `{error:{code,httpStatus,phase,requestId,...}}` |
| `GET /api/content?requestId&module&scenario&cycle&delayMs` | 内容阶段；`late-ok/cancel-race` 脚本延迟 1400ms；完成后写入 `resultToken`，若客户端已断开则 `clientCanceled=true` |
| `GET /api/article/{tech\|literature\|history}` | 路由阅读正文与 `REAL-<key>-####` 令牌 |
| `GET /api/ledger?module&script&scenario` | 顺序记录与 `order` 摘要 |
| `POST /api/ledger/reset` | 清空账本 |

场景 id：`normal`、`late-ok`、`cancel-race`、`version`（409，服务器 v9/页面 v3）、
`resource-502`、`resource-503`、`auto-fail`（每次 502，标签 `auto-fail-1..3`）、
`chunk-404`（入口指向不存在的 `/js/modules/missing-chunk.js`）、
`code-fault`（入口 `broken-code.js` 顶层抛 `CODE_MODULE_EVAL_THREW`）。

## 状态机要点

- 每次 `load()` 生成新 `generation` 与 `cycleToken`，并中止上一个 `AbortController`；
  所有异步提交前校验 generation 与 `canceled` 节点，旧周期的迟到成功/失败都不能覆盖当前状态。
- `cancel()` 同步把卡片提交到 `canceled` 明确节点、递增 generation、中止信号、清除重试等待；
  服务器仍把真实迟到结果写入账本，UI 核对行展示同一令牌，但模块节点保持「已取消」。
- 资源错误在同一 cycle 内自动重试至多 2 次（共 3 次请求），达到上限熔断；
  版本/代码错误立即终态。用户手动「重试/重新加载/应用场景」只重建所选模块。
- 偏好保存在外壳，不随控制器重建或路由切换而重置；阅读正文通过
  `--reader-font-size / --reader-line-height` 变量应用偏好。

## 证据

- `artifacts/e2e-result.json`：最近一次 `npm run smoke` 的 29 项结构化检查（全部 ok，`pageErrors=[]`）。
- `artifacts/smoke-npm.log`：完整 PASS 输出。
- `artifacts/e2e-version-mismatch.png`、`artifacts/e2e-cancel-race.png`、`artifacts/e2e-final.png`：浏览器实测截图。
- `artifacts/VERIFICATION.md`：本机自检报告与复现命令。

验证钩子：浏览器控制台可使用 `window.__LRR__`（`prefs`、`ledger`、`lab.controllers.a/b`、
`readers`、`refreshLedger()`、`router.go(hash)`）。
