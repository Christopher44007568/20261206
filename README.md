# 审阅路由面包屑联动

多层级（审阅批次 → 文档 → 批注）审阅应用的路由与面包屑联动示例。

## 运行

```bash
go build -o reviewroute .
PORT=8080 ./reviewroute   # 默认 127.0.0.1:8080，可用 PORT 覆盖
```

浏览器打开 `http://127.0.0.1:8080`。

## 功能

- 路由版本 `v1`：`#/v1/batch/{批次}/doc/{文档}/ann/{批注}?status=&author=`，
  批次、文档、批注位置与筛选条件写入同一路由。
- 面包屑逐级返回上级，恢复该层级的筛选条件与滚动位置。
- 路径被删除或权限失效时，停留在最近的可用祖先节点并提示原因。
- 复制链接可在新页面重建完整上下文（深链接）。
- 编辑未保存内容自动保留为草稿，面包屑跳转不丢失。
- 审阅路环节并发修改导致依赖版本不满足时，编辑转入可恢复队列，
  不补造默认值；目标恢复后可手动重试应用。

## API

- `GET /api/samples/{bizID}` 按业务标识 `review-route-breadcrumb` 返回样例数据（不改变页面选择）
- `GET /api/route/resolve?batch=&doc=&ann=` 解析路径，失效时返回最近可用祖先与原因
- `POST /api/review-route/edits` 携带 `baseVersion` 应用编辑；冲突时 409 入队
- `GET /api/review-route/queue` 查看可恢复队列
- `POST /api/review-route/queue/{id}/retry` 重试队列项
- `POST /api/debug/bump?ann=` 模拟并发修改（演示用）
