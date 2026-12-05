# 离线能力清单编排器（Offline Capability Manifest Orchestrator）

让用户按**页面**和**操作**分别声明断网策略（可查看 / 可编辑 / 必须延后），
预览恢复网络后的可用范围，并保证离线草稿、延后操作和矛盾写回结果不丢失。
浏览器侧为零依赖 ES Modules；本地联调由 Go 数据模拟器承担。

## 目录结构

```
web/
  index.html          演示与联调页面（7 个工作区）
  css/styles.css      样式
  js/
    policies.js       策略模型：viewable / editable / deferred 及权限判定
    storage.js        JSON KV 存储抽象（localStorage / 内存后端）
    orchestrator.js   核心编排器（清单、草稿、队列、版本核对、写回冲突）
    api.js            Go 模拟器 HTTP 客户端（失败软降级，本地仍可用）
    app.js            UI 控制器
simulator/            Go 数据模拟器（net/http + httptest 测试）
tests/                Node 内置测试框架的编排器单元测试
```

## 运行

```bash
# 前端编排器单元测试（12 个场景）
npm test

# Go 模拟器测试（含空结果样例的请求级隔离）
cd simulator && go test ./...

# 启动联调：同时提供 UI 与 /api（端口可用 SIMULATOR_ADDR 覆盖）
cd simulator && go run .
# 打开 http://localhost:8080/index.html
```

## 需求与实现对照

- **按页面和操作分别声明**：`policies.js` 的 `KIND.PAGE / KIND.OPERATION` 与
  `POLICY.VIEWABLE / EDITABLE / DEFERRED`；清单能力带 `kind` 字段，UI 分组渲染。
- **修改清单不能误删离线草稿**：草稿存于独立键 `ocm:draft:<id>`，
  `setPolicies()` / `rollback()` 只写清单键，从不触碰草稿键；
  测试 `editing the manifest never deletes existing offline drafts` 连续修改 10 次后校验草稿仍在。
- **恢复网络后的可用范围预览**：`recoveryPreview()` 按当前策略输出每个页面/操作
  恢复后是可编辑同步、仅可查看还是仍需延后；`resumeOnline()` 只把允许范围内的
  队列项转为 `ready-to-sync`，其余保留 `pending / blocked`。
- **必需延后操作不能显示为已完成**：`markCompleted()` 对 `deferred` 或
  `requiresNetwork` 的操作直接抛错，状态停留在 `pending`；队列重校验也不会把它放行。
- **缓存版本不一致时定位受影响能力**：`locateVersionMismatch()` 对比本地
  `cachedVersion` 与服务端版本，逐条给出 `policy-diverged / added-after-cache /
  bundle-version-stale` 原因；Go 侧 `POST /api/sync` 返回同样结构。
- **并行入口处理**：多个 `ManifestOrchestrator` 实例共享同一存储，每次修改带
  `entryId` 进入不可变历史；回退前 `changesSince(version)` 列出旧版之后的全部增删改，
  用户确认后才 `rollback()`，草稿与队列保留。
- **矛盾写回保留两份来源**：`writeBack()` 遇到拒绝或策略冲突时，把本地草稿与远端
  结果同时写入 `ocm:conflicts`（`resolution: unresolved`），不覆盖任何一方，
  人工选择赢家后才能 `resolveConflict()`。

## Go 数据模拟器

模拟器只持有进程内状态，接口与前端编排器的数据形状一致：

| 接口 | 说明 |
| --- | --- |
| `GET /api/manifest` | 返回清单与缓存版本 |
| `GET /api/drafts` / `POST /api/drafts` | 查看 / 写入离线草稿 |
| `POST /api/sync` | 携带本地版本核对，不一致时返回全部受影响能力 |
| `POST /api/write-back` | 写回结果；`accepted:false` 返回 409 且保留草稿 |
| `POST /api/scenarios/empty-sample` | 预置下一次读取为空结果样例 |
| `POST /api/scenarios/version-bump?version=n` | 制造缓存版本不一致场景 |

**空结果样例只作用于当前请求**：`empty-sample` 置位后，下一次
`GET /api/manifest` 或 `GET /api/drafts` 返回合法空结构（`capabilities: []` /
`drafts: []`），标志随该请求一次性消费，模拟器内存数据不变；再请求一次即恢复全量。
对应测试：`TestEmptySampleAppliesToNextRequestOnlyAndKeepsState` 与
`TestEmptySampleAlsoCoversDraftsEndpoint`。

## 存储键约定

| 键 | 内容 | 隔离意图 |
| --- | --- | --- |
| `ocm:manifest` | 当前清单 | 清单修改只写此键 |
| `ocm:manifest:history` | 不可变修订历史（最近 100 条，含入口与变化信息） | 回退审计 |
| `ocm:draft:<capabilityId>` | 每个能力一份离线草稿 | 与清单物理隔离，永不被清单改动删除 |
| `ocm:queue` | 延后/待同步操作队列 | 延后项无法被标记完成 |
| `ocm:conflicts` | 矛盾写回的本地+远端双来源 | 冲突未解决前双方都保留 |
| `ocm:remote-version` | 最近一次服务端缓存版本 | 版本核对 |
