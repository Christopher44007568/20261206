#!/usr/bin/env bash
# 可重复核对检查：启动 Go 本地服务，验证同一样例查询两次结果逐字节一致、
# 关键筛选计数固定、空结果与翻页故障可区分。
# 用法：bash scripts/repro-check.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-18061}"
DATA_DIR="$(mktemp -d /tmp/aps-repro-data-XXXXXX)"
BIN="/tmp/aps-repro-bin"

echo "[repro] 构建 Go 服务…"
(cd "$ROOT" && go build -o "$BIN" .)

echo "[repro] 启动服务 :$PORT，数据目录 $DATA_DIR"
PORT="$PORT" DATA_DIR="$DATA_DIR" "$BIN" >/tmp/aps-repro-server.log 2>&1 &
SRV_PID=$!
trap 'kill "$SRV_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

PORT="$PORT" python3 - <<'PY'
import json
import os
import urllib.error
import urllib.parse
import urllib.request

base = f"http://127.0.0.1:{os.environ['PORT']}"


def get(path):
    try:
        with urllib.request.urlopen(base + path, timeout=5) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


status1, first = get("/api/records?page=1&pageSize=10")
status2, second = get("/api/records?page=1&pageSize=10")
assert status1 == 200 and status2 == 200, (status1, status2)
assert first["sampleVersion"] == "aps-sample-2026-12-06"
assert first["total"] == 153 and first["totalPages"] == 16
assert first["items"][0]["id"] == "REC-0001"
assert first["items"][0]["title"] == "《边缘计算研究报告（第01期）》"
assert first["fingerprint"] == second["fingerprint"], "两次相同查询指纹不一致"
assert first["items"] == second["items"], "两次相同查询条目不一致（混用了旧结果）"

_, accessibility = get("/api/records?q=" + urllib.parse.quote("可访问性"))
assert accessibility["total"] == 8, accessibility["total"]
assert [item["id"] for item in accessibility["items"][:5]] == [
    "REC-0004", "REC-0024", "REC-0044", "REC-0064", "REC-0084"
]

_, empty = get("/api/records?q=zzz-no-such-record")
assert empty["total"] == 0 and empty["items"] == [], empty

fault_status, fault = get("/api/records?page=2&fault=page-error")
assert fault_status == 500, fault_status
assert fault["ok"] is False and fault["error"]["code"] == "PAGE_FETCH_FAILED", fault

print("repro-check OK：153 条固定样例；重复请求指纹与条目一致；"
      "“可访问性”=8 条；无命中=0 条；注入翻页故障=500 PAGE_FETCH_FAILED")
PY

echo "[repro] 全部核对通过"
