# 架构与需求落点

## 模块总览

| 模块 | 职责 |
| --- | --- |
| `web/js/history.js` | 可配置历史合并器，三类动作的合并策略、幂等去重、历史清理、快照导出/恢复 |
| `web/js/records.js` | 浏览器侧记录存储：稳定 `recordId`、在途请求复用、缺依据拒绝写入 |
| `web/js/selection.js` | 基于稳定身份的选择模型，跨筛选/翻页不丢失 |
| `web/js/persistence.js` | 会话持久化，`revision` 守卫保证重入恢复不吞掉后续修改 |
| `web/js/api-client.js` | 样例接口客户端，校验响应版本，不读写选择状态 |
| `web/js/app.js` | 浏览器环节总控 `BrowserStage`，串联上述模块 |
| `api/sample/` | Go 构建的样例接口，头部与载荷同时标明响应版本 |

## 三类合并策略（可配置）

在 `HistoryMerger` 构造参数中配置：

```js
new HistoryMerger({
  strategies: {
    filter: 'merge-window',   // 合并窗口内的连续筛选
    edit: 'merge-same-key',   // 同一记录的连续编辑
    page: 'never'             // 分页永不合并
  },
  mergeWindowMs: 1000,
  editWindowMs: 0,
  maxNodes: 100
});
```

- **连续筛选（`merge-window`）**：窗口内的输入折叠为一个节点，回退直接回到上一个
  可理解的筛选状态，而不是每个字符停一次；超时或动作类型变化则另起节点。
- **连续编辑（`merge-same-key`）**：以记录 id 为 `key`，同一条记录的连续编辑合并；
  切换到另一条记录则产生新节点。
- **分页（`never`）**：每次翻页都是独立节点，回退逐页返回。

## 关键语义

1. **回退到有意义的状态**：回退遍历的是合并后的节点；`back()` 恢复完整页面状态，
   `BrowserStage` 据此重新请求数据。
2. **相同条件不新增节点**：推入前比较稳定签名（对象键排序后序列化），签名一致直接
   返回 `deduped: true`，指针不动。
3. **清理历史不改变当前内容**：`trimBefore/trimForward/dropEntry` 只改历史栈，
   当前节点受保护，`current()` 内容不变。
4. **跨筛选稳定身份**：记录与选择都以 `recordId` 关联，筛选只改可见列表，
   不影响选择集合。
5. **依赖未就绪保留项目**：相同签名的在途请求复用同一个 Promise；请求返回前
   `RecordStore` 列表保持原样；请求失败由调用方提示，存储层不替换数据。
6. **缺依据不填假值**：记录缺 `id` 拒绝写入（不造假身份）；未提供的字段保持
   `undefined`（不造默认值）；响应无版本号或无 `items` 直接报错。
7. **样例接口标明版本且不改选择**：Go 服务对每个 JSON 响应输出
   `X-Api-Version: sample-api/1.0` 头和 `apiVersion` 字段，响应结构不含任何
   `selected/selection` 字段。
8. **重入恢复不吞后续修改**：`SessionPersistence` 每次保存递增 `revision`，
   恢复时拒绝 `revision <= 基线` 的旧快照；同快照重复恢复幂等；版本不兼容/损坏
   一律拒绝恢复。

## 测试映射

| 测试文件 | 覆盖点 |
| --- | --- |
| `tests/history.test.js` | 三种策略、合并窗口、幂等去重、清理不影响当前、前进截断 |
| `tests/records.test.js` | 稳定身份、在途复用、缺依据拒绝、缺失字段不填值 |
| `tests/persistence.test.js` | 重入恢复、旧快照拒绝、幂等恢复、版本/损坏防护 |
| `tests/api-client.test.js` | 版本解析、缺依据报错、不触碰选择 |
| `tests/app.test.js` | 总控端到端：合并回退、编辑合并、选择稳定、关闭重入 |
| `tests/integration.test.js` | 启动真实 Go 二进制做联调（端口动态分配） |
| `api/sample/*_test.go` | 版本标注、无选择字段、分页稳定、筛选确定性 |
