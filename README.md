# 批量编辑确认中心

面向多条客户记录的批量编辑本地联调应用：用户设置共同字段、为冲突记录保存独立例外、在提交前核对将变化/将跳过/待修正项目；Go Mock API 返回带上下文版本、记录版本和结果版本标记的结构化数据。

## 运行

要求 Go 1.27+（仅标准库，无需下载依赖）。

```bash
go run .
```

默认监听 `127.0.0.1:18055`，浏览器打开 `http://127.0.0.1:18055`。

也可以指定端口：

```bash
go run . -addr 127.0.0.1:18065
ADDR=127.0.0.1:18065 go run ./cmd/batch-edit-center
go build -o /tmp/batch-edit-center ./cmd/batch-edit-center
go build -o /tmp/batch-edit-center-root .
```

前端静态资源通过 `web/embed.go` 嵌入 Go 二进制，运行时不需要 Node 构建。

## 核心流程

1. 记录清单支持全部、冲突记录、待处理、已成功、失败、已跳过筛选和关键词搜索；筛选只改变可见行，预览、保存和提交始终使用完整批次。
2. 共同字段可逐项启用，输入即写入浏览器独立键 `bec:v1:common:<batchId>`；“保存共同字段”执行校验并刷新 Go 计划。
3. 冲突记录进入可筛选清单；每条记录可打开例外弹窗，选择“字段例外”或“本次跳过”。例外按记录 ID 保存到 `bec:v1:exceptions:<batchId>`，与共同字段存储分离。
4. `POST /api/batch/plan` 返回计划 ID、基线版本、后台当前版本、内容指纹、每条记录的前后值、来源（共同/例外/共同+例外）、跳过原因和汇总计数。
5. 提交后 `POST /api/batch/submit` 返回确认 ID、`RESULT-*` 结果版本、逐记录结果、版本前后标记、尝试审计和确认审计。
6. 部分失败时确认状态为 `partial_failed`，失败原因和变更快照保留；“重试 N 个未成功项”只发送失败 ID，服务端仅执行这些记录，已成功结果和记录版本不重复写入。
7. 可取消 `partial_failed` 确认；取消后状态为 `canceled`，已有成功/失败结果和本机草稿保留，页面提供“基于草稿重新发起”。已完成或已取消的确认再调用重试/取消会返回 `409 confirmation_terminal`。
8. 控制台“模拟后台新版本”调用 `POST /api/batch/mock/advance-version`，将上下文推进到 `CTX-20261206-02`，并模拟 `REC-2026-002`、`REC-2026-009` 的后台变更。已结束确认不会被版本事件回写；前端显示终态绿色横幅，原确认的 `RESULT-*` 和结果版本保持不变。

## 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/batch/context` | 字段定义、12 条种子记录、审计事件、Mock 状态和上下文版本 |
| `POST /api/batch/plan` | 根据共同补丁和例外生成结构化预览 |
| `POST /api/batch/submit` | 首次提交；带 `confirmationId` 时用于同确认的失败项重试 |
| `GET /api/batch/confirmations/{id}` | 获取确认和完整结构化结果 |
| `POST /api/batch/confirmations/{id}/retry` | 只重试该确认中的失败记录 |
| `POST /api/batch/confirmations/{id}/cancel` | 取消未结束确认并保留结果 |
| `POST /api/batch/mock/faults` | 注入/清除一次性部分失败，例如 `{"failNextExecution":true,"failureCount":2}` |
| `POST /api/batch/mock/advance-version` | 发布后台新版本并返回新上下文 |
| `POST /api/batch/mock/reset` | 重置种子数据、确认、故障、版本计数和本机联调状态 |

所有接口使用 JSON；错误响应为 `{"ok":false,"error":{"code":"...","message":"...","details":{...}}}`。版本过期提交返回 `409 backend_version_changed`，详情含 `currentVersion`。

## 测试与验证

Go 单元测试覆盖计划差异、共同/例外来源、冲突跳过、部分失败、幂等重放、仅重试失败项、取消保留、终态守卫和后台版本不回写：

```bash
gofmt -w cmd internal
go vet ./...
go test ./... -count=1
```

前端纯模型测试覆盖启用字段、独立存储键、筛选不改变载荷、例外表单、结果分类和成功回写：

```bash
node --test web/batch-model.test.mjs
```

可选 Playwright 浏览器冒烟（本机已验证使用 `/home/hj/pwtest/node_modules` 与 Chromium 1255）：

```bash
go run ./cmd/batch-edit-center -addr 127.0.0.1:18055

BASE_URL=http://127.0.0.1:18055 \
NODE_PATH=/home/hj/pwtest/node_modules \
node test/browser-smoke.cjs

BASE_URL=http://127.0.0.1:18055 \
NODE_PATH=/home/hj/pwtest/node_modules \
node test/cancel-reload-smoke.cjs
```

`test/browser-smoke.cjs` 验证筛选冲突、三类例外、预览计数、注入两项失败、失败筛选、重试只处理两项、完成后推进后台版本且确认结果不变、无页面错误。`test/cancel-reload-smoke.cjs` 验证单项失败后取消、localStorage 草稿/失败原因保留、刷新恢复和基于草稿重新发起。

## 目录

- `main.go`：根目录启动入口，支持 `go run .`。
- `cmd/batch-edit-center/main.go`：HTTP 服务入口和端口参数。
- `internal/batch/model.go`：领域类型、错误契约、ID 与指纹。
- `internal/batch/planner.go`：校验、计划构建和差异来源规则。
- `internal/batch/store.go`：并发安全内存状态、种子、事件、版本推进和快照。
- `internal/batch/execution.go`：提交、逐记录执行、故障、重试和取消。
- `internal/batch/handler.go`：路由、JSON、CORS、日志和静态资源。
- `internal/batch/seed-reset.json`：12 条客户记录和冲突依据种子。
- `web/`：原生 HTML/CSS/ES Module 界面，无需前端构建。
- `test/`：Playwright 端到端冒烟脚本。

## 本地联调核对依据

页面右侧“核对接口与结构化依据”可展开并查看最近一次上下文或确认 JSON；计划和结果中的 `PLAN-*`、`CTX-*`、`REC-V*`、`RESULT-*`、`FP-*` 均由 Go Mock 生成。筛选状态、localStorage 草稿、Go 计划、提交载荷和确认结果共用同一批 `commonFields` 与 `exceptions` 数据，因此列表展示、保存草稿、预览和执行结果保持一致。
