# 20261206

Repository initialized for 20261206.

## 重复分组焦点管理 demo

Go mock server + 原生 JS 页面，演示可复制重复字段组的焦点管理、
校验摘要、附件引用、可恢复删除与迟到响应处理。

```bash
go run .          # 默认 :8090，可用 PORT=8123 go run . 指定端口
```

打开 `http://localhost:8090/`。所有 API 支持 `?delay=ms` 人为延迟，
用于对比迟到响应行为（页面上可直接调整"模拟延迟"）。

- `main.go`：mock server（校验 / 附件 / 提交 / 任务取消，提交校验 stagingToken）
- `web/app.js`：分组增删移复制、焦点落位、总摘要、可恢复区、迟到响应丢弃
