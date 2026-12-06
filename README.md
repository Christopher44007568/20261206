# 20261206

Repository initialized for 20261206.

## 嵌套路由弹窗 · 本地联调

启动本地服务（Go 标准库，无外部依赖）：

```bash
go run .   # 监听 http://localhost:8317
```

### 路由形态

- `/items` — 背景列表视图，过滤条件在 query 中（`?status=&q=`）
- `/items/:id/edit` — 一级弹窗（编辑对象）
- `/items/:id/edit/fields/:field` — 二级弹窗，URL 含父级上下文；直接刷新会先重建父级数据

### 行为约定

- 弹窗开关、编辑草稿、背景视图均跟随浏览器历史；返回键只关闭一层
- 关闭弹窗不提交表单，未保存内容保留为草稿（sessionStorage），可见范围变化不影响数据留存
- 保存前重新校验版本：对象或过滤条件更新后，版本不一致则中止并提示确认
- 父级删除后，引用它的子弹窗进入失效提示，未保存内容不会被提交

### 联调场景（页面右上角下拉选择）

- `timeout-once`：首次保存超时（服务端休眠 6s），客户端按同一 `Idempotency-Key` 重试，服务端重放结果（响应头 `X-Replayed: true`）
- `fail-always`：服务端持续返回 503 并携带 `reason`，用于验证异常原因展示
