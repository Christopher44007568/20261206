# 20261206 — 本地状态版本化序列化器

把旧版（v1）筛选、排序、草稿和界面偏好安全迁移到新版（v2）结构。

## 设计要点

- **保留而非重置**：未知字段、损坏数据、无法自动转换的片段都按原值保留在
  `preserved`（unknown / corrupt / manual 三类分开），旧版原文整体存入 `legacy`，
  供人工导出；迁移结果先暂存（pending），用户 `Confirm` 前绝不覆盖已提交状态。
- **失败回滚**：迁移失败时 committed 保持最近完整版本，`Rollback` 丢弃暂存结果。
- **幂等**：已是最新版本的文档直接透传（no-op），`meta.appliedMigrations` 记录已执行
  步骤，重复运行同一迁移不会叠加转换。
- **操作日志**：append-only 日志记录每条操作的输入版本、JSON 指针路径和字节偏移，
  `LastErrorLocation` 可还原出错位置。
- **并发安全**：每次迁移尝试分配单调递增的 generation，迟到的旧结果标记为 stale
  直接丢弃、不占据当前视图；用户确认过的决定（`ConfirmDecision`）是粘性的，
  后续变更无法推翻。

## 布局

- `state/` — 文档模型、迁移引擎、暂存存储、操作日志、并发会话
- `mockapi/` — mock HTTP API（延迟响应、稳定顺序、generation 回显）
- `cmd/mockapi/` — 服务入口

## 运行

```sh
go test ./...
go run ./cmd/mockapi -addr :8080 -delay 150ms   # MOCK_DELAY 环境变量亦可
```

接口：`POST /api/migrate`（`?delay=` 覆盖延迟）、`GET /api/state`、
`POST /api/confirm`、`POST /api/rollback`、`GET /api/log`。
