# 依赖图驱动的多步骤表单（Go 样例接口 + 浏览器草稿）

## 运行

```bash
go build -o wfdeps-server .
PORT=8471 ./wfdeps-server   # 端口被占用时用 PORT 环境变量切换
# 打开 http://localhost:8471
```

## 功能对照

- **依赖图**：`web/js/schema.js` 中 `GRAPH_EDGES` 声明字段 / 附件 / 阶段结论各自影响哪些步骤，
  构建后持久化在 `localStorage`（`wfdeps.graph.v1`），侧栏实时展示。
- **精细失效**：修改前置值时仅 `affectedSteps()` 命中的步骤失效；未关联步骤的输入、附件、备注全部保留。
- **可恢复区**：步骤失效时已填内容快照进入 `state.recovery`；前置条件重新满足后可一键恢复，
  恢复后执行客户端校验 + `POST /api/validate` 服务端复核。
- **附件替换语义**：取消文件选择（对话框取消）保留旧附件与备注，不触发任何失效；
  确认替换才传播失效，备注保留在附件槽位。
- **草稿持久化**：全部表单状态在 `localStorage`（`wfdeps.state.v1`），刷新页面不丢。
- **批量处理**：面板每 5s 后台轮询 `/api/records`，重渲染前捕获焦点、渲染后恢复；
  勾选与城市选择草稿均持久化。批量提交 `POST /api/batch` 失败自动重试（指数退避），
  逐条记录展示失败原因。
- **跨步骤字段依赖**：步骤2「城市」与批量行「城市」的选项由 Go 接口
  `GET /api/options?region=...` 提供；接口对每个区域前 2 次请求返回 503，用于演示前端重试与异常原因提示。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/options?region=华东` | 跨步骤依赖选项（前 2 次 503 模拟抖动） |
| GET | `/api/records` | 批量面板记录列表 |
| POST | `/api/batch` | 批量处理（首次 502 模拟上游故障；逐条返回失败原因） |
| POST | `/api/validate` | 步骤恢复后的服务端复核 |

## 测试

```bash
node /tmp/wftest/graph.test.mjs   # 依赖图逻辑测试（11 项）
go vet ./... && go build ./...
```
