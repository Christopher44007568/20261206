# 20261206

Repository initialized for 20261206.

## Web Animations 时间线控制器

由 Web Animations API 驱动的界面动画时间线，配套 Go 本地联调 HTTP 服务。

### 运行

```sh
go run ./cmd/server          # 默认 127.0.0.1:8080，静态目录 web/
# ADDR=127.0.0.1:9000 WEB_DIR=web go run ./cmd/server
```

打开 `http://127.0.0.1:8080/` 使用演示页：播放、暂停、定位、倍速、取消、
模拟减少动态效果、版本恢复。

### 测试

```sh
node --test test/timeline.test.mjs   # 时间线控制器逻辑测试
go vet ./... && go build ./...       # Go 服务
```

### 设计要点

- `web/timeline.js`：`TimelineController` 统一驱动多元素进入/退出动画，
  支持 play / pause / seek / setRate / cancel。
- 动画定位（`animationTime`，可定位、按倍速缩放）与业务时间
  （`businessTime`，真实流逝）分开记录。
- 暂停或启用减少动态效果（`prefers-reduced-motion`）时立即进入稳定态；
  减少动效直接跳到静态完成态。
- 所有元素状态归属同一时间线版本（`assertConsistent`）；恢复旧版前必须
  先通过 `modificationsAfter` 识别之后新增修改并显式确认。
- 取消保留已确认业务结果（`businessLog`），恢复播放不补做已取消的退出。
- `internal/server`：Go 本地 HTTP 服务，中间件为每个请求分配/保留请求
  身份（`X-Request-ID`），按请求隔离并发日志输出。
