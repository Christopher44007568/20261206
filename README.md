# 前端资源失败降级编排器（resource-fallback-orchestrator）

在本地模拟**脚本、样式、字体、图片**四类前端资源各自失败，对一个内嵌预览页编排三条降级路径：**替代资源 / 静态占位 / 禁用功能**。所有资源加载均为浏览器内存中的本地桩，**不发起任何真实网络请求**；Go 提供测试端点，在降级响应中标明 `version` / `responseVersion`，并保证资源、决策、功能与台账的**稳定顺序**。

## 运行

```bash
go run .                # 默认 :8090，被占用时自动顺延 8091-8120
PORT=18012 go run .     # 或 PORT 指定端口；ADDR=127.0.0.1:18012 可精确绑定
```

打开日志中的 `http://localhost:<port>/` 即可使用控制台与预览页。前端通过 `//go:embed web` 打包进二进制，无 npm 构建步骤。

## 验证

```bash
go test -count=1 ./...          # 裁决纯函数 + HTTP 契约测试
go test -race -count=1 ./...    # 并发台账
go vet ./...
npm run check:js                # node --check 全部前端脚本
PORT=18012 go run . &
node scripts/api-smoke.mjs      # 36 项端点断言（BASE_URL 可覆盖）
node scripts/browser-smoke.mjs # 60 项 Playwright 浏览器断言（本机 Chromium）
```

冒烟产物：`artifacts/ui-overview.png`（恢复后总览）、`artifacts/ui-degraded.png`（四类失败降级态）、`artifacts/ui-rollback.png`（替代失败回滚态）、`artifacts/verification-report.json`。

## Go 测试端点契约

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查与响应版本 |
| GET | `/api/version` | 版本契约与稳定顺序 |
| GET | `/api/degradation/catalog` | 四类资源、能力集合、11 个功能依赖图、三条路径（稳定顺序） |
| POST | `/api/degradation/run` | 执行一次降级；每次签发全新 `taskId`（`rfo-task-000001` 单调序号）与 `runVersion` |
| GET | `/api/degradation/runs` | 任务台账，按 `sequence` 稳定升序 |
| GET | `/api/degradation/runs/{taskId}` | 单个任务完整响应 |
| POST | `/api/debug/reset` | 清空服务端台账 |

兼容别名：`GET /api/degradation`、`GET /api/resource-fallback/catalog`、`POST /api/degradation/execute`、`POST /api/degrade/run`、`GET /api/degradation/tasks`、`GET /api/degradation/tasks/{taskId}`、`POST /api/degradation/reset`。

`POST /api/degradation/run` 请求体：

```json
{
  "priority": ["script", "style", "font", "image"],
  "failures": { "script": true },
  "strategies": { "script": "alternative" },
  "altFailures": { "image": true },
  "previous": { "image": "placeholder" }
}
```

响应顶层含 `version`（`rfo-response-v1`）、`taskId`、`sequence`、`order`（恒为 `script,style,font,image`）、`priority`（用户顺序）、`decisions`（规范稳定顺序，含每步 `network:false`）、`features`（按目录顺序的功能状态与裁决来源）、`recompute` 与 `network.realResourceRequests=0`。
## 领域模型与关键语义

- **资源 → 能力 → 功能**：脚本影响交互编排/动态数据；样式影响主题皮肤/布局栅格；字体影响标题排版/图标字形；图片影响主视觉/图集。另有 3 个复合功能（综合仪表盘=脚本×样式、产品展示区=样式×字体×图片、交互图集=脚本×图片）。
- **失败优先级**：用户可上下调整四类资源的裁决顺序；调整只在浏览器本地按依赖图重算 3 个优先级敏感的复合功能，8 个单资源功能状态与用户选择不变，不创建任务、不发请求，报告中列出重算/未重算清单。
- **三条路径**：替代资源（加载本地备桩，能力保持）、静态占位（恒成功的本地占位画面）、禁用功能（入口禁用并在入口旁与功能卡片写明原因）。
- **回滚事务**：替代资源也失败时，计划回滚到尝试前已提交的上一可用状态（占位 → `rollback-placeholder`，主资源快照 → `rollback-primary`）；前端按 `effectiveMode` 精确恢复画面并记录回滚事件。
- **任务身份守卫**：每次“执行资源失败降级”都由 Go 签发新身份；前端为每次执行建立会话代次，旧在途响应/步骤到达时只入台账（标记“过期归档”），不覆盖当前视图；已完成的旧任务保留为“已生效”。
- **本地恢复**：恢复按钮仅重放本地桩加载（含脚本桩定时器回收），浏览器冒烟实测恢复期间 HTTP 请求数为 0。
- **零真实网络**：脚本桩以本地字符串执行、样式/字体桩以注入 `<style>` 生效、图片桩为内联 SVG；页面无任何外部 URL，网络审计徽章与 Playwright 请求监听双重验证。

## 目录

- `main.go`：embed `web`、端口与回退、启动日志。
- `internal/orchestrator/`：目录模型、纯裁决器（优先级归一化、回滚目标、功能解析）、并发安全台账与测试。
- `internal/server/`：HTTP 路由、JSON 契约与 HTTP 测试。
- `web/index.html`、`web/styles.css`：控制台与预览页结构/样式。
- `web/js/stubs.js`：本地桩负载（三套样式、两套字体声明、主/备脚本、SVG 图片）。
- `web/js/hub.js`：`LocalResourceHub` 模拟加载与 `PreviewRuntime` 效果应用/定时器回收。
- `web/js/app.js`：状态机、渲染、Go 客户端、任务代次守卫、优先级局部重算、场景演练与审计。
- `scripts/`：`api-smoke.mjs` 与 `browser-smoke.mjs`。

Repository initialized for 20261206.
