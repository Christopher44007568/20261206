# 批量编辑事务控制（Batch Edit Transaction）

本地独立运行的「批量操作事务回滚」联调演示：**Go 标准库后端进程**承担事务控制、
逐项校验预演、原子提交与回滚，输出结构固定的约定字段（统一 Envelope + 稳定机器码），
支持在 5 个联调场景间切换；前端为内嵌的原生 HTML/CSS/JS 单页（无需构建、无第三方依赖），
把**选择 → 逐项校验/预演 → 部分失败修正 → 原子提交 → 取消恢复**呈现为同一个事务流程。

## 需求对照

| 需求条款 | 实现位置与行为 |
| --- | --- |
| 选择、逐项校验、部分失败、最终提交显示为同一流程 | 每个批量操作生成唯一 `task_id`；`web/app.js` 顶部五步 stepper 与右侧「事务流程视图」由同一份 `flow_view.steps` + 时间线渲染，任务号全程不变 |
| Go 后端承担「批量操作事务回滚」本地联调，输出约定字段，可切换场景 | `main.go`/`handler.go` 为 Go 标准库 HTTP 进程；所有回包统一 `Envelope`；`GET /api/convention` 输出字段与机器码字典；`GET /api/sample/batch-flow` 为结构固定样例；通过页面下拉、`POST /api/scenario` 或 `BATCH_TX_SCENARIO` 环境变量切换 5 个场景 |
| 任一失败不得留下部分结果 | `txapply.go` 的 `applyAtomic`：先做存在性 + 乐观版本预检，再顺序应用并写逆操作日志；提交点故障按逆序整体回滚，版本冲突在写入前拦截。测试断言回滚后字段、版本、批次历史均无变化 |
| 修正失败项后继续，不从头再做 | 部分失败时事务进入 `awaiting_fix`，报告只保留失败项；修正走同一 `task_id` 的 `/drafts`、`/validate`；`FixedThisRound` 标记本轮修好的项 |
| 先校验全部目标并预演结果，部分失败只保留失败项 | `validate.go` 的 `RunValidation` 对全部目标逐项校验，产出逐字段 `changes: {field,label,from,to}` 预演；修正清单 `renderFixPanel` 只渲染 `valid=false` 的项 |
| 重复提交不能生成两批结果 | 三重保证：任务状态机（`committed` 后重复提交返回原批次 `duplicate=true`）、`Idempotency-Key`/`idem_key` 幂等表、Store 互斥锁串行化；并发 8 次提交测试只产生 1 个批次 |
| 取消事务恢复原选择和原记录值 | 建任务时固化 `original_selection`、`original_values`、`original_versions` 快照；`POST .../cancel` 返回 `restored_selection/restored_values/restored_versions` 并清空暂存；前端按快照恢复勾选 |
| 导入/重放旧数据重跑前生成新任务号并核对版本 | `legacy.go`：`/api/batch/import` 与 `/api/batch/replay` 一律 `CreateTask` 生成 `TASK-<日期>-<序号>`，旧 `task_no` 仅记入 `old_task_no`；校验 `schema_version`（拒绝 0.x）并逐条核对记录 `version`，冲突项进入同一事务修正/`rebase` |
| 同步两个视图时，暂存内容记录所属对象 | 表格视图与流程视图共用 `ViewModels`；每条暂存 `StashEntry` 必带 `owner_type=record` 与 `owner_id=业务编号`；`/api/stage/sync-views` 缺少所属对象返回 `400 OWNER_REQUIRED` |

## 快速开始

```bash
go run .                 # 默认 http://127.0.0.1:18046/
PORT=19046 go run .      # 自定义端口
BATCH_TX_SCENARIO=commit-rollback go run .   # 启动即进入提交回滚场景
go build -o batchtx . && ./batchtx
```

打开 `http://127.0.0.1:18046/`：页面默认勾选全部 6 条客户记录；点「填入演示修改」
会按当前场景预置修改并自动完成一次全量校验。

## 本地测试

```bash
go vet ./...
go test -count=1 ./...          # 15 个测试：事务主流程、幂等/并发、回滚、版本冲突、
                                 # 取消恢复、旧数据导入重放、暂存归属与双视图同步、HTTP 端到端
go test -race -count=1 ./...    # 竞态检测
node --check web/app.js          # 前端脚本语法检查
```

浏览器级冒烟（可选，需要本机 Playwright/Chromium）覆盖了真实点击路径：
部分失败 4 项 → 逐项修正 → 重新校验 → 提交 → 同键重复演练；
提交故障 → 红色回滚横幅 → 同事务重试成功；版本冲突 → 刷新版本 → 再提交；
取消模态 → 恢复 6 条选择。
## 约定字段（Envelope）

所有接口（含错误）都返回同一结构，联调方只依赖稳定 `code` 分支，不要解析 `message`：

```json
{
  "ok": true,
  "code": "OK",
  "message": "ok",
  "protocol": "batch-tx/1.0",
  "schema_version": "1.0.0",
  "trace_id": "TR-20261206-110958.283291-96065",
  "task_id": "TASK-20261206-0001",
  "batch_id": "BATCH-20261206-0001",
  "timestamp": "2026-12-06T03:09:58Z",
  "data": { }
}
```

稳定机器码：`OK`、`VALIDATION_FAILED`（校验完成但有失败项，HTTP 200）、
`BAD_REQUEST`、`INVALID_JSON`、`OWNER_REQUIRED`、`UNSUPPORTED_SCHEMA_VERSION`、
`NOT_FOUND`、`TASK_NOT_FOUND`、`RECORD_NOT_FOUND`、`UNKNOWN_SCENARIO`、
`INVALID_PHASE`、`TASK_CANCELLED`、`TASK_ALREADY_COMMITTED`、
`COMMIT_IN_PROGRESS`、`VERSION_CONFLICT`、`BATCH_COMMIT_ROLLED_BACK`、
`IDEMPOTENCY_CONFLICT`、`INTERNAL`。

任务阶段流：`selecting → awaiting_fix ⇄ selecting（修正改草稿后需重新校验）
→ ready → committing → committed`；提交失败回到 `commit_failed`（可继续原事务）；
取消进入终态 `cancelled`。

## 可切换场景

| key | 名称 | 行为 |
| --- | --- | --- |
| `standard` | 标准全流程 | 演示修改全部合法，一次校验通过、原子提交成功 |
| `partial-failure` | 部分失败修正 | 预置 4 个失败：非法枚举 `P9`、停用负责人 `u-zhou`、138 字超长备注、已关闭记录非法回退；修正后继续同一任务 |
| `commit-rollback` | 提交故障回滚 | 首次提交在写入点注入一次性存储故障，逆序回滚全部写入；故障消耗后同一任务重试成功 |
| `version-conflict` | 版本冲突 | 提交前模拟另一视图把 `CUST-1003` 版本 v5→v6；乐观锁核对失败整批回滚，`rebase` 后重新校验提交 |
| `legacy-replay` | 旧数据导入重放 | 提供旧批次样例与服务端归档；导入/重放生成新任务号并核对版本 |

切换场景会重置种子数据与全部事务/批次（`POST /api/scenario {"scenario":"..."}`），
也可用 `POST /api/faults` 手工设置 `commit_fail_once` / `commit_fail_persistent` /
`version_bump_on_commit`，或 `POST /api/records/{bizNo}/bump-version` 模拟并发改动。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查与协议版本 |
| GET | `/api/convention` | 约定字段、机器码、阶段、接口字典 |
| GET | `/api/sample/batch-flow` | 结构固定的完整流程样例回包（联调契约核对） |
| GET | `/api/sample/demo-edits` | `all_valid` / `mixed` 两套预置演示修改 |
| GET | `/api/sample/legacy?conflict=0|1` | 旧版批量环节导出样例（可造版本过期） |
| GET | `/api/scenarios` / POST `/api/scenario` | 场景列表 / 切换场景 |
| GET | `/api/stage` | 场景、故障配置、字段定义、记录（含版本） |
| POST | `/api/faults` | 注入/清除故障 |
| POST | `/api/reset` | 重置当前场景 |
| POST | `/api/records/{bizNo}/bump-version` | 模拟并发版本推进 |
| POST | `/api/batch/tasks` | 创建事务（生成新任务号 + 原选择/原值/版本快照） |
| GET | `/api/batch/tasks/{id}` | 读取事务完整状态 |
| POST | `/api/batch/tasks/{id}/selection` | 更新选择目标 |
| POST | `/api/batch/tasks/{id}/drafts` | 提交暂存修改（带 `view`，按对象归属入暂存区） |
| POST | `/api/batch/tasks/{id}/validate` | 全量逐项校验 + 预演 |
| POST | `/api/batch/tasks/{id}/rebase` | 刷新某目标基线版本 |
| POST | `/api/batch/tasks/{id}/commit` | 原子提交（支持 `idem_key` 或 `Idempotency-Key` 头） |
| POST | `/api/batch/tasks/{id}/cancel` | 取消并返回恢复快照 |
| POST | `/api/batch/import` | 导入旧数据（新任务号 + 版本核对） |
| POST | `/api/batch/replay` | 重放服务端归档旧批次 `{old_task_no}` |
| GET | `/api/batch/history` | 已生成批次历史（验证只有一批） |
| GET | `/api/stage/views?task_id=` | 表格/流程两个视图的同步模型 |
| POST | `/api/stage/sync-views` | 任一视图上报暂存并返回双视图模型（强制 `owner_id`） |

## 命令行联调示例

```bash
# 1. 建事务并勾选 6 条
TASK=$(curl -s -X POST localhost:18046/api/batch/tasks \
  -H 'Content-Type: application/json' \
  -d '{"selection":["CUST-1001","CUST-1002","CUST-1003","CUST-1004","CUST-1005","CUST-1006"]}' \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["data"]["task"]["task_id"])')

# 2. 写入含失败项的暂存，然后全量校验（返回 code=VALIDATION_FAILED，invalid_count=4）
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/drafts -H 'Content-Type: application/json' -d '{
  "view":"table","entries":[
    {"owner_id":"CUST-1001","changes":{"priority":"P9"}},
    {"owner_id":"CUST-1002","changes":{"owner":"u-zhou"}},
    {"owner_id":"CUST-1003","changes":{"note":"这是一条超过一百二十字的联调备注，用于触发 too_long 校验：XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"}},
    {"owner_id":"CUST-1005","changes":{"status":"active"}}]}'
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/validate

# 3. 只修正失败项，重新校验 -> all_valid=true（任务号不变）
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/drafts -H 'Content-Type: application/json' -d '{
  "entries":[
    {"owner_id":"CUST-1001","changes":{"priority":"P0"}},
    {"owner_id":"CUST-1002","changes":{"owner":"u-lina"}},
    {"owner_id":"CUST-1003","changes":{"note":"备注已修正"}},
    {"owner_id":"CUST-1005","changes":{"status":"closed"}}]}'
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/validate

# 4. 提交；重复同样的幂等键只返回同一批次
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/commit -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-key-1' -d '{"idem_key":"demo-key-1"}'
curl -s -X POST localhost:18046/api/batch/tasks/$TASK/commit -H 'Idempotency-Key: demo-key-1' -d '{}'
curl -s localhost:18046/api/batch/history

# 5. 切换回滚场景体验整批回滚
curl -s -X POST localhost:18046/api/scenario -H 'Content-Type: application/json' -d '{"scenario":"commit-rollback"}'
```

## 代码结构

- `main.go`：入口、`//go:embed web`、端口与初始场景环境变量。
- `model.go`：约定 Envelope、机器码、阶段常量与全部领域类型。
- `schema.go`：稳定可编辑字段定义、枚举/负责人/状态中文映射。
- `scenario.go`：5 个场景、6 条种子记录、演示修改与旧数据样例/归档。
- `store.go`：进程内数据服务（记录、事务、暂存、批次、幂等表、ID 生成、快照）。
- `validate.go`：全量逐项校验与字段级预演。
- `txapply.go`：单事务原子应用、逆操作回滚、故障/版本注入。
- `flow.go`：建事务、选择、暂存、校验、rebase、提交幂等、取消恢复。
- `legacy.go`：旧数据导入/重放（新任务号 + schema/版本核对）与语义化版本比较。
- `views.go`：表格/流程双视图同步模型与步骤状态推导。
- `handler.go`：路由、JSON 编解码、统一错误信封、访问日志。
- `*_test.go`：15 个服务级与 HTTP 端到端测试（含 `-race` 可跑）。
- `web/`：`index.html`、`style.css`、`app.js`、`favicon.svg`（原生 JS，无构建）。

## 设计说明

- **校验与提交分离**：`validate` 只计算并预演，绝不写业务库；提交前服务端再次要求
  报告 `all_valid && !stale`，并在事务内重做存在性与乐观版本核对。
- **原子性而非逐条提交**：与“部分成功”模式不同，本任务要求“任一失败不得留下部分结果”，
  因此提交是单事务全量成败；部分失败只发生在**校验阶段**，失败项进入修正队列。
- **幂等三层**：客户端稳定幂等键、服务端幂等表缓存成功批次、任务终态守卫；
  失败回滚不占用成功幂等结果，修正后可用新键重试同一任务。
- **归属可追溯**：暂存区以 `task_id + owner_id` 唯一归属，两个视图看到的是同一份状态；
  旧数据重跑保留 `old_task_no` 溯源但绝不复用旧任务号。
