# 20261206

Repository initialized for 20261206.

## 路由切换草稿管家

在路由切换前自动保存当前编辑位置、未提交字段与临时筛选，并为不同路由
提供带版本标识的恢复入口。

### 模块组成

- `web/route-draft-manager.js` — 草稿管家核心（框架无关，ESM）。
- `web/draft-api-client.js` — 接口客户端，第一轮超时后自动发起第二轮请求。
- `mockserver/` — Go 编写的接口模拟器，复现"第一轮超时、第二轮成功"，
  并通过 `/api/reconcile` 输出各轮请求记录，便于前后端对账。

### 行为约定

- 切换路由前调用 `captureAndSave`，快照包含编辑位置（焦点字段、滚动
  位置）、未提交字段与临时筛选。
- `listRestoreEntries()` 返回的恢复入口以 `v1`、`v2` 形式清楚标出版本。
- `discardDraft()` 放弃草稿后立墓碑，该版本不再自动恢复，在途的迟到
  保存也不得复活。
- 连续快速切换只保留最后目标（`beginSwitch`/`completeSwitch` 的序号
  token），内容未变化时不产生重复版本。
- 旧页面的迟到保存通过路由代际号识别为 `stale`，不能覆盖新草稿。
- 未处理内容（在途/失败/中断的保存）保留在 `getPendingOps()` 中，
  携带输入来源（路由、焦点字段、输入框 id）与期望版本；从后台返回
  （`onForeground`）或同步失败后仍可定位并重试（`retryPending`）。

### 本地运行

```sh
npm test          # 前端单元测试 + 前后端集成对账测试
npm run test:go   # Go 模拟器测试
npm run mock      # 启动模拟器（127.0.0.1:8787，第一轮超时 1500ms）
```

模拟器环境变量：`MOCK_ADDR`（监听地址）、`MOCK_TIMEOUT_MS`（第一轮
超时时长）。若 `/tmp` 空间不足，可设 `GOTMPDIR` 指向其他分区。
