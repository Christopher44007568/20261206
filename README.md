# 响应式字段顺序编辑器

可配置表单字段在 **桌面 / 平板 / 手机** 三种设备下的顺序与分组的编辑器。
前端为零构建原生 ES Module，后端为本地 Go API（每个接口带可配置的模拟延迟）。

## 运行

```bash
cd server
go run .            # 默认 :8080，可用 PORT=8093 go run . 改端口
```

打开 `http://localhost:8080/` 即可使用。

## 测试

```bash
# 1. Go 接口测试（httptest，无需启动服务）
cd server && go test ./...

# 2. 前端纯逻辑 + 极简 DOM shim 无头冒烟测试（18 项）
node test/smoke.mjs

# 3. 真实 Chromium 端到端测试（需要先启动 Go 服务，19 项断言）
PORT=8093 go run ./server &   # 或已构建的二进制
BASE_URL=http://localhost:8093 node test/e2e.mjs
```

## 需求与实现对照

| 需求 | 实现位置 |
| --- | --- |
| 桌面/平板/手机下字段顺序与分组可配置 | `web/layout.js` 纯函数变换；`server/types.go` 三套种子布局 |
| DOM 顺序与键盘 Tab 顺序一致 | `web/render.js` 按布局顺序物理挂载字段节点，不使用 CSS 重排；E2E 实测 Tab 序列等于视觉序列 |
| 切换设备预览未保存修改必须保留 | `web/state.js` 中每设备独立 `drafts`，切换只改 `activeDevice` |
| 切换设备只改目标布局，不覆盖其他设备 | 前端按设备草稿隔离；后端 `PUT /api/layout` 只替换请求设备，Go 测试断言其他设备不变 |
| 隐藏字段的值与错误进入可恢复状态 | 值/错误以 field id 为键存在布局之外（`state.values/errors`），隐藏仅移入 `hiddenIds`；可恢复区展示保留的值与错误，可一键还原 |
| Go 本地 API 返回延迟结果供页面比较 | 所有接口 `time.Sleep` 后返回，信封含 `latencyMs` 且响应头含 `X-Response-Ms`；侧栏展示字段级 diff |
| 保存失败恢复原顺序和焦点 | 500/网络失败时 `state.rollback()` 恢复服务器快照，`data-focus-key` 机制把焦点还给原控件 |
| 后台合并不能挤掉正在编辑的内容 | 乐观锁 `rev`：过期保存返回 409 并携带新文档；`adoptRemoteDoc` 只更新干净设备，脏设备草稿原样保留 |

## 数据模型

```jsonc
{
  "rev": 3,                         // 乐观锁版本，每次保存/后台变更递增
  "devices": {
    "desktop": {
      "device": "desktop",
      "groups": [
        { "id": "g-identity", "title": "身份信息",
          "fieldIds": ["fullName", "email", "phone", "company"] }
      ],
      "hiddenIds": []              // 隐藏字段：从 DOM 移除，值/错误仍可恢复
    }
  }
}
```

不变量：每个字段在每个设备布局中恰好出现一次（在某个分组或 `hiddenIds` 中），
服务端 `validateLayout` 与前端冒烟测试都会校验。

## API 一览

所有响应使用统一信封 `{ version, ok, error?, latencyMs, data }`，
`?delay=毫秒` 可控制模拟延迟（默认 350ms，上限 5000ms）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/fields` | 字段目录（类型、必填等元数据） |
| GET | `/api/layout` | 获取带 `rev` 的完整三设备布局 |
| PUT | `/api/layout` | 保存单个设备布局；body 含 `device/rev/layout`，`?fail=1` 模拟 500，rev 过期返回 409 并携带最新文档 |
| POST | `/api/simulate-remote?device=mobile` | 模拟后台用户改了目标设备布局并推高 rev |
| POST | `/api/reset` | 测试用：重置为种子文档 |

保存失败的两种语义：

- **500 / 网络错误**：文档未持久化，前端回滚到服务器快照顺序并恢复焦点。
- **409 冲突**：后台已产生新版本，前端 rebase 服务器基线，但当前设备的脏草稿
  原样保留（后台合并不挤掉正在编辑的内容），用户可在新 rev 上再次保存。

## 目录结构

```
server/            Go 本地 API（标准库 net/http，无第三方依赖）
  main.go          路由、延迟、失败模拟、静态文件服务
  store.go         带锁存储与后台变更模拟
  types.go         数据模型、种子数据、布局校验
  main_test.go     httptest 接口测试
web/
  index.html       页面骨架（设备切换、预览区、可恢复区、侧栏）
  style.css        桌面/平板/手机预览框与响应式工作区
  api.js           fetch 封装与 ApiError
  layout.js        纯函数布局变换与 diff/合并逻辑（可独立单测）
  state.js         每设备草稿、字段值/错误、脏状态、回滚、rebase
  render.js        物理 DOM 渲染（视觉顺序 = DOM 顺序 = Tab 顺序）
  app.js           主控：事件、保存、轮询合并、焦点恢复
test/
  dom-shim.mjs     极简 DOM shim
  smoke.mjs        18 项无头逻辑/渲染不变量测试
  e2e.mjs          19 项真实 Chromium 端到端断言
```
