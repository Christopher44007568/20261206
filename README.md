# 乐观更新状态机演示

带明确状态机的乐观更新全栈示例：Go 数据服务 + 原生 ES Module 前端。

## 状态机

每个业务操作创建一条独立事务，拥有自己的状态机：

```text
待确认 PENDING ──确认──▶ 已成功 CONFIRMED（终态）
     │  ▲                    ▲
     │  │人工重试            │回滚核对发现实际已落库
     │  │                    │
     ├──失败/撤销──▶ 回滚中 ROLLING_BACK ─核对无记录─▶ 已撤销 ROLLED_BACK（终态）
     │                    │
     └────版本冲突────▶ 冲突 CONFLICT ─放弃─▶ 回滚中 ─▶ 已撤销
```

- 待确认：本地已生效，持续保持可撤销。
- 已成功：服务器确认落库，终态，事务监听器随即回收。
- 回滚中：先与服务器重新核对；刷新页面后也不会直接显示成功。
- 冲突：版本冲突，必须人工选择“按服务器版本重试”或“放弃本地更改”。
- 已撤销：仅撤回本事务的本地更改，不影响其他成功操作。

## 关键约束的实现位置

- 独立事务、失败隔离：`web/js/store.js` 中每个 requestId 一条 `Operation`，事件按身份隔离。
- 监听器回收：`web/js/event-bus.js` 的 `reclaim()`，事务进入终态时调用。
- 刷新后重新核对：`web/js/store.js` 的 `rehydrate()` / `reconcileRollback()`。
- 超时重放且保留原请求身份：`server/service.go` 的 `ApplyChange()`，重放沿用同一 requestId。
- 服务端幂等与乐观锁：`server/store.go` 的请求身份记录与版本校验。

## 运行

```bash
cd server
go run .
# 端口可用 PORT 覆盖，静态目录可用 WEB_DIR 覆盖（默认 ../web）
```

打开 http://localhost:8080 ，在“故障注入”面板切换模式，用“连发 5 次”制造快速叠加操作。

## 测试

```bash
# Go 单元/并发测试（含 -race）
cd server && go test -race ./...

# 前端状态机、事件总线、事务管理器测试
node --test test/web.test.mjs test/store.test.mjs

# 端到端冒烟（需要先启动服务）
node test/e2e.mjs http://localhost:8080
```

## 手动验证场景

1. 切到“确定性失败”，连发多个操作：只有失败操作进入回滚，其他成功结果保留。
2. 切到“超时重放”：服务端对超时调用重放一次，数据只变化一次（requestId 幂等）。
3. 切到“版本冲突”：操作停在冲突态，手动选择后才继续。
4. 回滚中点击“模拟刷新页面”：界面先显示“回滚中·重新核对”，核对完成才转为成功或已撤销。
