# 多版本草稿对比（Multi-Version Draft Compare）

Go 请求处理器 + 嵌入式 Web UI，实现多个草稿版本的字段级比较、单字段复制保护、
多版本环节的批量未确认状态，以及历史检查点恢复。

## 运行与测试

```bash
go test ./...                                  # 领域层与 HTTP 层测试
(cd web/assets && node --test state.test.mjs)  # 前端持久化测试
go run ./cmd/server                            # 默认监听 :8080，ADDR 可改端口
```

打开 `http://localhost:8080/` 即可使用界面。所有模拟值都是硬编码常量，
同一个请求永远返回同样的数据，方便复现和定位超时。

## 目录结构

```
internal/domain/      纯领域逻辑，不依赖 HTTP
  types.go            字段、草稿、对比行类型与六种字段状态
  compare.go          按稳定字段身份（key）比较两个草稿
  store.go            草稿存储 + 会话写保护 + 单字段复制守卫
  batch.go            多版本环节：未确认状态、回执、检查点
  mockdata.go         可预测的固定模拟数据与回执
internal/httpapi/     net/http 处理器（含可预测延迟与诊断响应头）
cmd/server/main.go    组装路由并嵌入 web/assets 静态资源
web/assets/           原生 ES Module 单页应用
```

## 字段状态如何区分

比较以字段的稳定身份 `key` 为准，重命名值不会让字段“换身份”。每个字段在单个草稿
内部有四种存在形态：`present`（有值）、`cleared`（显式清空，身份保留）、
`absent`（从未存在）、`tombstone`（已删除墓碑）。对比行输出六种分类：

| 分类 | 含义 | 能否复制 |
| --- | --- | --- |
| `unchanged` 未变化 | 两侧存在形态与值一致 | 否 |
| `modified` 已修改 | 两侧都有值但内容不同 | 是 |
| `missing` 缺失 | 当前草稿从未有过该字段 | 是 |
| `cleared` 已清空 | 当前显式置空，对比草稿仍有内容 | 是 |
| `deleted` 已删除 | 任一侧为墓碑，禁止自动重建 | 否 |
| `local_only` 仅当前草稿 | 字段只存在于当前草稿 | 否 |

“缺失”和“显式清空”是两个独立状态；已删除字段在界面与 API 中都不可复制。

## 单字段复制的三道守卫

`POST /api/copy-fields` 在 `internal/domain/store.go` 的 `ApplyCopy` 中依次检查：

1. **会话写保护**：本会话通过编辑或此前复制改过的 key 一律返回 `409`
   （`ErrSessionLocked`），模拟值不能覆盖会话中更新的值。
2. **复制前新鲜度检查**：请求携带对比时看到的 `expectedCurrentPresence` 与
   `expectedCurrentValue`；当前值若已变化返回 `412`（`ErrStaleValue`），
   要求用户重新对比。前端在点击复制时还会再拉一次当前草稿做预检。
3. **墓碑与不可复制状态**：墓碑或源字段无有效值时返回 `422`
   （`ErrNotCopyable`），已删除字段不会被自动重建。

复制成功后该 key 也会登记为会话写，本会话内不能再被第二次复制覆盖。

## HTTP 接口与可预测模拟

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/drafts` | 全部草稿版本与当前草稿 id |
| `GET /api/drafts/current` | 当前草稿完整字段 |
| `GET /api/comparisons?draftId=...` | 当前草稿与指定草稿的字段级对比 |
| `POST /api/session/edits` | 把字段标记为本会话已更新（锁定复制） |
| `POST /api/copy-fields` | 单字段复制，带三道守卫 |
| `GET /api/stage/records?category=...` | 多版本环节记录，筛选只影响视图 |
| `POST /api/stage/submit` | 批量提交，记录进入 `unconfirmed` |
| `POST /api/stage/receipts` | 回执到达后才转为 `confirmed`/`rejected` |
| `POST /api/stage/checkpoints` | 保存包含全部记录的完整检查点 |
| `GET /api/stage/checkpoints/{id}?category=...` | 检查点视图，可筛选但不裁剪存储 |
| `POST /api/stage/checkpoints/{id}/restore` | 回滚到检查点并返回完整数据 |

模拟延迟用于定位超时：任一端点加 `?delayMs=150`（或请求头
`X-Mock-Delay-Ms: 150`，上限 30000ms）即可获得固定延迟。响应始终带上
`X-Mock-Service` 与实际生效的 `X-Mock-Delay-Ms`，没有任何随机抖动，因此
超时复现结果完全一致。

## 多版本环节的状态保证

- **回执前保持未确认**：`submit` 只把记录置为 `unconfirmed`；只有对应
  `receipts` 到达后，该条记录才会变更状态，其他记录不受影响。
- **检查点保存完整数据**：检查点序列化全部记录（含被筛选掉的分类）和完整
  payload。筛选只是查询条件，不会删除或截断底层数据。
- **恢复后数据完整**：`restore` 用检查点整体替换环节状态，恢复结果包含全部
  记录，验证“先筛选、后恢复仍能取回完整数据”。

## 关闭对比后的界面保持

前端把对比草稿 id、面板开关、最后聚焦字段、分类筛选、最后检查点 id 存到
`localStorage`（`web/assets/state.js`）。关闭对比只隐藏面板，重新打开时恢复
原对比版本与焦点行；刷新页面后这些选择依然存在，而草稿数据与会话锁始终以
服务端为准。

## 错误码约定

| 状态码 | 场景 |
| --- | --- |
| `409` | 字段在本会话已更新，复制被拒绝 |
| `412` | 复制前发现当前值已变化，需要重新对比 |
| `422` | 墓碑或源字段无效，不可复制 |
| `404` | 草稿、字段、记录或检查点不存在 |
