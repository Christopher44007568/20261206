.PHONY: help build run test test-go test-js check-js e2e repro

PORT ?= 18059
DATA_DIR ?= data

help:
	@echo "可访问分页结果摘要器"
	@echo "  make run        启动 Go 本地服务（默认 http://localhost:$(PORT)）"
	@echo "  make test       运行 Go 与 Node 全部测试"
	@echo "  make test-go    运行 go test ./..."
	@echo "  make test-js    运行 Node 内置测试（tests/*.test.js）"
	@echo "  make check-js   对全部前端 JS 做 node --check"
	@echo "  make e2e        运行 Playwright 真实浏览器端到端验证"
	@echo "  make repro      运行样例数据可重复核对脚本"

build:
	go build ./...

run:
	PORT=$(PORT) DATA_DIR=$(DATA_DIR) go run .

test: test-go test-js

test-go:
	go test ./...

test-js:
	npm test

check-js:
	npm run check:js

e2e:
	npm run e2e

repro:
	bash scripts/repro-check.sh
