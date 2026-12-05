# 路由级搜索状态迁移器

搜索页路由状态迁移的完整实现：兼容旧版查询参数，保持关键词、分面、页大小、
页码与滚动锚点；参数损坏时只丢弃无效部分并单独提示，绝不清空全部结果。

## 目录结构

- `internal/migrate/` — Go 迁移核心：解析 v1/v2 查询参数、逐参数校验、规范化 URL
- `internal/stub/` — Go 接口桩“路由级搜索状态迁移”：失败分支候选 + 可切换场景
- `cmd/server/` — 服务器入口，托管 API、搜索页与本地链接样例
- `web/js/migrate.js` — 浏览器端迁移核心，与 Go 规则保持一致
- `web/js/tracker.js` — 取消轨迹、跳过原因、依赖边界事件的留痕记录器
- `web/js/router.js` — 路由协调器：历史去重、popstate、请求取代、迟到结果、后台变化
- `web/js/client.js` — 搜索客户端（本地模拟 / Go 桩两种数据源）
- `web/index.html`、`web/links.html` — 搜索页与多版本本地链接样例

## 运行

```bash
# 后端 + 静态站点（默认 :8080）
go run ./cmd/server -addr :8080
# 打开 http://localhost:8080/index.html 和 /links.html

# Go 测试
go test ./...

# 浏览器逻辑测试（Node 内置测试运行器）
node --test web/js/*.test.js
```

## 参数版本

| 含义 | 旧版 v1 | 当前 v2 |
| --- | --- | --- |
| 版本标记 | 无（出现 `fq`/`rows` 即识别为 v1） | `v=2` |
| 关键词 | `q` | `q` |
| 分面 | `fq=color:red,brand:acme` | 多个 `f=color:red` |
| 页大小 | `rows=50`（仅 10/20/50） | `size=50` |
| 页码 | `p` | `page` |
| 滚动锚点 | `anchor=item-7` | `scroll=item-7` |

未知参数（如 `utm_source`）原样透传；已知参数损坏时该参数单独丢弃并生成
`Warning{param, value, reason, dropped}`，其余状态完整保留。规范化输出是确定性的，
重复解析结果幂等，因此复制链接后得到完全相同的结果。

## 需求对照

- 旧版迁移保留有效关键词/分面/页大小，损坏参数单独提示：`internal/migrate/migrate.go`、
  `web/js/migrate.js`，测试见 `internal/migrate/migrate_test.go`、`web/js/migrate.test.js`
- Go 接口桩输出失败分支候选且场景可切换：`internal/stub/stub.go`
  （`X-Search-Scenario` 头或 `?scenario=` 参数），场景含 timeout、upstream_502、
  rate_limited、malformed_json、empty_result、late_result、background_mutation
- 复制链接结果一致：确定性 `CanonicalQuery`/`canonicalQuery`，页面“复制可复现链接”
- 浏览器后退不重复追加历史：初始化迁移只用 `replaceState`，相同规范化 URL 跳过
  `pushState`，`popstate` 只重新查询不写历史（`web/js/router.js`）
- 迁移失败不清空已输入查询：失败时状态与 URL 不动，继续展示上次结果并给出候选分支
- 对象与筛选切换后的取消轨迹和跳过原因可查：`web/js/tracker.js`，页面底部轨迹面板
- 迟到结果与后台变化的依赖边界：请求带版本号，迟到响应按 `dependencyBoundary`
  丢弃；请求进行中的后台变化先入队并记录边界，结束后再应用

## 本地链接样例

`web/links.html` 提供四类可直接点击的本地链接：旧版 v1 完整/最小链接、当前 v2
规范化链接、损坏参数隔离链接（坏分面/页大小/页码/锚点、未知版本号、未知参数透传）、
历史与迟到结果边界演示链接。
