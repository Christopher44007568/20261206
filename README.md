# 组件状态时间线（uid5-0009）

本地独立运行的「组件状环节」状态时间线：原生 HTML/CSS/ES Modules 前端记录用户操作、
业务状态快照、渲染状态和渲染结果；Go 标准库请求处理器承担本地联调，输出固定 JSON 契约
与明确状态。无需第三方 Go 依赖，前端无需构建。

## 快速开始

```bash
go run .
# 打开 http://127.0.0.1:18009/

PORT=18010 go run .
ADDR=127.0.0.1:18011 go run .
```

也可以构建后运行：

```bash
go build -o component-timeline .
./component-timeline
```

## 测试与检查

```bash
go vet ./...
go test -count=1 ./...
npm run check:js
npm test
```

`npm test` 使用 Node 内置 test runner，覆盖时间线分支、清历史、请求世代、旧响应隔离、
确认权威性以及监听器/定时器注册表，不依赖 `node_modules`。

可选真实浏览器冒烟（本机已有 Playwright Chromium 时）：

```bash
go build -o /tmp/component-timeline . && ADDR=127.0.0.1:18011 /tmp/component-timeline &
BASE=http://127.0.0.1:18011 \
PLAYWRIGHT_MODULE=/home/hj/pwtest/node_modules/playwright/index.mjs \
node tests/browser-smoke.mjs
```

## 核心语义

- **节点三联记录**：每个时间线节点包含 `action`（用户操作）、`business`（业务状态）、
  `render`（标签页、筛选、展开项、草稿等渲染状态）和 `renderResult`（区域可见性与
  `viewSignature`）。
- **任意节点恢复**：点击节点的「恢复此节点」后，界面立即切换到该节点保存的业务与渲染
  快照；恢复动作本身只更新当前指针和事件流，不伪造状态节点。
- **恢复即核对外部版本**：每次恢复都携带节点保存的 `dataVersion` 调用
  `POST /api/component-stage/recheck`；版本变化时显示差异，不静默覆盖恢复快照。
- **重复恢复不重复绑定**：DOM 事件通过根节点委托并由 `ListenerRegistry` 按 key 注册；
  时钟由 `TimerRegistry` 按 key 复用。控制器 `mount()` 幂等，恢复路径只调用渲染和请求守卫。
- **恢复后续作写入新分支**：若恢复的节点已有后继子节点，下一次提交会创建新 `branchId`，
  原分支节点保留；时间线面板显示分支与父节点。
- **清历史保护**：`clearHistory()` 只保留当前节点（解除已删除父链并作为保留检查点），
  不修改当前实时渲染状态和未提交草稿；浏览器会先确认。
- **旧结果隔离**：`RequestGate` 使用请求序号与恢复世代；恢复前发出的慢请求晚到时被丢弃，
  不写入当前节点。确认请求具有更高请求世代，旧 fetch 不能替换 `confirmation`。
- **Go 版本守卫**：确认必须提交 `expectedVersion`；服务端版本不一致返回
  `409 version_conflict` 和当前 `dataVersion`，不会生成确认结果。

## HTTP 契约

所有响应包含 `ok`、`apiVersion=component-timeline-api/1.0`、`stage=component_state`、
`stageLabel=组件状环节`、`status`、`serverTime`、`dataVersion`、`serverRevision`；
响应头同时返回 `X-API-Version`。

| 方法 | 路径 | 约定与状态 |
| --- | --- | --- |
| GET | `/api/health` | `status=healthy` |
| GET | `/api/component-stage` | 返回当前外部数据、版本、阶段状态和最近确认 |
| POST | `/api/component-stage/fetch` | `{requestId,clientSeq,baseVersion,nodeId,delayMs}`；`status=loaded` |
| POST | `/api/component-stage/recheck` | `{baseVersion}`；返回 `version_unchanged` 或 `version_changed` + `recheck` |
| POST | `/api/component-stage/confirm` | `{requestId,expectedVersion,draft}`；成功 `status=confirmed` + `confirmation`；版本落后 `409 version_conflict` |
| POST | `/api/component-stage/external-update` | 模拟外部版本推进，返回 `version_changed` 和新数据 |
| POST | `/api/component-stage/reset` | 恢复种子数据与初始版本 |

示例：

```bash
curl -X POST http://127.0.0.1:18009/api/component-stage/recheck \
  -H 'Content-Type: application/json' \
  -d '{"requestId":"r1","intent":"recheck","baseVersion":"ext-v1"}'
```

## 代码结构

- `main.go`：入口、`//go:embed web` 静态资源、`ADDR`/`PORT` 监听配置。
- `internal/stage/model.go`：固定响应/请求字段、状态常量和领域类型。
- `internal/stage/store.go`：线程安全本地数据、版本序号、确认哈希、延迟模拟与版本守卫。
- `internal/stage/seed.go`：稳定种子数据和外部版本推进内容。
- `internal/stage/handler.go`：HTTP 路由、JSON 解码、统一错误码和版本头。
- `internal/stage/*_test.go`：存储语义、HTTP 契约、409 冲突和嵌入资源测试。
- `web/js/state.js`：初始业务/渲染状态、字段映射、渲染结果签名。
- `web/js/timeline.js`：不可变节点、分支树、恢复、草稿和清历史。
- `web/js/request-gate.js`：请求世代/序号守卫和响应归并规则。
- `web/js/runtime.js`：一次性 `ListenerRegistry` 与按键复用的 `TimerRegistry`。
- `web/js/controller.js`：UI 动作编排、Go API 调用、恢复核对、竞态隔离和分支提交。
- `web/js/view.js` / `timeline-view.js`：原生 DOM 委托渲染与时间线列表。
- `web/index.html` / `styles.css`：中文工作台与响应式布局。
- `tests/*.test.js`：Node 核心行为测试；`tests/browser-smoke.mjs`：可选 Playwright 冒烟。

## 推荐演练路径

1. 打开页面，确认顶部显示 Go API 版本，右侧运行时防护为 `DOM 委托键 3 · 时钟定时器 1`。
2. 修改草稿标题，点击「保存草稿并记录节点」，时间线新增 `#002`。
3. 点击「拉取组件状环节数据」，当前结果区显示请求身份与 `ext-v1`，再点击「确认组件状环节」，出现 `CFR-0001`。
4. 点击「模拟外部版本更新」，版本变为 `ext-v2`。
5. 在时间线点击初始节点「恢复此节点」：当前视图立即回到初始空结果/无确认状态，版本横幅提示 `ext-v1 → ext-v2`。
6. 点击「载入 Go 当前版本并写入新分支」：时间线从初始节点产生新分支节点，原 `#002/#003/#004/#005` 仍保留。
7. 重置演示后保存一个草稿节点，点击「发起 1.2s 旧请求演练」，在请求完成前恢复初始节点；慢响应返回后诊断显示「丢弃旧响应 1」，时间线不增加请求节点。
8. 输入新的未提交草稿并点击「清理历史」，确认对话框后只剩当前节点，草稿仍在输入框中。

## 验收对照

- 时间线节点串联操作、业务快照、渲染快照和渲染签名。
- 任意节点可恢复并继续；恢复后新提交形成分支。
- 每次恢复都请求 Go 重新核对外部数据版本。
- 重复恢复不新增 DOM 监听器或定时器，Node 与 Chromium 冒烟均计数验证。
- 清历史保留当前节点和未提交草稿，单元测试与浏览器冒烟覆盖。
- 恢复可见后，旧结果立即退出当前视图；晚到旧请求被世代守卫丢弃。
- 确认结果只由匹配的确认响应写入，旧 fetch 不能替换。
- Go 处理器提供约定字段、明确状态、HTTP 状态码和版本冲突响应。
