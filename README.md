# TRACE / RELAY

异步请求因果诊断面板。所有查询响应、延迟、版本与取消原因都由同进程内的 Go 模拟器生成，不访问外部数据源。

## 运行

```bash
go run .
# 默认 http://localhost:8080
```

端口被占用时可指定：

```bash
PORT=18999 go run .
```

测试：

```bash
go test ./...
node --check web/app.js
```

## 页面能力

- 每次查询固定创建四条并发分支：对象快照、取消原因、并发血缘、接受策略。
- 请求行展示触发来源、并发重叠、取消执行人与原因、版本以及最终结果接受依据。
- 切换对象、修改条件或重新查询时，旧 trace 只归档到只读历史，不删除已完成或取消证据。
- 在途分支可按分支取消；同 trace 的其他分支继续执行。
- 页面 `visibilitychange` 恢复或重新获得 `pageshow` 时，提交真实在途身份到 `/api/reconcile` 重新核对服务端状态与版本。
- 请求身份始终使用 `traceId + requestId + attemptId + branch`。相同 `requestId` 的重试不会被合并。
- 取消原因票据跨查询保留，记录对象、条件、trace 与分支身份。即使切换到其他对象或条件，也可通过“定位来源”回到对应历史证据。
- 版本比较会显示本地观测与服务端模拟器的版本落差。

## API 模拟器

| 端点 | 用途 |
| --- | --- |
| `GET /api/bootstrap` | 对象、条件、分支定义、种子事件与取消原因 |
| `POST /api/query` | 带本地延迟的查询分支响应 |
| `POST /api/cancel` | 写入取消原因票据并保留来源快照 |
| `GET /api/reasons` | 跨查询取消原因列表 |
| `POST /api/reasons/{id}/resolve` | 标记取消原因已处理，不删除证据 |
| `GET/POST /api/events` | 请求事件证据读写，事件按身份独立保存 |
| `POST /api/reconcile` | 页面恢复后核对在途身份、重复 ID 与版本 |
| `GET /api/version?seen=N` | 本地版本与服务端版本比较 |
| `GET /healthz` | 本地模拟器健康检查 |

## 数据约定

- `requestId` 表示一次逻辑请求，可在重试时复用。
- `attemptId` 表示该逻辑请求的一次具体尝试。
- `traceId` 表示一次用户操作触发的查询代次。
- `branch` 表示分支证据，取消只影响对应分支。
- 事件写入按 `event.id` 幂等；请求核对与取消原因定位按复合身份，不按单个 `requestId` 合并。
