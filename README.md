# 输入法组合校验（IME Composition Validation）

支持中文、日文、朝鲜语输入法组合阶段的字段校验。组合（composition）
未提交时不触发半截字符串错误；光标切换、粘贴、撤销后校验位置仍映射到
正确字段与字符。本地联调由 Go 数据服务按业务标识下发版本化样例规则。

## 目录结构

```
cmd/server/main.go            HTTP 服务：样例接口 + 静态资源托管
internal/samples/             业务标识 -> 版本 -> 校验样例（zh/ja/ko）
web/index.html, web/css/      联调页面
web/js/position.js            码点（code point）位置映射，代理对不拆半字
web/js/validator.js           字段/表单校验，错误带码点偏移
web/js/composition.js         IME 状态机：idle/composing/candidate + 历史归档
web/js/importer.js            对象身份去重，删除后可再次导入
web/js/app.js                 DOM 事件接线（compositionstart/end、粘贴、撤销等）
web/tests/                    Node 内置 test runner 的单元与 DOM 集成测试
```

## 运行与测试

```bash
# 前端逻辑测试（无需浏览器，16 个用例）
npm test

# Go 数据服务测试
go test ./...

# 启动联调服务（默认 127.0.0.1:18055）
go run ./cmd/server -addr 127.0.0.1:18055
# 打开 http://127.0.0.1:18055/
```

## 数据服务接口

- `GET /api/versions?bizId=ime-composition-validation`：返回可用版本
  `["1.0.0","1.1.0","2.0.0"]`，分别对应 zh / ja / ko 规则。
- `GET /api/sample?bizId=...&version=...`：按业务标识返回样例；省略
  `version` 时返回最新版本；未知业务标识或版本返回 `404`。
- `GET /healthz`：健康检查；`/` 托管 `web/` 静态页面与模块。

规则中的字符偏移一律以 Unicode 码点计，正则使用 JS 与 Go RE2 都支持的
`\p{Script=Han}`、`\p{Script=Hiragana}`、`\p{Script=Katakana}`、
`\p{Script=Hangul}` 写法。

## 需求与实现映射

- 组合不触发半截错误：`composition.js` 在 `composing/candidate` 阶段
  `canSubmit()=false`；`app.js` 的 `input` 事件在组合中不写值、不校验，
  仅 `compositionend` 提交后才调用 `validateForm`。
- 三类状态分别记录：历史事件 `type` 区分 `composition` / `candidate` /
  `commit`，候选切换进入 `candidate` 阶段，确认后回到 `composing`。
- 切字段先结束旧组合：`focusField` 检测到旧字段仍在组合时先
  `endComposition('field-switch')`，各字段草稿分字段保留。
- 粘贴/撤销位置正确：`position.js` 在码点与 UTF-16 偏移间互转，
  `beforeinput` 识别 `insertFromPaste` / `historyUndo` 后重跑校验，
  错误通过 `mapToSelection` 定位到正确字段的正确字符。
- 半截输入不进入提交：未 commit 的草稿只存在 `drafts`，不写入
  `state.values`；提交按钮在组合中禁用并提示拦截原因。
- 切语言规则：`switchLanguage` 结束当前组合、保留草稿与当前字段。
- 关闭再进入：`closeSession` 把事件归档到 `archives`，`reopenSession`
  开启新会话；归档只读、不参与当前状态判断。
- 删除后导入去重：`importer.js` 按对象 `id`（无 id 按引用身份）去重，
  `remove` 移除身份后同名对象可再次导入，重复项计入 `skipped`。
