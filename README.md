# 表单批量填充预演台（uid5-0056）

本地独立运行的「表单批环节 · 批量填充预演」演示：Go 标准库编写的数据服务 +
原生 HTML/CSS/JS 单页，**无第三方 Go 依赖、前端无需构建**。

## 快速开始

```bash
go run .                 # 默认 http://127.0.0.1:18056/
PORT=8090 go run .       # 自定义端口
go build -o batchfill . && ./batchfill
```

打开浏览器访问 `http://127.0.0.1:18056/`。页面首次加载已预置演示赋值
（所属部门=华东二区、跟进状态=已联系、负责人=李娜、优先级=高）并勾选全部 6 条记录，
直接点「生成预演」即可一次看到 **覆盖 2 · 跳过 2 · 冲突 1 · 依赖未决 1** 的完整矩阵。

## 本地测试

```bash
go vet ./...
go test -count=1 ./...          # 7 个测试，含 -race 可跑：go test -race ./...
node --check web/app.js
```

Go 测试覆盖：预演四类分类与原因、按业务编号匹配且字段顺序稳定、部分失败 + 单条/批量重试、
取消后存储零写入且旧会话 409、子集应用保留其他草稿、删除对象后暂存与换轮匹配计划、
依赖未决/占位数据强制阻断、HTTP 冒烟与静态资源。

## 需求对照

- **多共同字段赋值前预演**：`web/index.html` ① 字段卡支持勾选 6 个稳定共同字段
  （部门/跟进状态/负责人/优先级/渠道/备注，含下拉与文本、受保护字段标记）；
  ② 记录表勾选目标；点击「生成预演」后才计算，应用前不写库。
- **按记录展示覆盖/跳过/冲突原因**：`preview.go` 对每条记录产出 `class`
  （`overwrite`/`skip`/`conflict`/`dependency`）、逐字段 `changes`（原值→新值）
  与中文 `reasons`；界面每行显示彩色徽章、原因列表与字段变更 chips。
- **部分失败保留清单与成功项、只重试失败部分**：`batch.go` 对每条记录独立提交，
  逐条返回 `applied/skipped/failed`；成功项进入「完成项」，失败项留在预演清单并显示原因；
  支持每行「单独重试」与「重试全部失败」，重试复用服务端保存的预演赋值快照。
- **只应用部分记录时保留其他草稿**：每个预演行有包含勾选；未勾选/未提交行仍留在清单，
  字段赋值快照保存在 `PreviewSession`，可稍后继续应用。
- **失败项重试成功后从预演清单移除**：重试成功的行状态变为 `applied`，
  前端将其移出可操作清单并并入完成项；失败行保留重试入口。
- **取消批量操作恢复原值和选择**：`POST /api/batch/cancel` 作废预演会话并返回
  `RestoredSelection`（生成预演时的勾选）与 `RestoredValues`（原值快照）；
  前端恢复记录表勾选与字段草稿并重新拉取环节状态；取消后再应用返回 `409 preview_cancelled`。
- **Go 数据服务按相同业务编号匹配、字段稳定**：`store.go` 的 `DataService.UpsertRound`
  以 `BizNo`（业务编号）为主键匹配跨轮数据，`FieldKey` 与 `FieldOrder` 始终为
  `canonicalFields` 稳定顺序，匹配后只更新值；第二轮中 `BIZ-2026-0101/0102/0104`
  按同编号匹配，`BIZ-2026-0201/0202` 为新增。
- **删除原始对象后、新一轮进入前先暂存当前选择**：记录表每行有「删除原始对象」
  （软删除+移出当前轮）；「载入新一轮数据」会先把当前勾选与字段草稿写入 `SelectionStash`
  （`STASH-xxx`）再换轮载入；暂存条展示按业务编号核对的「可匹配 / 未匹配」清单
  （已删除对象或不在新轮的编号列为未匹配），「恢复选择与字段草稿」按 `BizNo` 还原勾选与赋值。
- **未解决依赖保持待处理、占位不是最终答案**：种子 `BIZ-2026-0104` 带未决依赖
  `DEP-AUDIT-88` 与占位字段 `auditNote=【占位】…`；环节状态为 `pending` 并列出原因，
  预演归为 `dependency` 且不可勾选；应用接口在服务端强制拒绝（即使带 `force`），
  错误码 `dependency_unresolved`；在记录行/预演行点「解决依赖」后，占位被真实结论替换、
  环节转为 `ready`，该记录才可填充。

## 推荐演练路径

1. 打开页面，确认环节徽章为「待处理 · 存在未解决依赖」，预演计数为 2/2/1/1。
2. 在「故障演练」选择 `BIZ-2026-0105`，点「注入一次故障」。
3. 在 `BIZ-2026-0103` 冲突行勾选「我已核对，确认覆盖」；`BIZ-2026-0104` 依赖行保持阻断。
4. 点「应用所选（5 条）」：0101/0103 写入成功，0102/0106 跳过，0105 因数据服务故障失败；
   清单、完成项与时间线均保留。
5. 点 0105 的「单独重试」（一次性故障已消耗）→ 成功并从清单移除。
6. 点「取消批量操作」（若已有成功项会二次确认）→ 清单清空、选择与字段恢复。
7. 点「重置演示」；删除 `BIZ-2026-0106`；点「载入新一轮数据」→ 自动暂存 5 条选择，
   新轮按业务编号匹配 3 条、未匹配 2 条；点「恢复选择与字段草稿」→ 对第二轮重新预演并应用。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/schema` | 稳定共同字段定义 |
| GET | `/api/stage` | 环节状态：轮次、pending 原因、记录、暂存、时间线、故障 |
| POST | `/api/preview` | `{bizNos, fields}` 生成预演会话与按记录结论 |
| POST | `/api/batch/apply` | `{previewId, items:[{rowId,bizNo,force}]}` 部分应用 |
| POST | `/api/batch/retry` | 同 apply，标记为重试（仅提交失败项即可） |
| POST | `/api/batch/cancel` | 作废会话并返回原始选择/原值快照 |
| POST | `/api/stage/stash` | 显式暂存当前选择 |
| POST | `/api/stage/next-round` | `{selection}` 先暂存再进入新一轮 |
| POST | `/api/stage/restore-stash` | `{commit?:bool}` 匹配计划；`commit:true` 记录恢复事件 |
| POST | `/api/stage/discard-stash` | 丢弃暂存 |
| POST | `/api/stage/delete-object` | 删除环节中的原始对象 |
| POST | `/api/stage/resolve-dependency` | 解决依赖并清除占位 |
| GET/POST | `/api/faults` | 故障注入查询/配置（`fail-once`/`persistent`/`clear`） |
| POST | `/api/reset` | 恢复种子数据并清空会话 |

## 代码结构

- `main.go`：入口、`//go:embed web` 内嵌静态资源、端口（`PORT`，默认 18056）。
- `handler.go`：HTTP 路由与 JSON 编解码、统一错误码。
- `model.go` / `schema.go`：领域类型与稳定字段定义、取值校验。
- `store.go`：Go 数据服务（BizNo 匹配 upsert、墓碑删除、依赖解决、故障注入、按编号写入）。
- `seed.go`：第一轮 6 条场景数据与第二轮匹配/新增数据、默认演示赋值。
- `preview.go` / `preview_api.go`：分类引擎与预演会话。
- `batch.go`：逐条应用/重试、服务端冲突与依赖守卫、取消恢复快照。
- `stage_ops.go`：暂存、换轮、恢复计划、删除、依赖、故障。
- `*_test.go`：上述行为的 Go 测试与 HTTP 冒烟。
- `web/`：`index.html`、`style.css`、`app.js`、`favicon.svg`（原生 JS，无构建）。
