# CSS 逻辑属性迁移预览器（uid5-0022）

一个零第三方 Go 依赖、前端无需构建的本地全栈工具：扫描组件 CSS / HTML / Vue 中的物理方向属性，生成 `margin-left/right`、`padding-left/right`、`border-left/right*` 等到逻辑属性的前后差异，并用 Shadow DOM 渲染迁移前后组件、真实测量 LTR/RTL 几何变化。

## 快速运行

要求 Go 1.22+、Node 18+（仅语法检查/可选浏览器冒烟需要 Node）。

```bash
go run .
# 打开 http://127.0.0.1:18022/

PORT=18025 go run .
go run . -addr 127.0.0.1:19022
go build -o /tmp/css-logical-preview . && /tmp/css-logical-preview
```

默认扫描工作目录下的 `components/`，也可以在页面顶部修改目录，或调用 `GET /api/scans?root=<绝对/相对目录>`。

内置三个确定性组件场景：

- `components/profile-card.css`：昵称资料卡，覆盖 `margin-left/right`、`padding-left`、`border-left` 与 `border-left-*`。
- `components/chat-thread.css`：双向气泡，覆盖 auto 左右外边距、左右边框和 `text-align:left/right`。
- `components/code-snippet.css`：代码片段，覆盖代码块 LTR 守卫、`float`、`inset-inline-start/end` 和边框长属性。

## 推荐演练

1. 打开页面后自动扫描，左侧显示 43 条替换；每条包含文件、行号、选择器、属性流、原始/迁移声明和语法/几何徽章。
2. 中间实测台并排显示“迁移前物理属性”和“迁移后逻辑属性”的 Shadow DOM 组件；表格按当前场景列出每条替换在 LTR/RTL 下的实测位移。
3. 点击右上角 `RTL`：两个预览宿主切换为 `dir="rtl"`，相关组件重新测量；代码场景中可看到 `left:10px` 标记从左下镜像到右下、起始边框从左侧换到右侧。
4. 昵称和代码片段节点显式带 `dir="ltr"` / `unicode-bidi: isolate`，即使外层预览是 RTL，昵称句柄、文件名和代码仍保持 LTR；底部方向守卫会显示 computed direction。
5. 勾选若干替换后点击“导入所选替换”：Go 服务重新扫描并校验 ID，所有计划和故障检查通过后才写临时文件并原子 rename；失败时返回结构化错误且目标文件不变。
6. 已导入替换出现在“导入与单条回退”列表；点击“回退此替换”只把该条逻辑属性精确改回原物理属性，其他替换保留。
7. 右侧记录面板把 `passes` 与 `failures` 分桶展示；“三入口并行预览”用同一 `operationId` 从 `web/cli/api` 并发请求，服务端单飞且相同操作只执行一次，各入口得到自己的 entry/reused 回执。
8. “Go 故障路径任务”可选择 `scan/analyze/commit` 阶段或具体文件路径；任务返回 `fault` 与 `optionalResult`，每个任务有独立取消按钮，取消一个任务不影响其他任务。

## 验证

```bash
gofmt -w *.go
go test -count=1 ./...
go test -race -count=1 ./...
npm run check:js
npm run smoke
```

Go 测试覆盖映射表、扫描/转换、失败导入零写入、单条回退精确恢复、并发同操作只执行一次、通过/失败记录分桶、故障任务和独立取消、HTTP 契约。浏览器冒烟使用本机 Chromium + Playwright（可选）驱动真实页面，报告写入 `artifacts/browser-smoke.json`；本环境已验证 19/19 项断言通过且无浏览器控制台错误。

若 Playwright 不在默认 Node 解析路径，可指定模块和 Chrome：

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
CHROME_BIN=/path/to/chrome \
node tools/browser-smoke.cjs
```

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服务健康、默认根目录和映射范围 |
| `GET` | `/api/scans?root=` | 扫描目录，返回文件、原始/迁移 CSS、替换和摘要 |
| `POST` | `/api/migrations/preview` | 幂等预览/扫描操作，body 含 `operationId/entry/root/faultPath/delayMs` |
| `POST` | `/api/entries/{entry}/preview` | `web`、`cli`、`api` 三个并行入口别名 |
| `POST` | `/api/migrations/import` | 校验并原子导入所选 replacement IDs |
| `POST` | `/api/entries/{entry}/import` | 不同入口的导入别名，共享同一幂等键语义 |
| `POST` | `/api/migrations/revert` | 按 `changeId` 回退一处替换 |
| `GET` | `/api/migrations/changes` | 当前进程的导入/回退变更台账 |
| `GET` | `/api/migration-records` | `{passes, failures, counts}`，两类记录永不合并 |
| `GET` | `/api/migration-records/passes` / `/failures` | 单桶查询 |
| `POST` | `/api/migrations/jobs` | 创建可取消的 preview/import 故障任务 |
| `GET` | `/api/migrations/jobs/{id}` | 查询任务状态、日志、结果和故障 |
| `POST` | `/api/migrations/jobs/{id}/cancel` | 独立取消指定任务 |
| `POST` | `/api/demo/reset` | 从内嵌样例恢复 `components/` 并清空内存台账/任务 |
| `GET` | `/`、`/app.js`、`/styles.css`、`/scenes.js` | 内嵌静态前端 |

错误响应统一为 `{"ok":false,"error":{"code":"...","message":"...","stage":"...","path":"..."}}`；注入故障通常返回 `422`，不存在/过期选择返回 `404`，重复回退返回 `409`。

## 代码结构

- `css_model.go`：替换、扫描报告、变更和故障类型。
- `css_map.go`：物理属性/方向关键词到逻辑属性的映射。
- `css_parse.go`：保留偏移的轻量 CSS 递归解析、声明区间和编辑应用。
- `scan.go`：目录遍历、CSS/HTML/Vue `<style>` 提取、ID、SHA256 和整文件迁移文本。
- `ledger.go`：`operationId` 单飞、重复等待/缓存、pass/fail 独立切片。
- `preview.go` / `import.go` / `revert.go`：预览、原子导入、单条回退。
- `jobs.go`：独立上下文、阶段日志、故障结果和取消。
- `server.go` / `handlers.go` / `main.go`：HTTP 路由、中间件和 `serve/scan/apply/revert` CLI。
- `web/`：原生 HTML/CSS/JS；`app.js` 负责 Shadow DOM 渲染、`getBoundingClientRect`/computed style 测量和所有面板交互。
- `components/`：被扫描的本地组件样式样例。
- `tools/browser-smoke.cjs`：真实 Chromium 端到端冒烟。

Repository initialized for 20261206.
