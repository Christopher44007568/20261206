# 多版本状态对齐器（Multi-Version State Aligner）

本地独立运行的多版本状态对齐工具：把同一工作区的新旧两个版本状态按**稳定实体 ID**（`entity.id`，跨 schema 版本保持不变）合并，
将结论拆成**新增实体、删除候选、冲突字段、可自动迁移字段**四类分别展示。合并采用事务提交：构造并校验完整候选状态后才替换当前状态，
任何失败都把当前状态恢复到合并前快照，不会停留在半迁移结构；回滚恢复旧结构，但冲突记录只追加、不清除。
对“导入旧数据（export 包）”与“重放事件日志”两条重建路径的对齐结果做逐键并列对比，不一致时给出两侧结果与可解释原因。
本地联调由 Go 实现的 mock server 回传一组固定样例，所有响应携带明确 `status`。

## 需求对照

| 要求 | 实现 |
| --- | --- |
| 新旧状态按稳定实体 ID 合并 | `web/aligner.js` 的 `alignStates()`，以 `entity.id` 建索引 |
| 新增 / 删除 / 冲突 / 可迁移字段分开显示 | 报告四个独立桶 + `web/app.js` 六个页签与计数徽章 |
| 合并失败时当前状态保持可操作 | `AlignerStore.apply()` 纯函数构造候选 + 校验 + 提交事务，失败恢复备份 |
| 用户部分合并失败原状态仍可用 | 冲突未决策返回 `unresolved-conflicts` 且不改状态；提交异常回滚 `store.state` |
| 自动迁移只处理明确规则 | `server/samples.json` 的 `rulebook`（6 条显式规则）+ 已注册变换；未声明映射/变换失败一律转冲突 |
| 回滚恢复旧结构但保留冲突记录 | `AlignerStore.rollback()` 恢复 `backup`，`conflictRecords` 只追加不清空 |
| 导入/重放两处结果不一致并列展示原因 | `compareSamplePaths()` / `compareReports()` + 对比页签；`s3-divergence` 固定样例 |
| Go mock server 固定样例并提供明确状态 | `server/main.go`（`//go:embed samples.json`）与 `server/main_test.go` |

## 目录结构

```
server/
  go.mod              # module statealignermock（仅标准库）
  main.go             # HTTP mock server：/api/health、/api/samples、/api/samples/{id} + 静态托管
  samples.json        # 权威固定样例集（4 个样例 + 6 条显式迁移规则 + 每样例 expect 契约）
  main_test.go        # Go 侧 handler 与样例契约测试
web/
  aligner.js          # 对齐核心（纯 ESM，无 DOM）：分类、规则迁移、对比、事务合并、回滚
  app.js              # UI 控制器：取数、渲染、决策事件、应用/回滚
  index.html          # 页面骨架（六个页签 + 工具栏 + 规则书）
  style.css           # 样式
  fixtures.js         # 由 scripts/sync-fixtures.mjs 从 samples.json 生成的离线兜底样例
scripts/sync-fixtures.mjs
test/
  smoke.mjs           # 核心 23 项断言（Node 直接运行真实 aligner.js + 固定样例）
  ui_smoke.mjs         # 最小 DOM shim 加载真实 app.js 的 12 项接线检查
  server_smoke.mjs     # 构建/启动 Go server 的 6 项 HTTP 端到端检查
  browser_smoke.mjs    # 可选：真实 Chromium 24 项交互检查并截图
```

## 快速运行

```bash
cd server
go run . -web ../web -addr 127.0.0.1:18461
# 等价环境变量：ADDR=127.0.0.1:18461 WEB_DIR=../web go run .
```

打开 <http://127.0.0.1:18461/> 即可使用。Go 服务同源提供页面与 API；顶部徽章显示 `/api/health` 的明确状态。
若用其他静态服务器或直接打开 `web/index.html`，前端会回退请求 `http://127.0.0.1:18461`（可用 `?api=http://host:port` 覆盖）；
数据服务不可用时自动使用 `web/fixtures.js` 内置的同一份固定样例（离线模式），页面仍可完整操作。

## 测试

```bash
node test/smoke.mjs         # 对齐核心：分类计数、规则安全边界、事务/故障恢复、回滚、分歧对比
node test/ui_smoke.mjs      # DOM shim 下真实 app.js 启动/切换/委托/拦截
node test/server_smoke.mjs  # 真实 go build + 启动 + curl 级 HTTP 断言
node test/browser_smoke.mjs # 真实 Chromium 全链路交互（可选，使用本机 Playwright 缓存）
cd server && go test ./...  # Go 单测：健康检查、样例列表/详情、404、405、静态托管、数据契约
# 或：npm test / npm run test:ui / npm run test:server / npm run test:browser / npm run test:go
```

当前环境（Go 1.27.4、Node 24、Chromium 1255）下以上全部通过：核心 23、UI 12、server E2E 6、浏览器 24、Go 7。

## Mock Server API（固定样例 + 明确状态）

所有响应带 `version: "v1"` 与 `X-API-Version: v1`；成功信封 `status:"ok"`，失败为 HTTP 4xx/5xx 且 body 含 `status:"error"` 与 `error` 信息，二者明确可区分。

- `GET /api/health` — 服务状态：`{status:"ok", service:"state-aligner-mock", samples:4, rulebookVersion, time}`
- `GET /api/samples` — 固定样例摘要列表（id、标题、`status:"ready"`、实体计数、`divergenceDemo`）
- `GET /api/samples/{id}` — 完整样例：`{status:"ok", rulebookVersion, rulebook:[...6 条规则], sample:{oldState,newState,importBundle,replayLog,expect}}`
  - 未知 id 返回 `404 {"status":"error","error":"sample not found: <id>"}`
  - 错误方法（如 `POST /api/health`）返回 `405`
- `GET /` 及静态资源 — `WEB_DIR` 指向 `web/` 时托管界面（含 CORS `*`，便于 file:// 或其它端口调试）

固定样例集（`server/samples.json` 为唯一权威数据源，`web/fixtures.js` 由 `node scripts/sync-fixtures.mjs` 生成，`test/smoke.mjs` 校验二者同步）：

| 样例 | 场景 | 关键断言（`expect`） |
| --- | --- | --- |
| `s1-basic` | 基础四类齐全 | 新增 `T-2001`；删除 `T-1004`；5 个冲突（T-1005 三个迁移后不一致、T-1007 无规则分歧 + 未映射字段）；27 个可迁移字段；导入/重放一致 |
| `s2-rule-edge` | 规则边界 | 脏 CSV 清洗为 `["release","docs"]`；`priority:"urgent"` 未在映射表 → `rule-failed` 冲突而非猜测；`note` 无规则分歧；`closed→done` 映射 |
| `s3-divergence` | 导入 vs 重放分歧 | 导入包（aligner 0.9，2026-11-20 导出）缺 `D-3109`、`D-3102.priority=3`；重放日志含 #2 建实体、#3 修正为 1；对比产生 2 个差异键 `entity:D-3109`、`D-3102#priority`，原因码 `import-snapshot-stale`、`replay-correction-event` |
| `s4-empty` | 空工作区边界 | 旧状态 0 实体、新状态 1 个新增；空计划应用/回滚正常 |

## 对齐引擎语义

- **稳定 ID**：实体 `id` 是跨版本主键；`kind` 与其余键都是字段。新旧状态先按 `id` 求交/差集。
- **四类结论**：
  - `additions`：新有旧无的实体，整体采用新结构；
  - `deletions`：旧有新无的实体，仅作删除候选，默认保留，需显式选择“接受删除”；
  - `migratable`：旧字段命中显式规则且变换成功；若迁移结果与新侧目标值相等标记 `agrees:true`（自动对齐），新侧无目标则作为带入字段；
  - `conflicts`：`migrated-mismatch`（规则迁移后仍与新值不同）、`value-diverged`/`type-mismatch`（同名字段无规则且不同）、`unmapped-legacy`（旧字段无规则）、`rule-failed`（规则执行失败/映射缺键/transform 未注册）。每个冲突带可读原因与可选决策。
- **显式规则**：规则形如 `{id, field, targetField, transform, map?, description}`；内置变换仅 `identity`、`map`（必须带显式映射表）、`date-to-rfc3339`、`csv-to-array`。规则书重复源字段/重复 id/未知 transform 在 `validateRulebook` 阶段直接报错。
- **事务应用**：`buildMergedState()` 是纯函数，按决策构造完整 `v2` 候选（共有实体以新结构为底，叠加迁移与冲突裁决；保留的删除候选先跑规则），`validateMergedState()` 校验 schema 与稳定 ID 唯一性；`AlignerStore.apply()` 随后才替换 `state`。提交钩子 `persist` 抛错或勾选“故障注入”时，`catch` 中把 `state` 恢复为备份并返回 `{ok:false,code}`，不写冲突记录；未决策冲突在构造前拦截。
- **回滚与记录**：成功应用保存 `backup`（合并前完整快照）并为每个已决冲突追加 `conflictRecords`（含两侧值、决策、最终值、合并号）。`rollback()` 把 `state` 恢复为旧结构，标记本次记录 `rolledBack`，但**不删除任何记录**；再次应用追加新记录。
- **导入/重放对比**：`stateFromImport()` 校验 `aligner-export` 包；`stateFromReplay()` 按序折叠 `state.snapshot`（支持 `stateRef` 复用样例快照）、`entity.upsert`、`entity.remove`、`field.set`、`field.remove`。`compareReports()` 先比实体存在性分类，再对共有实体按 `实体#规范字段` 比较结论指纹；每个差异行由 `explainDivergenceRow()` 结合导入时间与重放事件生成原因码和中文说明。

## 界面操作流程

1. 顶部选择固定样例（默认 `s1-basic`），页面自动运行对齐与导入/重放对比；
2. 在四个页签查看分类结果与字段级新旧值、规则编号、原因；
3. 在“冲突”页为每个冲突选择裁决（旧侧迁移值 / 新值 / 自定义；未映射字段可选丢弃或保留原始值），在“删除候选”页决定每个旧独有实体保留或删除；
4. 点击“应用合并”：成功后状态卡切换为 `v2`，“冲突记录”页追加审计行；若有未决策冲突或勾选故障注入，红色横幅说明失败且当前状态不变；
5. 点击“回滚到旧结构”：状态恢复 `v1` 旧字段结构，横幅提示保留的冲突记录数，记录页仍可查；
6. 切换到“导入/重放对比”页查看两条路径的双栏摘要；选择 `s3-divergence` 可看到两处不一致的并列差异与原因链。

## 备注

- 对齐引擎不依赖任何框架或网络，可直接被 Node 测试与浏览器共用；Go 服务只负责提供固定样例与明确状态，不重复实现对齐逻辑。
- 不提交 git 变更；如需重新生成离线夹具：`node scripts/sync-fixtures.mjs`。
