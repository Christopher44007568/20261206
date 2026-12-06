# 跨字段矛盾检测器（uid5-0053）

一个可直接运行的本地原型：Go 标准库服务 + 原生 HTML/CSS/JavaScript 单页（无第三方 Go 依赖、前端无需构建）。
它比较**日期范围、数值依赖、选项组合、附件引用**四类跨字段约束，每条冲突都给出**双方来源**（字段 / 检测规则 / 附件登记库），
并完整实现：隐藏分区矛盾进入总览、人工确认按冲突隔离、忽略必填理由且可恢复、字段版本变化后受影响冲突重算、
检测任务取消后过期数据只进历史且以最近确认结论为准、取消对象可重复重新定位。

## 快速开始

```bash
go run .                 # 默认 http://127.0.0.1:18053/ （端口约定 180 + UID 53）
PORT=8090 go run .       # 也可用 PORT 环境变量或 -addr 覆盖
go build -o xfcd . && ./xfcd -addr 127.0.0.1:18053
```

打开 <http://127.0.0.1:18053/>。数据保存在内存中，重启服务恢复内置全量边界示例（13 条冲突）。

## 本地验证

```bash
go vet ./...
go test -count=1 ./...          # 领域引擎 + HTTP 契约测试（-race 亦可）
node --check web/app.js         # 前端语法检查
node tests/smoke.mjs            # 可选：Playwright 端到端 37 项行为断言
# 端到端需要 Playwright 与 Chromium；可用 CHROME_BIN=/path/to/chrome BASE=http://127.0.0.1:18053 node tests/smoke.mjs
```

`tests/smoke.mjs` 覆盖：13 条/四类计数/隐藏 4 条/双方来源、筛选与隐藏开关、人工确认隔离与“修复一组不清空其他确认”、
字段版本递增重算、取消任务的过期数据仅入历史与结论不被覆盖、重复取消后两个对象都能重新定位、
忽略理由必填与恢复、Go 边界端点加载不改变页面选择、全站无 JS 异常。

## 行为规则（与需求逐条对应）

- **四类检测**：`date-range`（起止严格颠倒，相等放行）、`date-window`（闭区间窗口，越界一天即冲突）、
  `number-compare`（`<=`/`>=` 约束，相等临界放行，支持 100.01、负值）、`number-sum`（求和对上限，恰好相等放行）、
  `option-combo`（`forbidden-pair` 精确命中、`require-together` 依赖非空）、`attachment-ref`
  （引用缺失、扩展名大小写不敏感、`.` 扩展名与 `image/*` MIME 通配、可执行类型拒绝）。
- **双方来源**：每条冲突输出 `sources:[A,B]`，包含来源类型（`field`/`rule`/`attachment`）、字段标签、所属分区、
  值（数值带单位、选项带 `标签(value)`、空值显示“（未填写）”）、字段版本标签；附件来源内嵌附件登记记录。
- **隐藏分区**：`section.hidden=true` 的“内部风控（隐藏分区）”同样参与检测，其 4 条冲突（每类各一）带 `hidden:true`
  与“隐藏分区”标记并计入 `summary.hidden`，始终出现在总览；定位时会高亮对应字段/卡片。
- **人工确认隔离**：确认/取消确认按稳定冲突 `key` 存于服务端 `state.confirmations`；修复任意一组（编辑字段使冲突消失并重算）
  都不会清除其他 key 的人工确认；冲突消失后其记录仍保留。
- **忽略可恢复**：忽略必须提交非空 `reason`（前端拦截 + 服务端 400 `忽略冲突必须填写理由`），记录写入 `state.ignores`
  并带时间；被忽略冲突移出主列表但在总览“已忽略”区与“已忽略 · 可恢复”页展示理由，`恢复` 后 `restored=true`
  （审计记录保留 `restoredAt`）且冲突重新进入总览。
- **字段版本变化重算**：编辑字段提交（change）或点击字段行“版本+1”都会令该字段 `version+1` 并立即用新文档重算；
  检测结果回显 `fieldVersions` 与文档指纹，受影响冲突按新值重新生成，未涉及 key 的人工状态保持不变。
- **取消与历史**：`POST /api/detect/jobs` 为异步任务（可带 `delayMs`）；`POST /jobs/{id}/cancel` 请求取消。
  取消后任务终态 `cancelled`、`stale:true`，其迟到结果保存在 `lateResult`（过期数据），**只进入检测历史**；
  `GET /api/detect/conclusion` 永远返回最近一次 `POST /jobs/{id}/confirm` 的结论（启动时预置种子结论 `J-0`），
  取消任务不会覆盖它。前端轮询任务状态，取消时提示“过期结果仅转入检测历史”。
- **重复动作与重新定位**：每次“开始检测”都创建新任务（重复点击互不影响）；历史中每个已取消任务都有
  “重新定位取消对象”按钮，按任务 `scope.locateKey/conflictKeys` 切回总览并滚动高亮冲突卡片；卡片“定位来源字段”
  则切到字段工作区、高亮并滚动到具体字段行（含隐藏分区）。
- **Go 测试端点生成边界数据且不改页面选择**：`GET /api/test/boundary-cases` 与
  `GET /api/test/boundary-data?case=...` 是无状态只读生成器（响应含 `generator:"go-test-endpoint"` 与固定 note），
  服务端不保存任何选择；前端载入用例只替换工作区文档并重算，保持当前 tab/筛选选择不变。

## HTTP 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | `{ok,service,engine:"xfcd-1.0.0",time}` |
| `GET /api/state` | `{confirmations:{key:记录}, ignores:{key:记录}}` 人工处置状态 |
| `GET /api/test/boundary-cases` | 6 个边界用例目录与各自 `expected` 计数/key |
| `GET /api/test/boundary-data?case=all-conflicts` | 生成边界文档（`document` 含 sections/attachments/rules）与 `expected`；用例：`all-conflicts`、`date-boundary`、`number-boundary`、`option-boundary`、`attachment-boundary`、`cancel-demo` |
| `POST /api/detect` | 同步检测； body `{document}` 或 `{caseId}`，返回 `Result`（conflicts/summary/fieldVersions/fingerprint/runId） |
| `POST /api/conflicts/ignore` | body `{key,reason,kind?,title?}`；reason 为空返回 `400 忽略冲突必须填写理由`，成功返回 `{state}` |
| `POST /api/conflicts/confirm` / `unconfirm` | 按 key 记录/取消人工确认，返回 `{state}` |
| `POST /api/conflicts/restore` | 恢复被忽略 key；无记录返回 `404 没有可恢复的忽略记录`，返回 `{state}` |
| `GET /api/detect/conclusion` | 最近确认结论 `{confirmedAt,jobId,result}`（种子为 `J-0`） |
| `GET /api/detect/jobs` | `{jobs:[...]}`（ newest-first ），含 status/stale/summary/scope/result/lateResult |
| `POST /api/detect/jobs` | 创建异步任务，body `{document|caseId,delayMs}`，返回 `201 {job}` |
| `GET /api/detect/jobs/{id}` | `{job}` |
| `POST /api/detect/jobs/{id}/cancel` | 请求取消运行中任务，返回 `{job}`；终态任务返回 `409` |
| `POST /api/detect/jobs/{id}/confirm` | 将已完成任务确认为最新结论，返回 `{conclusion,job}` |
| `GET /`、`/app.js`、`/style.css` | `go:embed` 嵌入的单页资源 |

冲突 `key` 稳定且可复算，例如：`date:r-date-range-order`、`number:r-num-share-sum`、
`option:r-opt-level-cycle:enterprise~monthly`、`option:r-opt-addon-policy:yes->`、
`attachment:r-att-license-missing:att-9002`、`date:r-hd-date-order`（隐藏）。
全量用例的权威期望：`total=13`、`byKind={date:3,number:4,option:3,attachment:3}`、`hidden=4`。

## 目录结构

```text
main.go                  入口：-addr / PORT，组装服务与嵌入资源
go.mod                   仅标准库依赖（module xfcd, go 1.22）
internal/model/          文档/字段/规则/冲突/来源/任务/结论 DTO 与常量
internal/fixture/        Go 测试端点的 6 套确定性边界数据与用例目录
internal/engine/         纯检测引擎：四类规则、双方来源、指纹、汇总（含表驱动测试）
internal/store/          并发安全状态：人工处置、任务生命周期、取消/迟到结果、确认结论
internal/httpserver/     路由、JSON、日志、静态资源（含 HTTP 契约测试）
web/embed.go             //go:embed index.html app.js style.css
web/index.html           总览 / 字段工作区 / 检测历史 / 已忽略 四个页面与理由弹窗
web/style.css            看板样式、四类配色、来源块、高亮与动效
web/app.js               状态、API、渲染、筛选、确认/忽略/恢复、任务轮询/取消/定位
tests/smoke.mjs          Playwright 端到端行为断言（37 项）
```

## 设计说明

- 引擎是纯函数：同一文档（含字段版本）永远产出同一组 key 与指纹；时间戳与 run 序号只影响 `detectedAt/runId`。
- 人工状态与检测结果解耦：确认/忽略按 key 保存在 store，重算后按 key 合并，因此“修复一组”不会清空其他人工确认。
- 任务的取消是协作式的：取消信号打断延迟等待，检测器仍会算出结果并作为 `lateResult` 归档；
  只有显式 `confirm` 才能更新 `conclusion`，保证“最近确认的结论为准”。
- 前端不依赖任何构建工具或外部 CDN，所有文案与钩子（`data-testid` / `data-key` / `data-act`）均可被自动化测试定位。
