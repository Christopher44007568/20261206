# Fieldwork · 重复字段组编排器

一个可运行的全栈演示：React + TypeScript 负责重复字段组编排，Go 标准库提供顺序接口桩与批量去重接口。

![界面预览](docs/preview.png)

## 运行

环境：Node.js 20+、Go 1.23+。

```bash
cd web
npm install
npm run build
cd ..
go run ./cmd/server
```

打开 `http://localhost:8080`。可用 `PORT=8090 go run ./cmd/server` 更换端口。

前后端分离开发：

```bash
go run ./cmd/server          # 终端 1
cd web && npm run dev        # 终端 2，Vite 将 /api 代理到 8080
```

## 已验证行为

- **稳定 ID 与独立校验**：每个分组拥有 `grp_*` 稳定 ID，校验结果按 ID 保存，重排后仍绑定原分组。
- **复制**：插入到源分组之后，生成全新稳定 ID，字段重置为默认值，焦点进入副本首字段。
- **移动 / 拖拽重排**：焦点跟随被移动分组；工具栏提供撤销重排。
- **撤销重排**：恢复组顺序、焦点目标以及各分组校验快照。
- **隐藏组摘要**：隐藏只收起编辑区，不排除校验；提交摘要标注“隐藏组”，可定位并展开。
- **删除快照**：删除前保存字段、位置、隐藏状态和校验结果，工具栏与 Toast 均可撤销删除。
- **源对象只读**：删除源对象后历史事件锁定为只读；当前分组的编辑、复制、重排和提交继续可用。
- **顺序接口桩**：`GET /api/stub/records/next` 按调用先后返回记录；前端调用不会切换记录浏览页。
- **批量去重**：Go 端按业务 ID 去重，前端再次以业务 ID 合并，同一业务记录不会生成两份分组。

## 测试

```bash
go test ./...
cd web
npm test
npm run build
npx playwright install chromium   # 首次运行端到端测试
npm run test:e2e
```

单元测试覆盖稳定 ID、复制默认值、重排校验重绑、隐藏组摘要、删除快照、撤销重排和批量去重。端到端测试覆盖真实 DOM 焦点、提交摘要、只读历史和 Go 接口调用顺序。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/stub/records/next` | 按调用顺序返回下一条业务记录 |
| `POST` | `/api/stub/batch` | 处理下 N 条，按 `businessId` 去重 |
| `POST` | `/api/repeating-groups/batch` | 批量接口别名 |
| `POST` | `/api/stub/reset` | 重置调用顺序 |

批量请求示例：

```json
{
  "existingBusinessIds": ["BIZ-2401"],
  "limit": 4
}
```

## 目录

```text
cmd/server/             Go 服务入口与静态资源托管
internal/api/           顺序接口桩、HTTP API、Go 测试
web/src/studio/         表单状态编排与焦点管理
web/src/domain/         稳定 ID、校验、快照、批量去重
web/src/components/     分组卡片、摘要、历史、接口桩面板
web/e2e/                Playwright 行为验收
```
