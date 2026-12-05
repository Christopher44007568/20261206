# 东亚输入法组合态编辑器（uid5-0024）

一个零第三方依赖的本地全栈样例：原生 HTML/CSS/JavaScript 实现东亚 IME 组合状态机、候选切换、取消、标点转换、事务历史、字段隔离和失败只读记录；Go 标准库编写请求代理，内嵌并下发**可直接渲染**的确定性 IME 模拟载荷，便于重复测试。

## 快速运行

```bash
go run .
# 默认地址：http://127.0.0.1:18024

# 自定义端口
PORT=18025 go run .
go run . -addr 127.0.0.1:19024
```

启动后打开 `http://127.0.0.1:18024/`。Go 进程同时提供页面、静态资源和 `/api/ime/*` 载荷/台账接口；即使 Go 代理未启动，页面也会使用同构内置场景数据进入降级模式，但本地测试请以 Go 代理为准。

## 验证命令

```bash
go test -count=1 ./...          # Go 载荷、HTTP、台账、静态资源测试
npm test                         # Node 状态机与不变量测试（node:test，无需 npm install）
npm run check:js                 # 所有前端/工具脚本语法检查
npm run smoke                    # 自动启动 Go 服务 + 无头 Chromium，执行 22 项浏览器断言
```

浏览器冒烟报告写入 `artifacts/browser-smoke.json`。当前环境已用 Chromium 125 验证通过；如 Chrome 不在默认路径，可设置 `CHROME_BIN=/path/to/chrome`，冒烟端口可用 `SMOKE_PORT=18024` 覆盖。

## 推荐演练路径

1. 页面加载后默认获取 `cjk-candidates` 场景并应用第一帧：编辑器显示 `今天开会，ni`，状态为“组合中”，历史仍为 `0/0`，校验显示“组合期间暂停”。
2. 点击“应用下一帧”或“自动播放”：观察拼音更新、三个中文候选、候选高亮切换、`你号 → 你好` 和 ASCII 逗号转全角 `，`。
3. 组合期间点击候选只切换预览；只有“确认组合”、Enter 或最终 `compositionend` 才把 `你好，` 写入正文，并产生**一条** `ime-composition` 撤销事务。
4. 在场景下拉选择 `cancel-restore` 并播放：候选切换后取消，文本恢复为 `请输入：`，选区恢复为 `4–4`，历史保持 0 条。
5. 选择 `failure-readonly-resume` 并播放：第 4 帧（`frames[3]`）注入 `IME_STEP_FAILED`；此前帧结果冻结为黄色只读记录，卡片保留来源 `go-ime-proxy`、版本 `2026.12.06.1` 和失败位置 `scenes[failure-readonly-resume].frames[3]`。
6. 点击记录卡的“恢复并沿用最终确认”：新事务直接采用载荷中的 `finalConfirmation = 恢复，`，正文变为 `故障恢复：恢复，`，选区为 `8–8`；原记录仍为 `read-only`，追踪中新增 `composition.resumed-with-final-confirmation`。
7. 在组合中点击“粘贴测试文本”或按 Ctrl/Cmd+Z：组合先结束；粘贴场景中组合草稿形成一个原子事务，粘贴内容形成下一个事务。撤销场景中组合草稿先进入一次事务，随后该次撤销回退这条刚关闭的组合事务。
8. 切换“标题 / 正文 / 评审意见”字段：每个字段有独立文档、选区和历史；切换时旧活跃组合被取消并密封，迟到的旧字段帧会因 `COMPOSITION_NOT_ACTIVE` 被拒绝，不可能修改新字段。
9. 使用右侧来源、版本、字段、关键词过滤器查看追踪事件和只读记录；过滤变化后仍可对失败记录执行恢复，回执继续携带原来源、版本与 `failureLocation`。

## 代码结构

- `main.go`：Go 服务入口、端口参数和 HTTP Server。
- `server.go`：路由、内嵌 `web/` 静态资源、JSON/日志中间件。
- `catalog.go`：共享场景 JSON 的强类型、UTF-16 偏移辅助和嵌入加载。
- `payload.go`：把场景帧组装成可直接渲染的 `PayloadResponse`，为每帧计算 `render.value` 与选区。
- `store.go`：线程安全追踪事件、只读记录和恢复回执台账。
- `handlers.go`：健康检查、场景、载荷、追踪、记录、恢复和重置接口。
- `server_test.go`：Go/HTTP 契约测试。
- `web/ime-scenes.json`：Go 与前端共用的确定性场景、帧、故障和最终确认。
- `web/ime-util.js`：标点转换、UTF-16 选区工具、错误类型、历史栈、字段校验。
- `web/ime-core.js`：无 DOM 的 `ImeEditorCore`：已提交文档、事务历史、组合状态机、失败冻结和最终确认恢复。
- `web/ime-workspace.js`：多字段工作区、载荷帧分发、顺序播放、过滤台账、粘贴/撤销/字段隔离/恢复编排。
- `web/app.js`：DOM 适配、真实 `composition*` 事件、候选条、面板渲染、API 上报和 `?smoke=1` 浏览器自检。
- `web/index.html` / `web/style.css` / `web/favicon.svg`：界面与样式。
- `test/ime-core.test.mjs`：10 个 Node 状态机测试。
- `tools/browser-smoke.mjs`：启动 Go 服务并驱动无头 Chrome 的冒烟脚本。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服务、场景数、schema/payload 版本和时间。 |
| `GET` | `/api/ime/scenes` | 场景摘要、帧数、是否含故障/最终确认。 |
| `GET` | `/api/ime/payload?scene=cjk-candidates&frame=all` | 下发完整可渲染载荷；`frame=2` 只返回指定帧。 |
| `GET` | `/api/proxy/ime/payload` | 同一载荷代理路由的显式别名。 |
| `POST` | `/api/ime/traces` | 上报一条追踪事件，服务端分配全局 `seq`。 |
| `GET` | `/api/ime/traces?source=&version=&fieldId=&kind=&text=` | 按来源、版本、字段、事件类型和关键词过滤。 |
| `POST` | `/api/ime/records` | 接收前端冻结的只读记录并写入 Go 台账。 |
| `GET` | `/api/ime/records?...` | 过滤只读记录；支持 `source/version/fieldId/status/text`。 |
| `GET` | `/api/ime/records/{id}` | 获取单条只读记录。 |
| `POST` | `/api/ime/records/{id}/resume` | 返回该记录保存的 `finalConfirmation` 和恢复回执。 |
| `POST` | `/api/ime/reset` | 清空 Go 内存追踪台账。 |
| `GET` | `/`、`/app.js`、`/ime-scenes.json` 等 | 内嵌静态前端资源。 |

载荷中的每一帧都带 `render`：

```json
{
  "value": "今天开会，你号",
  "selectionStart": 7,
  "selectionEnd": 7,
  "compositionStart": 5,
  "compositionEnd": 7,
  "mode": "composition",
  "phase": "candidate-switch"
}
```

因此测试程序不需要自己推断拼音、候选或光标位置，可直接把 `render.value` 和选区交给编辑器视图。

## 状态机与事务边界

组合会话 `composition` 与已提交文档 `text/selection/history` 严格分离：

1. `composition-start` 保存 `baseText`、`baseSelection` 和替换区间 `range`；核心的已提交选区不变。
2. `composition-update`、`candidate-switch`、`punctuation-convert` 只更新组合草稿、候选高亮和视图模型；不修改 `text`，不写入 `EditHistory`，校验状态为 `paused`。
3. `composition-commit` / 原生 `compositionend` 用最终文本一次性替换 `range`，写入一条 `kind=ime-composition` 事务，然后才运行提交后校验。
4. `composition-cancel` / Escape / 空 `compositionend` 恢复 `baseText` 对应的原选区；不写历史、不执行半截校验。
5. 粘贴或撤销进入前，若存在活跃组合，先关闭组合：粘贴路径把组合草稿提交为一个原子事务，再插入粘贴内容；撤销路径把组合草稿包成一个事务后立即回退该事务，保证组合状态先结束且未提交文本有明确事务记录。
6. 字段切换按 `fieldId` 路由；旧字段组合被取消并记录 `composition.cancelled-for-field-switch`。任何携带旧 `compositionId/sessionId` 的迟到更新都作用于旧字段核心，若会话已关闭则抛出 `COMPOSITION_NOT_ACTIVE`，不会触碰当前字段。
7. 帧步骤失败时，当前组合转为 `failed`，`ImeEditorCore.createReadOnlyRecord()` 深拷贝并冻结来源、版本、失败位置、已应用帧结果和 `finalConfirmation`。再次恢复只调用 `applyFinalConfirmation()`，以最终确认构造一条 `ime-final-confirmation` 事务；冻结记录本身不被改写，恢复动作另存回执。

## 需求对照

- **东亚输入法组合、取消、候选切换、标点转换**：原生 `compositionstart/update/end/cancel` 与 Go 模拟帧共用同一核心；标点映射见 `web/ime-util.js`，场景含拼音、候选阅读、候选 ID 和中英文标点转换。
- **组合期光标、选区、撤销稳定**：组合期间核心 `selection` 和历史栈不变；临时光标仅存在于 `getViewState()` 的渲染模型。Node 测试断言 `text/selection/history.depth` 不变，浏览器冒烟断言提交/取消后的精确选区。
- **不提前提交半截内容**：`compositionupdate` 无历史写入；只有确认帧或 `compositionend` 提交。测试覆盖 `ni/nihao/你号` 等中间态。
- **组合期不触发半截校验**：开始组合后校验状态为 `paused`，提交或恢复后才重新校验；界面显示暂停原因。
- **候选切换和取消恢复原选区**：候选切换只改预览；取消帧/事件把 `textarea` 同步回 `baseSelection`。`cancel-restore` 浏览器断言选区 `4–4`。
- **Go 代理下发可直接渲染模拟载荷**：`payload.go` 为每帧计算 `render.value/selectionStart/selectionEnd`，`server_test.go` 断言成功、候选切换和取消帧的精确渲染值。
- **重复本地测试**：场景全部固定在 `web/ime-scenes.json`，无网络 IME 依赖；`npm test`、`go test` 和 `npm run smoke` 可重复执行。
- **粘贴/撤销先结束组合，未提交文本进入一次事务**：`test/ime-core.test.mjs` 的粘贴与组合中撤销用例验证事务数量、类型和回退/重做。
- **切换字段隔离旧组合**：字段 Tab 与 `test/ime-core.test.mjs` 的旧帧拒绝用例共同验证。
- **过滤后恢复并保留来源、版本、失败位置**：右侧过滤器查询 `TraceStore`；失败记录和恢复回执均含 `source/version/failureLocation/failurePosition`，Go 台账提供同样的过滤与恢复接口。
- **失败后此前结果只读，再次处理沿用最终确认**：失败记录 `Object.freeze`，恢复使用载荷 `finalConfirmation` 并生成独立事务/回执；Node 与浏览器冒烟均断言。

## 手动接口示例

```bash
curl -s 'http://127.0.0.1:18024/api/ime/payload?scene=failure-readonly-resume' | jq '.frames[3].fault, .finalConfirmation'
curl -s 'http://127.0.0.1:18024/api/ime/payload?scene=cjk-candidates&frame=2' | jq '.frame.render'
curl -s 'http://127.0.0.1:18024/api/ime/records?text=frames%5B3%5D' | jq
```

浏览器控制台也可使用全局钩子：

```js
window.imeEditor            // EditorWorkspace 实例
window.IME_EDITOR.ws        // 同上
await window.IME_EDITOR.loadScene({ autoFirst: false })
await window.imeEditor.playPayload(window.imeEditor.payload, { delay: 0 })
window.imeEditor.queryRecords({})
```
