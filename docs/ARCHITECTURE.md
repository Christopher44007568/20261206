# 架构与设计说明

## 总览

本项目实现一个可由「界面按钮」与「浏览器历史」同时驱动的多步骤向导，
后端使用 Go 提供接口模拟器（含前进/后退的异常路径），前端为零依赖的
原生 ES Module。Go 二进制通过 `go:embed` 内嵌 `web/` 静态资源，单文件即可运行。

```
浏览器 (web/js)                         Go 模拟器 (internal/wizard)
┌──────────────┐   同一流程驱动   ┌─────────────────────────────┐
│ history.js   │◄──────────────►│ Server (net/http)            │
│ store.js     │  fetch + X-Fault│  state.go / assign.go        │
│ deps.js      │                 │  deps.go (同一依赖图)         │
│ views.js     │                 │  util.go (异常注入)           │
└──────────────┘                 └─────────────────────────────┘
```

## 关键模块

| 文件 | 职责 |
| --- | --- |
| `web/js/history.js` | 统一按钮与 `popstate` 的路由器；去重、锁校验、失效重同步 |
| `web/js/store.js` | 中央状态 + `sessionStorage` 持久化（刷新恢复当前步骤与草稿） |
| `web/js/deps.js` | 字段级依赖图与传递式选择性失效（与 Go 端同构） |
| `web/js/assign.js` | 对象→环节网格、删除源跳过原因、增量区域重算 |
| `web/js/views.js` | 步骤条/表单渲染，分配表只做受影响行的局部 DOM 替换 |
| `internal/wizard/deps.go` | 服务端依赖图与传递失效，独立复核前端结论 |
| `internal/wizard/state.go` | 导航锁、提交、选择性清除、前进/后退 |
| `internal/wizard/assign.go` | 删除源规则、批量全量校验 + 仅受影响行增量更新 |
| `internal/wizard/util.go` | `X-Fault` 异常路径注入（500 / 504 / 409） |

## 历史节点策略

- 每个历史节点状态为 `{ step, flowId, nodeId }`，初始用 `replaceState` 建立。
- 仅当目标步骤与当前节点不同才 `pushState`；同步骤重复操作（保存/取消/
  清理/双击）一律 `replaceState`，因此不产生重复历史节点。
- 浏览器前进/后退触发 `popstate`，走与按钮完全相同的锁校验函数。
- 失效或越界的历史节点无法绕过锁定：路由器用 `replaceState` 回退到服务端/
  本地权威当前步骤，并提示 `INVALIDATED` / `BEYOND_LOCK`。

## 选择性失效

依赖按「上游步骤.字段 → 下游步骤」声明。修改某步骤后，只对真正消费了
变更字段的下游步骤做 BFS 传递清除，无关结果保留并继续有效。例如只改
`basics.region` 会失效 `env → assign → review`，而 `targets`（仅依赖
`basics.category`）保持不变。

## 刷新恢复

每次状态变更都写入 `sessionStorage`（含当前步骤、锁、各步骤结果、失效标记
和未提交草稿）。刷新后 `FlowStore` 从持久化数据重建，历史节点通过
`replaceState` 对齐到恢复出的当前步骤，界面显示「已从刷新恢复」。

## 对象→环节（步骤向环节）规则

- 源对象被删除后该行只能「跳过」，且必须记录原因（`DELETED_SOURCE` 等），
  直接分配会被前后端同时拒绝。
- 批量请求先整体校验（任一非法则全批不落地），再仅对真正变化的行更新并
    递增 `version`，返回 `affectedIds`；前端只重算/重绘该区域，未触达行
    版本与 DOM 保持不变。

## 异常路径备选

通过请求头 `X-Fault` 选择：

| 值 | 状态 | 前端备选策略 |
| --- | --- | --- |
| `FAULT_500` | 500，可重试 | 本地兜底保持当前步骤，入队稍后重放 |
| `FAULT_TIMEOUT` | 504，可重试 | 同上 |
| `FAULT_409` | 409 历史锁失效 | 按权威当前步骤 `replaceState` 重新同步 |
