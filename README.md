# 可访问分页结果摘要器（Accessible Pagination Summary）

一个零第三方运行时依赖的 **Go 本地服务 + 原生 ES Module 前端** 演示：为屏幕阅读器把
**当前页码、筛选命中数、已选数量、当前焦点记录** 合并成一句稳定摘要；页面大小或筛选
改变后只播报最终结果；翻页失败与空结果严格区分；快速连续筛选不会让旧摘要后到；多个
入口并行时，已卸载入口迟到的结果只进审计；界面后台写回只有在服务端真实落盘（文件
`fsync` + 原子改名 + 目录 `fsync`）并返回回执后才显示“完成”。

## 需求覆盖对照

| 需求 | 实现位置 | 验证 |
| --- | --- | --- |
| 合并页码 / 命中数 / 已选数 / 焦点记录 | `web/js/summary-text.js` 的 `buildSummary`；`web/index.html` 的 `#summary-live`（`role=status`, `aria-live=polite`） | `tests/summary-text.test.js`；`tests/e2e-browser.mjs` 首屏断言 |
| 页大小 / 筛选改变后只播报最终结果 | `web/js/session.js`：输入类变更 240ms 防抖合并，稳定后才发请求；每次意图递增 epoch | `tests/session.test.js` “快速连续筛选”；E2E 连续筛选 |
| 翻页失败与空结果必须区分 | 失败走 `buildErrorSummary` + `role=alert` 区域（assertive）；空结果走 `buildEmptySummary` + polite 区域与独立空状态面板 | `summary-text.test.js`；E2E 空结果/故障两组断言 |
| Go 服务返回可重复核对样例、不混用旧结果 | `internal/dataset` 固定 153 条（无随机/无当前时间），返回整组命中 SHA-256 `fingerprint`；前端 epoch 丢弃旧响应 | `internal/dataset/dataset_test.go`；`scripts/repro-check.sh`；`go test ./...` |
| 列表数据保存在本地 | 样例数据由 Go 本地生成并随二进制 embed 前端；写回/审计写入本地 `DATA_DIR`（默认 `./data`） | `internal/server/server_test.go`；E2E 直接读盘核对 |
| 翻页失败保留原页状态 | `PaginationSession._handleFailure` 只写错误视图，不改 `page/items/total/focus/selected` | `session.test.js` 失败保页；E2E 断言首行仍为 `REC-0001`、页码仍为第 1 页 |
| 空结果单独说明 | 独立“空结果：…”文案、`data-state="empty"` 卡片与空状态面板，且清空 alert 区域 | E2E 空结果 5 项断言 |
| 快速连续筛选旧摘要不能后到 | epoch 世代守卫：非最新世代响应只记 `stale-result-superseded` 审计，不提交、不播报 | `session.test.js` “旧世代响应晚到” |
| 不同入口并行；卸载后到达结果只记审计 | 多个 `PaginationSession` 实例（主入口 + 测试台第二入口）共享 `AuditLog`；`dispose()` 后在途结果写 `late-result-after-unmount` | `session.test.js` 并行入口；E2E 核对本页与 `data/audit.jsonl` |
| 写回后只有真实落盘才能显示完成 | `internal/store/disk.go` 临时文件→`Sync`→原子 `Rename`→目录 `Sync`；`WritebackManager` 仅在 `persisted===true && fsynced===true` 回执后进入 `persisted` | `internal/store/disk_test.go`、`internal/server/server_test.go`、`tests/writeback.test.js`、E2E 故障/成功+读盘 |

## 目录结构

```text
main.go                         Go 入口：端口选择、DATA_DIR、//go:embed web
go.mod                          模块 apsummary，仅标准库
internal/dataset/dataset.go     确定性 153 条样例、过滤、分页、SHA-256 指纹
internal/store/disk.go          原子写 + fsync（文件与目录）、JSONL 审计追加
internal/server/server.go       路由、/api/records（故障/延迟注入）、静态资源
internal/server/persist.go      /api/writeback、/api/audit、/api/debug/reset
internal/**/*_test.go           Go 单元与 HTTP 回归测试（12 个测试函数）
web/index.html                  摘要器界面、双 live 区域、写回面板、韧性测试台
web/styles.css                  响应式、焦点可见、深浅色、reduced-motion
web/js/summary-text.js          纯文案合并器（ok / empty / error 三态）
web/js/audit.js                 审计事件总线（可挂服务端 sink）
web/js/api-client.js            fetch 客户端与 ApiError 归一
web/js/announcer.js             ARIA live 区域写入器
web/js/session.js               分页会话状态机：防抖、epoch、保页、卸载审计
web/js/writeback.js             写回协调器：回执门控、防抖、重试
web/js/app.js                   DOM 编排、表格键盘交互、测试台接线
tests/*.test.js                 Node 内置测试（27 个用例，零依赖）
tests/e2e-browser.mjs           Playwright 真实 Chromium E2E（33 项断言）
scripts/repro-check.sh          样例可重复核对脚本
Makefile                        test / run / e2e / repro 入口
```

## 快速运行

```bash
# 不需要 npm install，前端由 Go embed 直接提供
go run .
# 打开 http://localhost:18059
# 端口被占用时自动尝试 18060–18099；也可用 PORT=19090 或 ADDR=:19090
# 本地落盘目录可用 DATA_DIR=/path/to/data 覆盖（默认 ./data）
```

一键演示路径（页面底部“韧性测试台”）：

1. 首屏即听到/看到合并摘要：`第 1 页，共 16 页…筛选命中 153 条…已选 0 项…当前焦点记录《…》（REC-0001）`。
2. 关键词输入 `可访问性`：停顿后摘要变为“筛选命中 8 条”；输入 `zzz-no-such`：出现独立“空结果”说明。
3. 勾选两行：防抖后摘要合并为“已选 2 项”；行可点击或用 `↑/↓/Home/End/Enter/Space` 操作。
4. 勾选“下一次分页请求注入翻页失败”后点“下一页”：alert 区播报“翻页失败…无法加载第 2 页…已保留在第 1 页”，列表仍是 `REC-0001`；点“重试当前页”恢复到第 2 页（首行 `REC-0011`）。
5. 在“后台数据写回”勾选“下一次写回注入落盘故障”后点“立即写回”：状态为失败且无回执；再次点击：显示“已完成：数据已真实落盘…”并展示 sha256 回执，可在 `data/writeback.json` 核对。
6. “第二入口（并行）”选择 1200ms 延迟，点“挂载第二入口并加载”后立即“卸载第二入口”：第二入口直播区保持空白，本页审计与服务端 `data/audit.jsonl` 出现 `late-result-after-unmount / entry-bench`。

## 测试与核对

```bash
make test          # = make test-go + make test-js
go test ./...      # 数据集确定性、落盘 fsync、HTTP 信封/故障/审计/静态类型
npm test           # node --test tests/*.test.js，27 个用例
npm run check:js   # 全部前端 JS 与测试文件 node --check
make repro         # 启动服务并核对重复请求指纹一致、固定计数、空与故障
npm run e2e        # Playwright + Chromium 真实浏览器 33 项断言（自动 go build 与临时 DATA_DIR）
```

E2E 脚本优先使用本机 `playwright`；若项目未安装该依赖，会回退到
`/home/hj/pwtest/node_modules/playwright` 与
`/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`，
也可用 `PLAYWRIGHT_CHROMIUM=/path/to/chrome` 与 `E2E_PORT=18071` 覆盖。

固定样例计数（可重复核对）：全量 **153** 条、每页 10 条共 **16** 页（末页 3 条）；
分类“研究报告” **39** 条；关键词“可访问性” **8** 条（`REC-0004/0024/0044/0064/0084/0104/0124/0144`）；
关键词“报告” **39** 条；不存在关键词 **0** 条。首条固定为
`REC-0001《边缘计算研究报告（第01期）》/ 研究报告 / 林岚 / 已发布 / 2026-11-08`。

## HTTP API

所有 JSON 响应带 `Cache-Control: no-store` 与 `schemaVersion: aps-summary.v1`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查、样例版本、记录数、数据目录 |
| `GET /api/records` | 参数 `page`（默认 1）、`pageSize`（默认 10，上限 100）、`q`、`category`；返回 `echo/page/pageSize/total/totalPages/fingerprint/items` |
| `GET /api/records?fault=page-error` | 注入 500 `PAGE_FETCH_FAILED`（测试翻页失败） |
| `GET /api/records?failPage=N` | 仅第 N 页返回 500 |
| `GET /api/records?delayMs=1200` | 服务端延迟响应（制造乱序/卸载迟到），上限 10000ms |
| `POST /api/writeback` | 持久化写回快照到 `data/writeback.json`（原子替换 + fsync），返回 `persisted/fsynced/sha256/bytes/path` 回执；`?fault=writeback-error` 注入失败 |
| `GET /api/writeback` | 读取最近一次落盘快照 |
| `POST /api/audit` | 体为 `{event}` 或 `{events:[...]}`，逐条追加 `data/audit.jsonl` 并 fsync |
| `GET /api/audit?limit=100` | 按写入顺序返回审计事件 |
| `POST /api/debug/reset` | 删除 `writeback.json` 与 `audit.jsonl`（仅本地反复核对） |

## 摘要状态机与时序不变量

- **意图与防抖**：`setQuery/setCategory/setPageSize` 更新意图并把页码重置为 1，经
  240ms 防抖合并；`goToPage/nextPage/prevPage/retry/start` 立即进入最新世代。
- **请求世代（epoch）**：每次发起请求 `epoch += 1` 并捕获当时参数。响应回来时：
  - 会话已 `dispose()` → 只写 `late-result-after-unmount` 审计后返回；
  - `epoch !== currentEpoch` → 旧结果丢弃，写 `stale-result-superseded` 审计；
  - 最新世代且失败 → 进入 `error`，保留上次成功的页码/列表/命中/焦点/选择，播报失败摘要；
  - 最新世代且成功 → 提交状态；`total===0` 走 `empty` 文案，否则走合并摘要；焦点若不在
    当前页则落到本页第一条。
- **播报门控**：只有最新世代结算时才调用播报器；选择/焦点变化经 220ms 防抖后最多
  合并播报一次。DOM 播报器把正常/空结果写入 `#summary-live`（polite），把失败写入
  `#alert-live`（assertive），并清空另一区域，避免语义重叠。
- **卸载语义**：`dispose()` 清除防抖/刷新定时器、记录 `summarizer-unmounted`、清空订阅；
  此后任何在途结果都不能再改状态或触发播报，唯一副作用是审计。
- **落盘完成门控**：写回管理器在收到 HTTP 响应后还要求 `persisted===true` 且
  `fsynced===true`（Go 端在文件与目录两次 fsync 完成后才这样回包），否则一律错误态；
  失败可 `retry()` 用最近快照重发。

## 可访问性要点

- 摘要直播区使用 `role="status"` + `aria-live="polite"` + `aria-atomic="true"`；
  失败区使用 `role="alert"`；视觉摘要卡本身不是 live 区域，避免重复朗读。
- 跳转链接、可见焦点环（`focus-visible`）、语义化表格与 `<th scope>`、复选框
  `aria-label`、行 `aria-current`、`aria-busy` 加载态、`prefers-reduced-motion` 与
  深色模式均已覆盖。
- 表格行可聚焦并支持 `↑/↓/Home/End` 移动焦点、`Enter/Space` 切换选择；勾选时只做
  局部状态同步，不重建行 DOM，避免焦点丢失。

## 技术约束

- Go 部分仅使用标准库（`net/http`、`embed`、`crypto/sha256`、`os` 等），无第三方依赖。
- 前端为原生 ES Module，无构建步骤、无运行时 npm 依赖；Node 测试只使用 `node:test`
  与 `node:assert`。Playwright 仅用于可选的本地 E2E，不影响 `npm test`。
