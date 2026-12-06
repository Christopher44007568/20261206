# 请求重试控制台（Request Retry Console）

一个可配置的前端请求重试控制台，配套一个 **Go 编写的接口模拟器**：模拟器回传一组固定样例（脚本化响应 + 完整元数据），前端负责错误分类、按“错误类别 × 尝试次数”选择策略、暂停/立即重试、尝试时间线、防重复、页面恢复、版本检查点回滚（保留比检查点更新的数据）以及取消后跨入口修改的冲突依据留痕。

默认地址：`http://127.0.0.1:18016`

## 快速开始

```bash
# 方式一：直接运行 Go 服务（会通过 go:embed 提供 web/ 下的控制台）
go run ./cmd/server
# 可选：-addr 127.0.0.1:18016 或环境变量 ADDR / PORT 约定

# 方式二：构建单二进制后运行
go build -o .gotmp/retry-console ./cmd/server
./.gotmp/retry-console -addr 127.0.0.1:18016

# 方式三：npm 脚本（package.json 已配置）
npm run server
```

启动后用浏览器打开 `http://127.0.0.1:18016/`。右上角健康灯显示 Go 模拟器状态；样例库中每个卡片都有“发起请求”，也可以点“▶ 一键演示全部”。

## 测试与验证

```bash
go test ./...          # Go 模拟器/HTTP 服务单测（脚本推进、幂等、 remediation、取消、静态资源）
npm test               # Node 内置 test runner：核心策略/版本存储/控制器 12 个用例
npm run smoke          # Playwright 端到端：54 项断言 + artifacts/ui-*.png 截图 + report JSON
```

浏览器冒烟脚本会在 `127.0.0.1:18016` 健康检查失败时自动启动 `.gotmp/retry-console`（不存在则尝试 `go run`），使用 `/home/hj/pwtest` 下的 Playwright 与本机 Chromium；可用 `BASE_URL`、`PORT`、`PWTEST_REQUIRE`、`SHOT_DIR` 覆盖。报告写入 `artifacts/browser-smoke-report.json`，截图写入 `artifacts/ui-*.png`。

## 目录结构

```
cmd/server/main.go            # 入口：flag/env 监听地址，挂载 embed 的 web 资产
internal/simulator/          # 固定样例目录、脚本引擎、幂等尝试键、请求日志、取消感知
  samples.go                  # 12 个固定样例（类别/脚本/处理入口/remediation 规则/元数据）
  engine.go                   # 按 runKey 推进脚本；attemptKey 幂等；日志与查询
  engine_test.go
internal/server/              # HTTP 路由、JSON API、静态控制台、中间件
  server.go
  server_test.go
web/
  index.html                  # 控制台骨架（顶栏/样例库/任务列表/右侧四个面板/抽屉/弹窗）
  styles.css                  # 设计系统与全部样式（含响应式与 reduced-motion）
  embed.go                    # //go:embed index.html styles.css js
  js/
    api.js                    # Go 模拟器客户端（HTTP 状态信封、超时、中止）
    app.js                    # 启动装配、DOM 绑定、渲染循环、快捷键、持久化触发
    core/categories.js        # 三分类 + 成功/取消判定与状态码/错误码规则
    core/policy.js            # 可配置策略：类别×尝试次数档位、固定/线性/指数/阶梯退避、抖动、Retry-After
    core/store.js             # 版本化事件存储：seq、检查点、回滚并保留更新数据、序列化/重放
    core/controller.js        # RetryController 状态机：任务/尝试/调度/取消/冲突/恢复/迟到结果/处理入口
    core/persistence.js      # localStorage/内存存储适配器与跨标签 EntryBus、入口身份解析
    ui/dom.js、ui/render.js、ui/render-panels.js、ui/overlays.js
test/core.test.mjs           # 核心逻辑 Node 测试（12 用例）
scripts/browser-smoke.mjs     # Playwright 全流程冒烟（54 断言）
artifacts/                    # 冒烟报告与截图（运行产物）
```

## 错误分类与处理入口

| 类别 | 含义 | 默认策略 | 控制台处理入口（样例） |
| --- | --- | --- | --- |
| `retryable` 可重试失败 | 超时、网络错误、408/429/500/502/503/504 | 按策略自动退避重试，受最大次数限制 | 429 采用 `Retry-After`；`always-503` 达上限后可“联系支持/提交工单”，携带工单元数据后放行 |
| `needs_user` 需要用户处理 | 401/402/403/409 | 不自动重试，等待用户 | 重新登录（fresh-token）、更新支付方式、申请权限、合并版本冲突 |
| `non_retryable` 非重试错误 | 400/404/422 等 | 不重试 | 修改参数（q/page 校验）、核对资源标识 |

每个样例的脚本是**固定**的：例如 `flaky-timeout` 固定为 `504 UPSTREAM_TIMEOUT → 504 → 200`，`rate-limit-429` 带 `retryAfterMs`，`slow-late` 延迟 2.6s 用于取消/迟到场景。响应信封保留 `sampleId/sampleVersion/runKey/attemptKey/serverAttempt/requestId/scriptIndex/latencyMs/category/code/fields/metadata` 等必要元数据，并在“查看每次尝试”抽屉中逐条展示。

## HTTP API（Go 模拟器）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查、样例数量、样例版本 |
| `GET /api/samples` | 返回一组固定样例目录（含元数据与脚本） |
| `GET /api/samples/{id}` | 单个样例 |
| `POST /api/scenarios/{id}/invoke` | 执行一次尝试；请求体 `{runKey, attemptKey, attemptSeq, fast, meta, entryId}`，返回脚本化信封与对应 HTTP 状态 |
| `GET /api/requests` | 服务端请求日志（真实执行 + 幂等重复行 + 中止标记），供“请求日志”面板与防重断言 |
| `GET /api/attempts/by-key/{key}` | 按尝试键查询已存储结果，用于页面恢复时的幂等核对 |
| `POST /api/admin/reset` | 清空脚本计数、幂等缓存与请求日志 |
| `GET /`、`/js/*`、`/styles.css` | `go:embed` 内嵌的控制台静态资源 |

幂等约定：`runKey = 任务 ID + 代次（generation）`，同一逻辑代次的脚本按**唯一 attemptKey 的真实执行次数**推进；每个 HTTP 尝试有独立 `attemptKey`，重复提交同一 `attemptKey` 直接回放缓存响应并标记 `duplicate:true`，不推进脚本。

## 关键行为如何落地

- **重复点击不产生重复请求**：UI 在途时禁用/锁定按钮；控制器持有 `inflight` 任务锁，`retryNow` 对在途任务直接返回 `ALREADY_IN_FLIGHT` 并累加 `blockedDuplicateClicks`；每次尝试有唯一 `attemptKey`，Go 端再做幂等兜底。浏览器冒烟断言同一 run 服务端真实执行数恰等于尝试记录数。
- **暂停后不再自动发起新请求**：全局开关 `config.autoRetry` 与任务级 `paused` 共同进入 `decideAutoRetry`；关闭全局暂停会清除所有等待计时器并把等待任务置为 `paused(scope=global)`。暂停期间显式“立即重试”仍可发起，并**生成新的尝试记录**（`manual:true`），但失败后的自动调度仍受暂停约束。
- **立即重试生成新尝试记录**：等待态点击立即重试会清除退避定时器，`startAttempt` 追加一条 ordinal+1 的记录（新 attemptKey）；终态卡片的“强制再试一次”同样记录 `manual/force`。
- **页面恢复不重放已完成请求**：状态（任务、尝试、冲突、策略、检查点）持久化到 `localStorage`（键 `retry-console:state:v1`）。刷新后终态任务直接还原、零请求；`running` 孤儿尝试先用 `GET /api/attempts/by-key` 核对：命中则采纳存储结果，未命中才用**同一 attemptKey** 安全重发；`waiting` 仅在仍启用自动重试时按剩余 `waitDeadline` 重新计时。恢复横幅给出各类计数。冒烟在 reload 前后比对同一 run 的服务端执行数不变。
- **达到上限展示最后错误与可处理入口**：类别策略 `maxAttempts` 耗尽后任务进入 `exhausted`（可重试类），卡片展示最后一次错误码/信息/requestId/Retry-After 与类别对应的处理按钮；`needs_user`/`non_retryable` 直接进入对应终态并提供处理弹窗；处理动作把修复元数据（fresh-token、paymentReady、permissionGranted、conflictResolved、校验后的 q/page、resourceId、supportTicket）写入新代次，Go 模拟器的 remediation 规则据此返回成功。
- **迟到结果 + 版本回滚保留更新数据**：`VersionedStore` 为每次变更分配单调 `seq`，检查点保存 `seq` 与状态快照；回滚时先写入 `state/restore` 标记恢复检查点控制状态，再把检查点之后 `preserveOnRollback` 的数据事件（`attempt/recorded`、`conflict/recorded` 等）以新版本重放合并。因此检查点之后到达的迟到尝试/冲突依据不会被旧快照抹掉，回滚报告列出 `preserved` 与 `dropped`。控制台“版本检查点”面板提供「创建检查点 → 注入迟到结果 → 回滚最新检查点」实验室，冒烟与 Node 测试均断言迟到记录在回滚后仍在时间线并带“回滚保留”标识。
- **取消后不同入口修改需记录冲突依据**：所有控制动作携带 `entryId`（样例库/任务卡/抽屉/工具栏/快捷键/恢复/自动调度/版本实验室/`entry:other-tab`/`entry:external-api` 或 `?entry=xxx` 第二标签页）与 `expectedRev`。任务被取消后，任何非 `cancel/restart` 的修改都会生成 `conflict` 记录（类型 `canceled-mutation`，另有 `stale-revision` 乐观版本冲突），包含来向动作/入口/期望版本、当前状态/rev/代次、取消证据（入口、时间、原因、取消版本）、最近修改与处置结论；冲突写入 `conflicts` 审计面板并通过 `BroadcastChannel` 向其他标签页广播。被拒绝的修改不产生请求；合规的“重新发起”走 `restart`，创建新代次（新 `runKey`）与新尝试。
- **多入口**：顶栏“↗ 第二入口”打开 `/?entry=tab-b` 的新标签页，入口徽标显示 `entry:tab-b`，并共享 localStorage 中的任务/冲突；右侧“冲突依据·审计留痕”面板内置跨入口冲突模拟器，可选择动作与来向入口确定性地复现冲突。

## 配置说明

右侧“策略配置”面板可实时修改并保存（持久化、计入审计）：每个类别独立的 `enabled`、`maxAttempts(1-20)`、退避方式（`fixed/linear/exponential/steps`）、`baseDelayMs`、`multiplier`、`maxDelayMs`、`jitterRatio`、按已失败次数的阶梯延迟，以及全局 `timingScale`（本地测试可调到 `0.02` 加速）与 `respectRetryAfter`。任务卡头部的“快速延迟”开关对应请求体 `fast`，把模拟器每步延迟压缩到 ≤25ms（取消/迟到演示时可关闭以使用 `slow-late` 的 2.6s）。

## 验证状态

- `go test ./...`：模拟器目录与 HTTP 服务全部通过。
- `npm test`：12 个 Node 用例全部通过，覆盖策略选择、回滚保留、自动重试序列、重复点击锁、取消/冲突依据、暂停语义、立即重试、处理闭环、恢复核对与持久化重放不重复。
- `npm run smoke`：Playwright 端到端 **54/54** 断言通过（`artifacts/browser-smoke-report.json`），并产出 15 张关键流程截图。

本项目仅使用 Go 标准库与原生 ES Modules（无前端构建步骤、无第三方运行时依赖），Playwright 仅用于本地冒烟，通过 `PWTEST_REQUIRE` 指向本机已有的 `/home/hj/pwtest`。
