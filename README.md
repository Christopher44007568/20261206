# 字段依赖编排器 · Field Dependency Orchestrator

一个 Go 权威内核 + 标准库 HTTP 数据服务 + 原生 Web 界面的全栈演示，实现多步骤表单中的
**条件显隐、条件必填、计算值、步骤跳转**四类编排规则，并完整覆盖变更影响分析、
循环依赖闭合路径拦截、“先确认后落盘”的草稿保护、历史答案保留，以及
“条件字段环节”远端结果的代际栅栏（迟到结果不冲掉未提交草稿、缺前置不伪造默认值、缺数据不伪造成功）。

## 一键运行

环境：Go 1.23+（开发使用 Go 1.27，仅标准库，无第三方依赖）；浏览器任意现代版本（界面为原生 HTML/CSS/JS，无需 npm 构建）。

```sh
# 运行全部单元/端到端测试（约 1s）
go test -count=1 ./...

# 启动服务（默认 :8080，可用 PORT 切换；也支持 -addr :9090）
go run ./cmd/server
# 或：go build -o fieldorch-server ./cmd/server && PORT=8137 ./fieldorch-server
```

打开 `http://localhost:8080`，四个标签页：

1. **表单编排**：四步“供应商采购申请”，实时调用 Go 引擎求值显隐/必填/计算/跳转；含远端条件字段。
2. **规则编排与影响**：删除字段、内联修改条件/公式、新增规则、注入循环演示、SVG 依赖图。
3. **条件字段环节·竞态**：替换对象 / 调整筛选 / 区域前置 / 延迟，手动请求与“一键演乱序迟到”，事件流展示 `applied` / `stale` / `missing_prerequisite` / `no_data`。
4. **提交历史**：append-only 答案记录；字段被删后历史答案与快照标签仍在，并标注“字段已删除 · 历史保留”。

> 若本机 `/tmp` 为满的 tmpfs，测试/构建可指定 `TMPDIR=/path/on/disk GOTMPDIR=/path/on/disk go test ./...`。

## 需求与实现对照

| 需求 | 实现位置 | 验证 |
| --- | --- | --- |
| 条件显隐 / 必填 / 计算值 / 步骤跳转 | `internal/orch/engine.go`（表达式引擎 `expr.go`、拓扑计算、跳转裁决）、种子规则 `seed.go` | `engine_seed_test.go` |
| 删除字段/改条件前列出受影响规则 | `internal/orch/impact.go`（按四类分组 + 下游传播闭包）、`web/js/app.js` 影响弹窗 | `impact_test.go`、Playwright `smoke.mjs` 34 项 |
| 阻止循环依赖并指出闭合路径 | `internal/orch/graph.go` + `cycle.go`（DFS 灰栈截取闭合环，返回节点链与每条边规则 ID）；候选 schema 环检测在 `AnalyzeImpact` | `cycle` 测试、`server_test.go` 422、UI 循环弹窗 |
| 确认前不删除字段草稿 | 变更只生成 `Proposal`（候选 schema 深拷贝），`Confirm` 才落盘；删除字段仅在确认后清该键 | `TestDeleteFieldImpactAndDraftTiming` |
| 恢复条件时重新校验原有值 | `Discard` 与“改回原条件再确认”都调用 `Evaluate` 重算；`TestConditionRestoreRevalidatesOriginalValues` 覆盖两种恢复 | 同上 |
| 删字段只解除引用、不删历史答案 | `change.go` 删除字段/规则并剥离数据源引用；`store.go` 历史 append-only + 字段快照 + `FieldDeleted` 标注 | `TestHistoryAnswersSurviveFieldDeletion`、HTTP 测试 |
| 替换对象/调筛选后迟到结果不冲草稿 | `internal/stage/coordinator.go` 代际+作用域栅栏；`web/js/stage.js` 同语义栅栏；远端结果只更新选项 | `stage_test.go` 竞态用例、`/api/cond-field-stage/race-trace`、E2E 截图 |
| 缺前置不伪造默认值 / 缺数据不伪造成功 | `internal/stage/service.go`：`missing_prerequisite`（`data:null`，不发请求）、`no_data`（空切片）、`error`、`ok` | `stage_test.go`、E2E 初始状态断言 |
| Go 数据服务输出约定字段与明确状态 | `POST /api/cond-field-stage/fetch` 返回固定 `agreedFields` 与 `status` 枚举 | `server_test.go` 契约测试 |

## 目录布局

```
go.mod                     module fieldorch（仅标准库）
cmd/server/                HTTP 服务入口、路由与处理器（handlers.go / main.go）
internal/orch/             编排权威内核
  model.go                 领域模型：Schema/Field/Rule/Change/Proposal/Evaluation/AnswerRecord
  expr.go                  安全表达式语言（词法/递归下降/求值/引用提取，无 eval）
  graph.go                 依赖图构建、规则引用、schema 校验
  cycle.go                 循环依赖检测与闭合路径
  engine.go                显隐/必填/拓扑计算/校验/跳转裁决
  change.go                变更 → 候选 schema（删除即解除引用）
  impact.go                影响分析：四类分组、传播闭包、环拦截、报告
  store.go                 Orchestrator：schema/提案生命周期/草稿/append-only 历史
  seed.go                  演示 schema、初始草稿、远端目录
internal/stage/            条件字段环节数据服务 + 迟到结果栅栏协调器
web/                       原生 Web 界面（index.html / styles.css / js/*.js，go:embed 打包）
```

## HTTP API（Go 数据服务）

所有接口返回 `application/json`。编排裁决以 Go 内核为权威，前端只做渲染与交互。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 服务健康与环节标识 `cond-field-stage` |
| `GET /api/schema` | 当前已提交 schema、`initialValues`、`stageContract` 约定字段 |
| `GET /api/graph` | 当前依赖图 `nodes/edges` 与 `cycles` |
| `POST /api/evaluate` |  body `{values, fromStep}` → `evaluation`（每字段 visible/required/value/state、errors、jump） |
| `POST /api/draft` | 同步界面未提交草稿 `{values}` |
| `POST /api/schema/propose` | 提交变更（`delete_field` / `update_rule` / `add_rule` / `delete_rule` / `update_field`）→ `report`；结构错误或环返回 **422** 且 `report.blocked=true` + `cyclePaths` |
| `POST /api/schema/confirm` | `{proposalId, values}` 确认落盘，返回新 schema 与重新求值结果 |
| `POST /api/schema/discard` | `{proposalId}` 放弃暂存，返回原 schema 与对原草稿的重新校验 |
| `POST /api/answers/submit` | 校验通过才追加历史答案；失败 422 并带 `evaluation.errors` |
| `GET /api/answers` | 全部历史答案（删除字段后 `fieldDeleted=true`，快照保留） |
| `POST /api/reset` | 恢复种子演示状态 |
| `POST /api/cond-field-stage/fetch` | 条件字段环节数据服务（别名 `/api/stage/fetch`） |
| `GET /api/cond-field-stage/race-trace` | Go 协调器脚本化竞态轨迹（旧结果迟到被丢弃、草稿保留） |
| `GET /api/cond-field-stage/missing-demo` | 缺失前置项的确定性演示结果 |

### 条件字段环节约定输出

`POST /api/cond-field-stage/fetch` 的响应固定包含约定字段（同时在 `agreedFields` 回显契约）：

```json
{
  "status": "ok | missing_prerequisite | no_data | error",
  "stageId": "cond-field-stage",
  "fieldId": "cond_item",
  "requestId": "req-2",
  "generation": 2,
  "scopeKey": "obj_b|设备",
  "data": [{"value": "B-01", "label": "华北仓 · 设备套件"}],
  "missing": ["region"],
  "message": "ok",
  "fetchedAt": "2026-12-06T11:00:00+08:00",
  "agreedFields": ["status", "stageId", "fieldId", "requestId", "generation", "scopeKey", "data", "missing", "message", "fetchedAt"]
}
```

状态纪律：

- `missing_prerequisite`：`requiredPrereq`（默认 `region`，服务端按 schema 数据源补齐）任一为空 → 不查询远端、`data=null`、`missing` 列出缺失项，**不补默认值**。
- `no_data`：对象存在但筛选无命中 → `data=[]` 与明确状态，**不伪造成功**。
- `error`：未知对象 / 请求取消等。
- 代际栅栏在协调器与浏览器两侧同构实现：`generation` 小于当前代或 `scopeKey` 与当前作用域不一致的结果裁决为 `stale` 并丢弃；合法结果只更新选项，**永不写入草稿字段值**；草稿值不在新选项中时保留并标记 `draftUnmatched`。

## 编排语义要点

- **表达式**：支持数字/字符串/布尔/null 字面量、字段引用、`+ - * / %`、比较与 `&& || !`、三元 `?:`、`x in [...]`、括号；递归下降解析，缺失引用返回 `ErrMissingRef` 而非当 0/空串。
- **规则求值顺序**：计算规则按依赖拓扑序求值（环已在提案阶段拦截）；显隐/必填规则按 schema 顺序覆盖基础态（字段 `hidden` 为默认隐藏）；校验只针对“可见且必填且非计算”的字段。
- **跳转**：`jump` 规则按 `fromStep` 在“下一步”时裁决第一条命中项；命中则跳过默认顺序（如大额 `approval_level=L2` 从条件环节直达终审；初审驳回退回条件环节）。
- **影响传播**：以被改规则目标为种子，沿依赖边前向闭包，所有目标或引用落入闭包的显隐/必填/计算/跳转规则都进入清单，标注 `modify / keep / remove_rule / add / detach_source` 处置。
- **删除语义**：删除字段 = 移除字段 + 移除以它为目标或引用它的规则 + 剥离其它字段数据源中的前置/对象/筛选引用；历史答案是独立 append-only 存储，完全不受影响。

## 测试与自检

```sh
go test -count=1 ./...          # 30+ 用例：表达式、引擎、环路径、影响传播、提案恢复、历史保留、竞态栅栏、HTTP 端到端
go vet ./... && gofmt -l .      # 无告警、格式干净
```

另有 Playwright 冒烟脚本（仓库外 `/home/hj/tmp-uid5-0051/smoke.mjs`，34 项断言）覆盖：
初始 `missing_prerequisite`、全流程填写与计算、提交与历史、循环弹窗闭合路径、
内联改条件的四类传播与放弃恢复、删除字段影响弹窗与确认、删字段后历史标注、
乱序迟到事件流与草稿保留、控制台无错误。界面关键钩子均带 `data-testid`
（如 `impact-modal`、`cycle-path`、`impact-group-visibility|required|compute|jump`、
`confirm-change`、`discard-change`、`delete-field-<id>`、`stage-status`、`stage-event-log`、`history-list`）。

## 设计取舍

- Go 内核是唯一裁决权威：Web 端不复制规则引擎，所有状态变化经 `/api/evaluate` 与提案接口，便于被独立测试和未来接入其它客户端。
- 变更采用“暂存提案 + 影响报告 + 显式确认”两阶段，而不是直接改 schema；阻断类问题（环/非法引用）不创建提案，从根上保证已提交 schema 始终合法无环。
- 远端竞态用单调 `generation` + `scopeKey` 双因子栅栏，且把“选项数据”与“用户草稿值”严格分离，从机制上保证迟到结果无法覆盖未提交内容。
