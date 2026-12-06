# 前端内存泄漏检测器（本地诊断面板）

一个零构建依赖的本地诊断工具，用于发现页面在反复打开/关闭弹层、订阅与
Worker 之后仍然存活的定时器、监听器、观察器和对象引用。本地联调由 Go
编写的 mock server 承担，提供可复现样例，不改变页面选择。

## 目录结构

```
.
├── mockserver/                # Go mock server（静态资源 + mock API + SSE）
│   ├── main.go
│   └── main_test.go
├── web/
│   ├── index.html             # 可复现演示页
│   ├── app.js                 # 泄漏弹层 / 健康组件 / 共享组件
│   ├── workers/ping.js
│   └── leak-detector/
│       ├── detector-core.js   # 插桩、分组扫描、原子清理与回滚
│       ├── panel.js           # 诊断面板视图层
│       └── panel.css
└── tests/                     # Node 内置 test runner，无第三方依赖
    ├── detector.test.js
    ├── panel.test.js
    ├── integration.test.js
    └── fakes.js
```

## 快速开始

```bash
# 1. 启动 Go mock server
cd mockserver
go run . -addr 127.0.0.1:8080 -static ../web

# 2. 浏览器打开 http://127.0.0.1:8080
# 3. 点击「连续开关 3 次」制造泄漏，再点右下角「内存诊断」
```

也可以使用 `npm run serve`（等价于上面的 go 命令）。

## 可复现样例

演示页包含三类组件，全部由 `web/app.js` 驱动：

- `LeakyModal`：每次打开都会创建 `setInterval`、DOM 监听器、
  `MutationObserver`、`Worker`、`EventSource`、事件总线订阅和大对象引用，
  关闭时不清理，稳定复现泄漏。
- `HealthyPanel`：卸载时移除监听、清除定时器并 `disconnect()` 观察器，
  复测状态为「已释放」。
- `SharedResource`：存活期间持有事件总线订阅，扫描结果标记为
  「仍被使用」，清理按钮禁用，避免误清其他组件仍在用的资源。

页面顶部的下拉框是页面选择看门狗：扫描、定位、清理的全过程都不会改写其值，
  「校验页面选择未变」按钮可随时验证。

## 诊断分组

面板严格按四组展示，与需求一一对应：

| 分组 | 内容 |
| --- | --- |
| 监听器 / 订阅 | `addEventListener` 注册项与手动上报的事件总线订阅 |
| 定时器 | `setTimeout` / `setInterval` |
| 观察器 | `MutationObserver` / `IntersectionObserver` / `ResizeObserver` |
| Worker / 长连接 | `Worker` 与 `EventSource` 订阅流 |

每条记录展示状态徽标（泄漏 / 仍被使用 / 已释放）、归属组件、持有的对象引用，
以及「定位组件」和「仅清理此项」操作。定位会派发
`leak-detector:locate` 事件并高亮对应 DOM 节点。

## 只清理目标引用

- 组件通过 `detector.beginLifecycle(id, { name, el })` 声明归属，
  关闭时调用 `endLifecycle(id)`；其存活期间创建的资源自动关联到该组件。
- 对象引用通过 `lifecycle.bindRef(label, value)` 登记，内部使用 `WeakRef`
  持有，不延长对象生命周期。
- 清理面板每张卡片只提交该卡片的资源 id 与勾选的引用，
  `detector.cleanup(targets)` 不会触碰任何未列出的资源。
- 仍被存活组件持有的资源在校验阶段直接拒绝，返回 `stage: "validate"`
  错误且不执行任何释放动作。

## 原子恢复：失败后绝不显示半完成

`detector.cleanup()` 是两阶段事务：

1. **校验阶段**：确认所有目标存在且不属于「仍被使用」，任一不满足则整体拒绝。
2. **释放阶段**：逐项调用资源自身的 `release()`；若某项抛错，
   已完成的项立即通过 `rearm()` 补偿恢复，返回 `ok: false` 且 `released: []`。
3. **复测阶段**：释放后立即重新扫描，若目标仍未达到「已释放」，
   同样回滚全部项并返回 `stage: "retest"` 失败。

只有复测确认所有目标都已释放时才提交成功，结果中携带完整 `retest` 快照。
面板在失败时显示「清理失败已整体回滚，无半完成状态」，不会展示部分成功。

## 检测自身不产生无法释放的观察器

- 核心与面板代码不实例化任何 `MutationObserver` / `IntersectionObserver` /
  `ResizeObserver`，也不启动自有定时器；所有簿记都是同步的 `Map` / `Set` /
  `WeakRef` 状态。
- 面板自身的 DOM 事件与高亮延时通过安装插桩前捕获的原生函数注册，
  不会出现在被追踪记录里。
- `detector.selfAudit()` 始终返回 `usesObservers: false`、
  `usesTimers: false`，并有测试锁定。

## 测试

```bash
# 前端核心、面板、集成测试（16 个用例，Node 内置 runner）
npm test

# Go mock server 测试（健康检查、mock 数据、SSE、静态资源）
cd mockserver && go test ./...
```

测试覆盖：四组分类、事件总线订阅、共享资源保护、目标引用清理、
失败注入回滚、复测失败回滚、Worker/SSE 终止、定位高亮、
页面选择不变、检测器自检与插桩卸载还原。
