# 表单重置撤销保护

一个零第三方 Go 依赖的全栈演示：Go 标准库提供表单状态、重置快照、并发实例模拟器和“表单重环节”检查点服务；原生 HTML/CSS/JavaScript 提供重置确认清单、可撤销快照历史、并发实例核对和双界面协作界面。

## 需求覆盖

- **重置前说明**：弹窗按 `可见字段 / 隐藏与条件隐藏字段 / 重复组与行顺序 / 附件引用` 四类列出全部清除范围，并显示数量和稳定 ID。
- **确认后快照**：只有勾选“已核对清单”并确认后，才调用 `POST /api/reset/snapshots` 创建追加式快照；取消弹窗不会创建快照。
- **完整一起恢复**：快照深拷贝顶层值、校验状态、重复组行顺序、行内附件引用和顶层附件引用；撤销时整体替换状态并重新渲染。
- **失败回滚**：确认弹窗可注入重置失败；服务端事务恢复快照原状态并返回 `state`，前端也用该状态重绘输入值、顺序、附件和校验。
- **撤销校验与顺序**：快照保存每个字段和重复行的 `ValidationState`；撤销后恢复错误信息、红框和校验摘要依据。
- **多快照不覆盖**：每次确认重置生成新的 `snap-...` ID，旧快照保留在历史列表和服务端 append-only 存储中。
- **Go 并发实例依据**：`GET /api/simulator/instance?feature=表单重置撤销保护` 每次构造新实例，包含 `instanceId`、单调 `sequence`、随机 `nonce`、`requestId`、PID 和时间；页面可发起 8 个真实并发请求并核对唯一性，Go 测试使用 64/40 并发验证。
- **历史检查点归档**：返回 `cp-rework-001` 等历史检查点前，服务端把当前选择包归档为 `arc-...`；检查点指针移动但归档可查。
- **已确认选择不可反向改写**：`resetPolicy` 为 confirmed；恢复旧检查点时保留当前已确认值，直接编辑已确认选择返回 `409 confirmed_immutable`。
- **两处同时改动与取消**：主处置界面 A 编辑 `disposition`，检查点依据界面 B 编辑 `evidence`；两者带 1.2s 延迟和乐观版本号。可单独/批量取消；取消后版本、选择值和 `basisHash` 保持不变。并发提交时后到的旧基准请求得到 `409 version-conflict`，不会覆盖对象依据。

## 目录

```text
main.go                         Go 入口与 web 嵌入
internal/form/                  Schema、清单、快照、重置事务、校验
internal/rework/                检查点、归档、确认锁定、并发编辑/取消
internal/simulator/             每次请求不同的实例工厂与并发核对
internal/server/                HTTP 路由和 JSON 处理器
web/index.html                  页面结构与重置确认弹窗
web/styles.css                  响应式样式
web/api.js                      fetch/API 与 UI 工具
web/form-view.js                动态表单、重复组、附件、清单渲染
web/panel-view.js               快照、模拟器、重环节面板渲染
web/app.js                      事件编排和重置/并发事务
scripts/browser-smoke.mjs       无依赖 CDP 浏览器交互冒烟
```

## 运行

```bash
go run .
# 默认 http://localhost:8090
PORT=28091 go run .
# 或
ADDR=:28091 go run .
```

未显式设置 `PORT/ADDR` 且 `8090` 被占用时，程序会在 `8091–8120` 中自动选择可用端口，并在启动日志打印实际地址。打开启动日志中的地址（通常为 `http://localhost:8090/`）。推荐演示路径：

1. 查看预填的条件字段：选择“不需要发票”后，发票抬头/税号隐藏但值仍在台账中。
2. 调整重复行顺序、增删行或添加附件引用。
3. 点击“重置表单并预览”，核对四类清单；可勾选“模拟重置执行失败”验证回滚。
4. 取消失败场景后重新打开弹窗，不注入失败并确认；成功后在快照历史点击“撤销并恢复”。
5. 在“Go 接口模拟器核对”点击“并发 8 请求核对”，查看 8 个不同实例 ID。
6. 在“表单重环节”点击“同时发起 A+B”观察版本冲突，或发起后立即“取消两处处理”核对依据哈希一致。
7. 点击历史检查点“返回此检查点”，查看新归档和锁定的已确认选择。

## API 速查

所有接口返回 JSON；写接口使用 `POST` 和 JSON body。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查和功能名 |
| `GET /api/form/schema` | 稳定字段、条件和重复组 schema |
| `GET /api/form/state` | 当前表单完整状态与 schema |
| `POST /api/form/inventory` | 提交 `{state}`，返回四类重置清单 |
| `POST /api/form/validate` | 提交 `{state}`，返回校验问题和状态 |
| `POST /api/reset/snapshots` | 确认后创建追加式快照，body 为 `{state}` |
| `GET /api/reset/snapshots` | 按创建顺序返回全部快照 |
| `POST /api/reset/execute` | `{snapshotId, injectFailure}`；失败时 HTTP 500 且带回滚后的 `state` |
| `POST /api/reset/undo` | `{snapshotId}`；恢复值、顺序、附件和校验 |
| `GET /api/reset/operations` | 重置/撤销操作记录 |
| `GET /api/simulator/instance` | 每次请求返回新的 `Instance` |
| `POST /api/simulator/concurrent-check` | 服务端并行构造 `{count}` 个实例并返回唯一性核对 |
| `GET /api/form-reset-undo-protection/simulator/instance` | 功能专属别名，行为同模拟器实例接口 |
| `POST /api/form-reset-undo-protection/simulator/concurrent-check` | 功能专属别名，行为同并发核对接口 |
| `GET /api/rework/objects/FORM-RESET-0058` | 重环节完整状态、依据哈希、检查点、归档、操作和审计 |
| `POST /api/rework/objects/FORM-RESET-0058/checkpoints/{id}/restore` | 归档旧结果并返回历史检查点 |
| `POST /api/rework/objects/FORM-RESET-0058/selections/{key}/confirm` | 确认并锁定选择 |
| `POST /api/rework/objects/FORM-RESET-0058/edits` | 两个界面的延迟编辑；支持 `baseVersion` CAS |
| `POST /api/rework/operations/{id}/cancel` | 取消一个在途操作 |
| `POST /api/rework/objects/FORM-RESET-0058/cancel-pending` | 批量取消该对象全部在途操作 |

## 测试与验证

```bash
npm run check:js
go test ./...
go test -race ./...
go vet ./...
```

Go 测试覆盖：

- 种子清单恰好包含 8 个可见字段、5 个隐藏/条件隐藏字段、3 个重复行、5 个附件引用。
- 重置后撤销可深度恢复原始状态、行顺序、附件和校验错误。
- 自定义重置器失败与注入失败都会回滚原状态。
- 连续两次重置生成不同快照，旧快照不被覆盖且仍可恢复。
- 64 个并发模拟器实例的 `instanceId/nonce/sequence` 全部唯一；HTTP 层 40 个并发请求同样唯一。
- 检查点恢复会归档旧结果并保留 `resetPolicy`  confirmed 选择；编辑 confirmed 返回冲突。
- 两个同基准界面并发提交时一个成功、一个版本冲突；批量取消后版本和 `basisHash` 不变。
- HTTP 端到端覆盖失败回滚、成功重置、撤销、并发实例和重环节取消。

浏览器交互冒烟使用本机 Chromium 的 CDP，不依赖 npm 包：

```bash
# 终端 1
go run .
# 终端 2：启动带远程调试的 Chromium
google-chrome --headless=new --no-sandbox --remote-debugging-port=29222 \
  --remote-allow-origins=* --user-data-dir=/tmp/form-reset-chrome about:blank
# 终端 3
BASE_URL=http://127.0.0.1:8090 CDP_URL=http://127.0.0.1:29222 \
  node scripts/browser-smoke.mjs
```

当前环境已执行 `go test -race ./...`、`go vet ./...`、`node --check` 和 CDP 冒烟，浏览器场景输出 `BROWSER_SMOKE_OK`。冒烟中的 500 是“模拟重置失败”的预期响应，脚本会过滤该已知网络噪声。

## 设计说明

- 前端不依赖 CDN 或外部框架，可直接由 Go `embed.FS` 提供。
- 服务端状态为内存态，进程重启回到演示种子；快照和审计用于本次运行内的可核对证据。
- 快照采用深拷贝，避免后续 DOM/状态修改别名污染历史检查点。
- 重环节对象使用单互斥锁串行化状态变更；延迟编辑不持锁，取消和提交通过操作状态与版本号仲裁。
