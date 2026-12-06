# 长任务拆分器（Long Task Splitter）

面向大批本地计算的**分块任务界面**：把长任务拆成确定性分片，在
Web Worker 中按**时间片**交替驱动「拆分规划」与「分片计算」两个可中断循环，
提供进度、暂停、继续、取消、检查点恢复、双清单处理与幂等重试；
配套的 **Go 响应服务**对固定用例返回逐字节相同的结果，作为浏览器实现的
对照预言机，差异可直接定位到具体分片。

## 运行

```sh
# 1) Go 响应服务（同时托管 web/ 静态界面，默认 127.0.0.1:18013）
go run ./cmd/server            # 或：go build -o .gotmp/server ./cmd/server && .gotmp/server
# ADDR=127.0.0.1:9000 WEB_DIR=web go run ./cmd/server

# 2) 浏览器打开 http://127.0.0.1:18013/
```

只做前端逻辑验证时，Node 测试直接导入 `web/js/*.js`，无需启动服务。

## 测试与冒烟

```sh
npm test                       # node --test：13 项（FNV/黄金契约 + 引擎状态机）
go test ./... -race            # Go 领域与 HTTP 测试（含并发访问）
go vet ./... && go build ./...
go run ./cmd/golden            # 由 Go 重新生成 test/fixtures/fixed-cases.golden.json
npm run smoke                  # Playwright + 本机 Chromium 端到端冒烟（24 项断言）
```

`npm run smoke` 会在 18013 无服务时自动 `go run ./cmd/server`；
截图与报告输出到 `artifacts/ui-*.png`、`artifacts/browser-smoke-report.json`。
最近一次本机结果：Node 13/13、Go 全部通过（`-race`）、冒烟 24/24，
计算期间主线程 rAF 帧间隔 EMA ≈ 16.7ms、最大帧间隔 < 200ms（无头环境）。

## 目录结构

- `internal/splitter/digest.go`：FNV-1a 32、规范化摘要流、分块规划、
  输入指纹、`DiffInputs` 受影响集合（与 `web/js/digest.js` 逐字节对齐）。
- `internal/splitter/cases.go`：固定用例 `alpha/beta/gamma` 与 360 条默认输入
  （纯整数公式，Go/JS 可复现同一数据集）。
- `internal/splitter/store.go`、`actions.go`：并发安全批次台账——
  运行身份、检查点、暂停/取消/恢复、版本冲突、增量修订、幂等完成/重试、批次汇总。
- `internal/server/`：HTTP 路由与 JSON 信封、`X-Request-ID` 中间件、静态托管。
- `cmd/server`、`cmd/golden`：服务入口与黄金文件生成器。
- `web/js/digest.js`：算法的 JS 镜像；`web/js/core.js`：无 DOM 的
  `SplitterEngine`（时间片双循环、状态机、双清单、检查点、幂等账本、快照水合）。
- `web/js/worker.js`：模块 Worker，在后台线程运行引擎并节流回传状态；
  `web/js/app.js`：主线程控制器（rAF 节流渲染、键控行、本地检查点、Go 比对面板）。
- `test/`：Node 测试与 Go 黄金契约；`scripts/browser-smoke.mjs`：浏览器冒烟。

## 需求映射

- **时间片可中断循环**：`SplitterEngine._runLoop` 每个时间片（默认 16ms）
  服务一个循环后让出事件循环，并在「拆分 / 计算」两个循环间切换；
  每个分片与每个时间片边界都检查停止标志，暂停/取消在一个分片内生效。
- **进度 / 暂停 / 继续 / 取消**：进度条、分片/单元计数、时间片计数与状态徽标；
  暂停/取消在边界落盘 `Checkpoint`（最后确认游标 + 已确认分片集合），
  取消后无在途循环/定时器，已确认进度保留。
- **滚动/输入不卡顿**：计算全部在 Worker；主线程只做 rAF 节流渲染与键控行更新，
  滚动为 passive 监听、列表内部滚动 + `content-visibility`；页面内置主线程帧延迟探针。
- **Go 固定用例相同结果**：`GET /api/splitter/fixtures/{alpha,beta,gamma}`
  每次返回同一评估结果；黄金 JSON 由 Go 生成，Node 测试逐分片比对 JS 结果，
  界面「Go 固定用例比对」面板实时逐片对照并定位分歧；「核对默认输入指纹」
  比对 360 单元 / 759 分片的指纹（两端均为 `1445c153…`）。
- **恢复新身份 + 输入版本检查**：`resume`/`Recover` 总是签发新 `runId` 并归档旧身份；
  先比对 `input.version` 与内容指纹，不一致返回 `409 version_conflict` 与增/改/删集合，
  拒绝覆盖进度。页面刷新后从 `localStorage` 检查点水合，恢复横幅引导新身份恢复。
- **汇总只含当前批次、重复完成不重复计数**：所有台账按 `batchId` 隔离；
  完成事件携带幂等键，重复投递返回 `duplicated` 且计数不变
  （冒烟终态 `completedUnits=360`、`confirmedChunks=759`、`completionEvents=759`）。
- **并发修改只重算受影响内容**：修订通过单元指纹 diff，仅 `changed/added`
  单元重建分片计划并失效结果，`same` 单元保留已确认分片；运行中修订也安全
  （拆分循环在下一时间片拾取新/脏单元）。
- **两份清单分别处理、重试不重复生效**：
  「① 待处理清单」由开始/暂停/继续/取消驱动；「② 复核/重试清单」收纳确定性
  瞬时失败与版本冲突项，每项有稳定 `retryKey`；同一键的重复重试只生效一次
  （引擎与 Go Store 均有 `retryKeys` 幂等表，测试覆盖双击/重复投递）。
  默认数据集在 `t-017/t-142/t-301` 注入 `transient-once` 故障，可完整演示
  失败入复核 → 幂等重试 → 全部完成。

## HTTP 接口摘要

`GET /api/health` · `GET /api/splitter/fixed-cases` ·
`GET /api/splitter/fixtures/{id}` · `GET /api/splitter/input` ·
`POST /api/splitter/batches` · `GET /api/splitter/batches/{id}` ·
`.../start|pause|cancel|recover|revise|confirmations|failures|retry|retry-all` ·
`POST .../reviews/{rid}/dismiss` · `GET .../summary`。
成功响应信封为 `{"ok":true,"data":...}`，错误为 `{"ok":false,"error":{"code","message"}}`。
