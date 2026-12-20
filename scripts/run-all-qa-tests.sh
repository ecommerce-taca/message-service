#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
WITH_JEST=false
for arg in "$@"; do
  if [ "$arg" = "--with-jest" ]; then
    WITH_JEST=true
  fi
done

echo "============================================================"
echo "  [Taca Message Service] MASTER QA INTEGRATION RUNNER"
echo "  Target: ${BASE_URL}"
echo "============================================================"

if [ "$WITH_JEST" = true ]; then
  echo ""
  echo ">>> [0/5] Chạy Lint + Typecheck + Unit/Integration Jest..."
  npm run lint
  npm run typecheck
  npm run test:cov
fi

SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

is_ready() {
  node -e "fetch('${BASE_URL}/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
}

if ! is_ready; then
  echo ""
  echo ">>> Server chưa chạy trên ${BASE_URL} -> tự động build & khởi động tạm dist/main.js..."
  if [ ! -f dist/main.js ]; then
    npm run build
  fi
  node dist/main.js > /tmp/message-service-qa.log 2>&1 &
  SERVER_PID=$!

  READY=false
  for _ in $(seq 1 40); do
    if is_ready; then
      READY=true
      break
    fi
    sleep 0.5
  done

  if [ "$READY" != true ]; then
    echo "  [FAIL] Server không sẵn sàng sau 20s. Kiểm tra Docker (docker compose up -d) hoặc xem /tmp/message-service-qa.log"
    exit 1
  fi
  echo "  [OK] Server sẵn sàng (MongoDB + Redis + Kafka + MinIO đều UP)"
else
  echo "  [OK] Phát hiện Server đang chạy sẵn tại ${BASE_URL} (MongoDB + Redis + Kafka + MinIO đều UP)"
fi

bash scripts/test-perf-smoke.sh
bash scripts/test-ws.sh
bash scripts/test-security-ratelimit.sh
bash scripts/test-kafka-outbox.sh
bash scripts/test-minio-attachments.sh

echo ""
echo "============================================================"
echo "  TOÀN BỘ 5 BỘ KIỂM THỬ TÍCH HỢP XUYÊN DỊCH VỤ ĐỀU PASS 100%!"
echo "============================================================"
