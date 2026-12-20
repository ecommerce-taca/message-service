#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"
ITERATIONS="${ITERATIONS:-30}"

echo "============================================================"
echo "  [Taca Message Service] Performance Smoke Test"
echo "  Target: ${BASE_URL} | Iterations: ${ITERATIONS}"
echo "============================================================"

node - "${BASE_URL}" "${BUYER_ID}" "${CONV_ID}" "${ITERATIONS}" <<'EOF'
const [baseUrl, buyerId, convId, iterRaw] = process.argv.slice(2);
const iterations = Number(iterRaw) || 30;

function stats(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const avg = sorted.reduce((s, v) => s + v, 0) / (sorted.length || 1);
  return { avg: avg.toFixed(1), p50: p50.toFixed(1), p95: p95.toFixed(1) };
}

(async () => {
  // 1. Readiness check (MongoDB + Redis + Kafka + S3)
  const tReady0 = performance.now();
  const readyRes = await fetch(`${baseUrl}/health/ready`);
  const readyMs = (performance.now() - tReady0).toFixed(1);
  const readyJson = await readyRes.json();
  console.log(`  [INFO] GET /health/ready -> ${readyRes.status} (${readyMs} ms) | deps=${JSON.stringify(readyJson?.data?.dependencies)}`);
  if (readyRes.status !== 200) throw new Error('Service is not ready (503)');

  // 2. Cursor pagination latency (GET /messages)
  const listLatencies = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages?limit=20`, {
      headers: { 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
    });
    if (res.status !== 200) throw new Error(`GET /messages failed with ${res.status}`);
    listLatencies.push(performance.now() - t0);
  }
  const listStats = stats(listLatencies);
  console.log(`  [PASS] GET /messages x${iterations}: avg=${listStats.avg}ms | p50=${listStats.p50}ms | p95=${listStats.p95}ms`);

  // 3. Prometheus /metrics check
  const mRes = await fetch(`${baseUrl}/metrics`);
  const mText = await mRes.text();
  if (mRes.status !== 200 || !mText.includes('message_service_http_requests_total')) {
    throw new Error('Prometheus /metrics missing expected counter');
  }
  console.log(`  [PASS] GET /metrics -> 200 OK (${mText.length} bytes, Prometheus counters active)`);
  console.log('\n==> HOÀN TẤT: Smoke test hiệu năng & readiness PASS!');
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
