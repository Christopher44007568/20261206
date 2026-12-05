# 步骤向导：按钮 + 浏览器历史双驱动流程

一个多步骤向导示例，界面按钮与浏览器前进/后退驱动同一条流程。Go 提供
接口模拟器（含前进/后退异常路径），前端为零依赖原生 ES Module，静态资源
通过 `go:embed` 打进单个二进制。

## 已覆盖的需求

- 界面按钮与浏览器历史驱动同一流程，统一经过同一套锁校验。
- 返回前序步骤修改条件时，仅清除依赖该字段的下游结果（传递式选择性失效），
  无关步骤结果保留。
- 保存、取消、清理不产生重复历史节点（同步骤只 `replaceState`）。
- 刷新后恢复当前步骤、锁、已提交结果与未提交草稿（`sessionStorage`）。
- 历史中的失效/越界步骤不能绕过当前锁定，自动重新同步到权威步骤。
- 对象→环节中源对象被删除后只能跳过且必须记录原因。
- 批量处理多条记录时先整体校验，再仅对受影响行做增量更新与局部重算。
- Go 模拟器通过 `X-Fault` 头返回 500 / 504 / 409 异常路径备选。

## 运行

```bash
go run .          # 默认监听 :8080，可用 ADDR=:8914 覆盖
# 打开 http://localhost:8080
```

界面右上角「异常路径模拟」下拉框可切换正常路径与各类故障，便于验证
导航失败时的本地兜底与历史重同步。

## 测试

```bash
go test ./...        # 服务端领域规则与 HTTP 异常路径
npm test             # 前端模块：依赖失效、历史去重、刷新恢复、增量分配
```

## 手动接口验证

```bash
go run . &
B=localhost:8080
FID=$(curl -s -X POST $B/api/flows | jq -r .flowId)
# 提交第一步（有效提交解锁下一步）
curl -s -X POST $B/api/flows/$FID/steps \
  -d '{"step":"basics","fields":{"category":"c","region":"cn"},"valid":true}'
# 模拟 500 异常路径
curl -s -H 'X-Fault: FAULT_500' -X POST $B/api/flows/$FID/navigate \
  -d '{"step":"basics"}'
# 删除源对象跳过必须带原因
curl -s -X POST $B/api/flows/$FID/assign/batch \
  -d '[{"rowId":"row-3","skipped":true,"skipReason":"DELETED_SOURCE","skipNote":"deleted"}]'
```

详见 `docs/ARCHITECTURE.md`。
