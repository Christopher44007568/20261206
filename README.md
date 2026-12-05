# 事件传播可视化器

本地独立运行的 DOM 事件传播可视化工具：展示捕获 / 目标 / 冒泡三阶段、
`composedPath`、`stopPropagation` 与焦点变化，支持在嵌套组件及 Shadow DOM
中调整监听器顺序并重放同一操作，对比两次传播路径。

## 运行

```bash
cd server && go build -o /tmp/eventsvc .
ADDR=127.0.0.1:18347 WEB_DIR=../web /tmp/eventsvc
# 打开 http://127.0.0.1:18347/
```

页面为纯静态文件（`web/`），也可由任意静态服务器托管；数据服务不可用时
页面仍可运行，仅“数据服务记录”面板显示接口失败。

## 数据服务（Go）

所有响应携带版本号（JSON `version` 字段与 `X-API-Version` 头）：

- `GET /api/health` — 健康检查
- `GET /api/replays` — 记录列表；无记录返回 `200 {"version":"v1","empty":true,"records":[]}`，
  与接口失败（4xx/5xx + `error` 字段）明确区分
- `POST /api/replays` — 保存一次重放（`label` 必填，缺失返回 400）
- `DELETE /api/replays` — 清空记录

## 功能要点

- 重放引擎纯模拟，区分捕获 / 目标 / 冒泡阶段，不派发真实事件，不触发真实提交
- 监听器可增删、上下调整顺序、切换“阻止传播”；调整后重放按新顺序重新计算路径
- `stopPropagation` 只终止当前重放分支，不影响共享配置与后续重放
- 修改 Shadow DOM 结构会使已保存的路径失效（结构版本号比对）
- 重放结束即 `dispose()` 清理本次回调引用，无残留监听
- 节点树视图与传播路径视图共享同一节点注册表，同一 DOM 对象再次进入
  传播不会生成副本
- 焦点面板通过真实 `focusin/focusout/focus/blur` 监听展示 composedPath

## 测试

```bash
node test/smoke.mjs   # 无头 DOM shim 上运行真实 app.js，14 项断言
```
