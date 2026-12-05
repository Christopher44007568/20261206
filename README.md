# 20261206

Repository initialized for 20261206.

## 可撤销表单配置预览器

运行：

```bash
go run .          # 监听 http://127.0.0.1:8321
```

- `main.go`：配置模型、内存版本库、HTTP 路由
- `boundary.go`：`POST /api/boundary` 为每个字段生成边界测试数据
- `diff.go`：`POST /api/diff` 比较草稿与历史版本，恢复前确认差异
- `static/`：真实组件预览前端（撤销/重做、待处理规则区、版本历史、筛选）
