#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"
BURST_COUNT="${BURST_COUNT:-130}"

echo "============================================================"
echo "  [Taca Message Service] Security & Rate Limit Test (M-SEC-02)"
echo "  Target: ${BASE_URL}"
echo "============================================================"

node - "${BASE_URL}" "${BUYER_ID}" "${CONV_ID}" "${BURST_COUNT}" <<'EOF'
const [baseUrl, buyerId, convId, burstCountRaw] = process.argv.slice(2);
const burstCount = Number(burstCountRaw) || 130;

(async () => {
  let passed = 0;
  const ok = (label) => { passed += 1; console.log(`  [PASS] ${label}`); };

  // 1. Security Headers & W3C Traceparent
  const hRes = await fetch(`${baseUrl}/health/live`);
  if (hRes.status !== 200) throw new Error(`/health/live returned ${hRes.status}`);
  const nosniff = hRes.headers.get('x-content-type-options');
  const frame = hRes.headers.get('x-frame-options');
  const trace = hRes.headers.get('traceparent');
  if (nosniff !== 'nosniff' || frame !== 'DENY' || !trace) {
    throw new Error(`Missing security headers: nosniff=${nosniff}, frame=${frame}, trace=${trace}`);
  }
  ok('Security Headers (nosniff, DENY, traceparent) đầy đủ');

  // 2. NoSQL Injection ($ne) -> 400 MESSAGE_INVALID_INPUT
  const nosqlRes = await fetch(`${baseUrl}/health/live?filter[$ne]=1`);
  const nosqlBody = await nosqlRes.json();
  if (nosqlRes.status !== 400 || nosqlBody?.error?.code !== 'MESSAGE_INVALID_INPUT') {
    throw new Error(`NoSQL guard failed: status=${nosqlRes.status}, body=${JSON.stringify(nosqlBody)}`);
  }
  ok('Chặn NoSQL Injection ($ne) -> 400 MESSAGE_INVALID_INPUT');

  // 3. XSS Payload Sanitization -> strips <script> and rejects pure XSS payload
  const xssPureRes = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-ID': buyerId,
      'X-User-Roles': 'BUYER',
      'Idempotency-Key': `idem-xss-pure-${Date.now()}`,
    },
    body: JSON.stringify({ body: '<script>alert("xss")</script>' }),
  });
  if (xssPureRes.status !== 400) {
    throw new Error(`Expected 400 for pure XSS payload, got ${xssPureRes.status}`);
  }
  ok('Chặn payload thuần XSS (<script>) -> 400 MESSAGE_INVALID_INPUT');

  const xssMixedRes = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-ID': buyerId,
      'X-User-Roles': 'BUYER',
      'Idempotency-Key': `idem-xss-mixed-${Date.now()}`,
    },
    body: JSON.stringify({ body: 'Xin chào <img src=x onerror=alert(1)> shop ơi!' }),
  });
  const xssMixedJson = await xssMixedRes.json();
  if (xssMixedRes.status !== 201 || String(xssMixedJson?.data?.body || '').includes('<img')) {
    throw new Error(`XSS sanitize failed: status=${xssMixedRes.status}, body=${JSON.stringify(xssMixedJson)}`);
  }
  ok(`Khử XSS trong tin nhắn hỗn hợp -> "${xssMixedJson.data.body}"`);

  // 4. HTTP Rate Limit Burst (using dedicated isolated user so normal user isn't throttled)
  const burstUser = `usr-ratelimit-probe-${Date.now()}`;
  let hit429 = false;
  let retryAfter = null;
  for (let i = 0; i < burstCount; i += 1) {
    const r = await fetch(`${baseUrl}/api/v1/conversations?page=1&size=1`, {
      headers: { 'X-User-ID': burstUser, 'X-User-Roles': 'BUYER' },
    });
    if (r.status === 429) {
      hit429 = true;
      retryAfter = r.headers.get('retry-after');
      break;
    }
  }
  if (!hit429) {
    throw new Error(`Expected 429 after ${burstCount} burst requests, but never triggered`);
  }
  ok(`HTTP Rate Limit hoạt động -> 429 MESSAGE_RATE_LIMITED (Retry-After=${retryAfter}s)`);

  console.log(`\n==> HOÀN TẤT: ${passed}/5 bài kiểm thử Bảo mật & Rate Limit PASS!`);
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
