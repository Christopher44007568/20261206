# 20261206

Repository initialized for 20261206.

## 本地签名链接校验器

纯前端签名链接样例工具 + Go mock server（生成边界核对数据）。

### 运行

```bash
cd mockserver && go run . -addr :19087
# 打开 http://localhost:19087
```

### 交叉核对（可选）

```bash
node tools/crosscheck.mjs http://localhost:19087
```

### 说明

- 链接格式：`<path>?exp=<unix>&scope=<csv>&sig=<base64url(HMAC-SHA256)>`
- 生成与验证为独立状态；密钥仅存在于密码输入框，普通视图不展示密钥与完整签名
- 验证结果区分「格式错误」与「验证失败」（篡改 / 过期 / 权限不匹配）
- 复制链接不延长有效期；验证失败不会导航或触发业务动作
- 状态持续写入 localStorage（含前一版本备份），关闭重进后完整恢复
