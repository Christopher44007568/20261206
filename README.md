# Cache Atlas

浏览器本地缓存版本切换器。用本地样本展示模块版本和依赖关系，并在切换前解析依赖闭包，只替换受影响模块。所有写入先进入暂存区，最终依赖复验通过后一次性提交；失败或取消不会留下新旧版本混用。

## 快速启动

```bash
go run . -addr :8080
```

打开 `http://localhost:8080`。

推荐演示路径：

1. 目标模块选择「结算编排」，版本选择 `1.5.0`。
2. 预检会显示 4 个受影响模块：库存同步、价格规则、订单引擎、结算编排。
3. 开始切换后点击「取消」或「模拟写入失败」，活动缓存会保持/恢复完整旧版本。
4. 重新切换并等待提交完成，审计表会保留每个已替换模块的业务编号来源。
5. 选择 `1.6.0` 或支付网关 `1.9.0`，可看到依赖不满足时事务被阻止。

## 安全不变量

- **只替换受影响模块**：目标模块及其依赖闭包中，仅不满足新约束的模块进入替换计划；已满足的模块保持原版本。
- **活动缓存不暴露中间态**：每个模块先写入暂存映射，`localStorage` 的活动缓存键在最终提交前不改变。
- **提交前完整复验**：提交前再次校验所有已装载模块的依赖边，任一约束不满足则事务失败并回滚。
- **失败回到完整旧版本**：事务失败时使用基线快照恢复全部受影响模块，不允许部分新版本继续运行。
- **取消语义**：未开始模块保持旧缓存；已暂存或进行中的模块回滚。不会出现“已完成模块是新版、未开始模块是旧版”的运行态。
- **来源保留**：完成暂存的替换记录包含 `businessNo` 和 `source`；即使随后回滚，审计记录仍保留来源并标记为 `rolled_back`。
- **启动自检**：浏览器加载后会调用依赖校验接口。若本地缓存已不一致，会暂停切换并提供「恢复样本基线」。

## Go 接口桩

`internal/stub` 实现 `SampleLocator`：

```go
type SampleLocator interface {
    LocateByBusinessNo(businessNo string) (model.SampleRef, error)
    CompareByBusinessNo(left, right string) (Comparison, error)
}
```

每个版本样例都有唯一业务编号，例如 `CK-140-0612`、`OR-240-0612`。查找忽略大小写和首尾空格，版本比较使用语义版本规则。

HTTP 接口：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/catalog` | 返回模块、版本、样例业务编号和基线 |
| `GET` | `/api/stub/samples/{businessNo}` | 按业务编号定位样例 |
| `GET` | `/api/stub/compare?leftBusinessNo=...&rightBusinessNo=...` | 比较两个业务编号对应的样例版本 |
| `GET` | `/api/version/compare?left=...&right=...` | 直接比较版本号 |
| `POST` | `/api/plan` | 解析依赖闭包并返回可执行/阻断计划 |
| `POST` | `/api/validate` | 校验一组已装载版本是否形成完整依赖图 |

## 测试

```bash
go test ./...
npm test
```

Go 测试覆盖版本比较、业务编号定位、最小替换闭包、依赖阻断、事务提交、失败全量回滚和取消语义。`web/engine.test.mjs` 覆盖浏览器侧事务状态机。

## 结构

- `internal/version`：语义版本比较与约束判断
- `internal/model`：本地样例目录、业务编号索引
- `internal/planner`：依赖闭包解析、受影响范围与完整图校验
- `internal/transaction`：Go 参考事务引擎与回滚审计
- `internal/stub`、`internal/httpapi`：接口桩和 HTTP API
- `web/`：浏览器依赖图、切换预检、事务执行和本地缓存持久化
- `samples/catalog.json`：本地模拟缓存样本
