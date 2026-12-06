# 会话超时协调器（Session Timeout Coordinator）

一个零第三方运行时依赖的 Go + 原生前端演示：Go 按会话到期版本返回固定结构的超时提示回包，浏览器侧协调多个标签页、倒计时提醒、延长、注销、休眠恢复、离线重核与草稿保护。

## 需求覆盖

- **倒计时前后两类提醒**：进入 30 秒提醒区时显示“即将到期”弹窗；服务端确认到期后显示“已到期”弹窗。两处都提供“延长会话 / 注销本地会话”，并允许稍后处理而不阻塞草稿编辑。
- **共享到期版本**：`version` 是会话到期代的唯一标识。延长、注销、重启都会生成新版本；`supersedesVersion` 指向上一个版本。前端只接受不低于当前版本的更新。
- **任一标签延长后停止旧倒计时**：其他标签通过 `BroadcastChannel` 与 `storage` 事件收到新版本，立即 `dispose()` 旧 `PromptRound` 的计时器，再挂载新版本轮次。旧版本回包会触发 `VERSION_CONFLICT`，回包携带最新 `prompt`，旧标签直接采用最新版本而不是继续倒计时。
- **后台新版本先释放旧资源**：`PromptRound` 是“一版本一轮次”，拥有该版本的 interval、截止时间和全部回调。协调器收到更大的版本时，先在 `resources-released` 阶段销毁旧轮次，再启动新轮次。
- **休眠不累计错误时间**：倒计时从不做 `remaining -= tick`。它使用同步时确定的绝对截止时间与单调时钟计算显示值。页面隐藏/冻结时暂停轮次；恢复时只重新核对服务端，不因墙钟跳变自行判定过期。
- **离线恢复重新核对**：`offline` 事件和“模拟离线”都会暂停本地判断、显示离线横幅。`online` 事件触发 `GET /api/session/timeout?version=...`，以服务端版本和截止时间恢复或确认到期。
- **注销取消待执行操作但保留草稿**：延长排队项存放在独立的 `pending` 键。注销会 abort 在途请求、清空排队项并广播注销状态；草稿键 `session-timeout:draft:v1` 不参与任何会话清理。
- **草稿永不随会话消失**：自动保存、休眠、注销、到期、断网均只写草稿键，不清除；跨标签草稿用独立的 `storage` 事件同步。
- **可重复的 Go 版本回包**：服务端是内存态、固定 schema，并提供 `debug reset/advance`，可反复构造提醒、到期、延长和新版本场景。所有回包包含 `ok/code/message/schemaVersion/requestId/prompt`。

## 目录

```text
main.go                         Go 入口、端口选择与 web 资源嵌入
internal/session/               会话状态、版本 CAS、到期/提醒状态、草稿策略
internal/server/                JSON HTTP 处理器、GET/POST 版本接口、测试调试接口
web/index.html                  协调器仪表盘、草稿编辑器、测试台、提醒弹窗
web/styles.css                  深色玻璃面板、倒计时环、响应式布局
web/js/api.js                   结构化 API 客户端与离线/网络错误封装
web/js/prompt-round.js          单版本轮次资源：计时、提醒、到期、释放
web/js/coordinator.js           多标签同步、版本替换、休眠/离线、待办与草稿事件
web/js/draft-store.js           独立草稿键的读写（无清理方法）
web/js/app.js                   UI 编排、自动保存、生命周期、测试台操作
tests/                          Node 内置测试：轮次、多标签、休眠、注销
internal/**/*_test.go           Go 单元测试与 HTTP 回归测试
```

## 运行

```bash
go run .
# 默认 http://localhost:8090；若占用会自动尝试 8091–8120

PORT=19090 go run .
# 或
ADDR=:19090 go run .
```

打开启动日志中的地址。推荐演示路径：

1. 观察倒计时环与共享版本 `v1`。
2. 在草稿里输入内容，等待“已保存”。
3. 点“拨到提醒区”，查看到期前提醒；可“稍后处理”。
4. 点“直接到期”，查看服务端确认后的到期提醒；点“延长会话”，观察版本递增。
5. 打开第二个标签页，确认共享版本；在任一标签延长，另一标签必须自动刷新版本并停止旧轮次。
6. 勾选“模拟离线”，点延长，确认操作进入待办；点注销，确认待办清空、草稿仍存在。
7. 点“模拟休眠恢复”，确认先显示核对状态，再依据服务端回包更新。

## API 速查

所有接口返回固定 `Envelope`，API 响应带 `Cache-Control: no-store`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查与 schema 版本 |
| `POST /api/session/bootstrap` | `{sessionId?,durationMs?,warningMs?}`；幂等创建/返回共享会话 |
| `GET /api/session/timeout?sessionId=&version=` | 按版本读取提示；版本过期返回 409 `VERSION_CONFLICT` 和最新 prompt |
| `GET /api/session/timeout/{version}?sessionId=` | 同上，版本放在路径中，便于 curl 重复测试 |
| `POST /api/session/timeout` | `{sessionId,version,action}`；action 为 `sync/extend/logout/restart` |
| `GET /api/session/prompt`、`POST /api/session/prompt` | 兼容别名，行为同上 |
| `POST /api/debug/session/reset` | `{sessionId,durationMs,warningMs}`，回到确定性的 version 1 |
| `POST /api/debug/session/advance` | `{sessionId,advanceMs}`，不增版本地把服务端截止时间向前拨 |

超时提示 `prompt` 的关键字段：

```json
{
  "schemaVersion": "session-timeout.v1",
  "sessionId": "session-…",
  "version": 2,
  "supersedesVersion": 1,
  "generation": "session-…-v2-…",
  "state": "active | warning | expired | signed_out",
  "serverNowUnixMs": 1796523000000,
  "expiresAtUnixMs": 1796523120000,
  "remainingMs": 120000,
  "durationMs": 120000,
  "warningAtMs": 30000,
  "warningVisible": false,
  "expiredVisible": false,
  "actions": [
    {"id": "extend", "label": "延长会话", "enabled": true, "style": "primary"},
    {"id": "logout", "label": "注销本地会话", "enabled": true, "style": "danger"}
  ],
  "draftPolicy": {
    "storageKey": "session-timeout:draft:v1",
    "clearOnLogout": false,
    "clearOnExpiry": false,
    "preserved": true
  }
}
```

## 前端同步与资源生命周期

```text
server prompt vN
      │
      ├─ PromptRound(vN): interval + deadline + warning/due callbacks
      │
      ├─ localStorage session snapshot / BroadcastChannel
      │
      ▼
server prompt vN+1
      │
      ├─ 1. old PromptRound.dispose(reason)
      ├─ 2. emit resources-released(vN)
      ├─ 3. mount PromptRound(vN+1)
      └─ 4. broadcast vN+1; stale vN updates are ignored
```

协调器不依赖重新加载页面。任一标签的操作结果先由服务端以版本 CAS 仲裁：只有携带当前版本的操作能成功；并发旧版本请求得到 409 和最新 prompt。因此不会出现两个标签各按自己的倒计时继续过期。

页面生命周期处理：

- `visibilitychange(hidden)`、`freeze`：保存草稿，暂停当前轮次。
- `visibilitychange(visible)`、`resume`、`pageshow(persisted)`：显示“核对中”，`round.pause()` 冻结最后显示值，随后请求服务端。
- `online`：重新核对；核验成功后才恢复轮次，离线时只显示暂停状态。
- 单调时钟检测到超过阈值的 gap：不执行本地过期，直接走恢复核对路径。
- `logout`：先保存草稿，再 abort 在途请求、清空 pending、销毁轮次并广播 `signed_out`；服务端日志可能随后返回新注销版本。

## 存储键隔离

| 键 | 内容 | 会话操作是否会清理 |
| --- | --- | --- |
| `session-timeout:session-id:v1` | 浏览器共享的会话 ID | 否 |
| `session-timeout:shared:v1` | 当前共享版本快照 | 由新版本覆盖，不删除 |
| `session-timeout:pending:v1` | 离线延长待办 | 注销时取消/删除 |
| `session-timeout:draft:v1` | 用户草稿 | **永不删除** |

## 测试与验证

```bash
npm run check:js
npm test
go test ./...
go test -race ./...
go vet ./...
```

已覆盖的关键断言：

- Go：bootstrap 幂等、版本 CAS、24 路并发延长只有一个版本赢家、旧版本读取返回 409 + 最新 prompt、注销生成 signed-out 版本、debug advance 产生 warning/expired、reset 回到 version 1、HTTP 固定 envelope、草稿清理策略始终为 false。
- Node：`PromptRound` 提醒/到期只触发一次、gap 上报、暂停冻结剩余值、dispose 后无回调。
- Node 多标签：两个协调器共享一个后端版本；标签 A 延长后标签 B 的旧轮次 `disposed === true` 并启动 vN+1；旧版本快照被拒绝。
- Node 离线/注销：离线延长进入 pending；注销清空 pending、销毁轮次，但 `session-timeout:draft:v1` 原样保留。
- Node 休眠：离线唤醒后不本地判定过期、版本不变、草稿保留；恢复网络后由服务端返回 `expired`。

本地已执行无头 Chromium 冒烟：两个真实标签页共享版本、延长后另一页旧轮次释放、提醒/到期弹窗、休眠恢复、离线排队、注销清空待办并保留草稿、刷新后草稿恢复，输出 `BROWSER_SMOKE_OK`。浏览器依赖未写入项目依赖，避免把演示运行时绑定到 Playwright。

## 设计取舍

- 服务端只做可重复的会话版本模拟，不持久化草稿；草稿属于浏览器本地资源，因此离线编辑始终可用。
- 前端状态与 UI 分层：`coordinator.js` 不依赖 DOM，可由 Node 直接测试；`app.js` 只负责渲染和生命周期绑定。
- 服务端使用单个互斥锁串行化版本变更，便于模拟 CAS；真实系统可将 session ID/version 映射到 Redis 等共享存储。
- 本地注销即使离线也立即生效并同步到其他标签；服务端同步失败不撤销本地注销，也不会触碰草稿。
