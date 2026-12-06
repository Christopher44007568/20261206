# 复合编辑撤销管理器

一个可直接运行的 Go mock server + 原生前端演示。表格、详情面板和标签编辑的一次业务操作只登记为一个复合撤销事务；撤销前会核对 mock server 返回的外部数据版本。

## 运行

```bash
go run .
```

默认地址是 `http://127.0.0.1:18043`。可用 `PORT` 或 `ADDR` 覆盖：

```bash
PORT=19000 go run .
ADDR=:18043 go run .
```

## 验收路径

1. 点击“载入演示草稿”，详情标题变为“标签中心收敛（双目标演练）”，标签集合追加“双目标演练”。
2. 点击“提交复合编辑”，只出现一个事务卡片；表格、详情面板和标签编辑的 5 个字段都归入同一事务。
3. 点击“撤销前核对”，mock server 返回外部版本 `v4 → v6`。3 个冲突字段保留当前值并同时列出事务旧值；2 个安全字段可逐项勾选。
4. 点击“确认撤销选中字段（2）”。优先级回滚成功单独展示；详情标题步骤返回 `UNDO_STEP_500`，并显示 `queue[4] undo.execute → detail.title` 证据。
5. 失败报告关闭后，原事务卡片和证据仍在。失败不会删除事务，也不会把成功、失败、冲突混成无法辨认的结果。
6. 点击“快速切换目标（1→2）”。第 1 轮请求被 AbortController 中止，epoch 递增并销毁上一轮专属状态；第 2 轮只显示 `CMP-1003` 的当前响应。

## Mock 调用队列

服务端为每个浏览器会话维护独立队列，严格按顺序消费：

| 序号 | 脚本 | 行为 |
| --- | --- | --- |
| 1 | `draft.demo` | 返回确定性的跨组件草稿 |
| 2 | `transaction.commit` | 生成一个包含 5 个组件的事务 |
| 3 | `undo.review` | 返回 `v4 → v6` 和 3 个冲突字段 |
| 4 | `undo.execute` | 优先级成功、详情标题注入 HTTP 500 |

可核对接口：

- `GET /api/health`：健康状态、2 条记录、4 个脚本。
- `GET /api/bootstrap`：初始记录与队列快照。
- `GET /api/queue`：脚本序号、消费进度、调用证据。
- `POST /api/demo-draft`、`POST /api/composite-commit`、`POST /api/undo-review`、`POST /api/undo-execute`：按队列逐一消费。
- `GET /api/transactions`：服务端保留的事务快照；撤销失败后数量仍为 1。
- `POST /api/undo-switch`：目标切换；目标一延迟 650ms，目标二延迟 90ms，用于验证迟到响应隔离。
- `POST /api/reset`：恢复队列和调用证据。

所有响应都带 `queueIndex`、`script` 或 `queueEvidence`，便于核对每一步数据来源。

## 测试

```bash
go test ./...
go test -race ./...
```

浏览器冒烟测试（需要先安装依赖和 Chromium）：

```bash
npm install
npx playwright install chromium
BASE_URL=http://127.0.0.1:18043 node tests/browser-smoke.mjs
```

如浏览器位于自定义路径，可设置 `CHROMIUM_PATH`。测试会生成 `artifacts/verification.json` 和全程截图。
