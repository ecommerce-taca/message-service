#!/usr/bin/env bash
set -euo pipefail

PROXY_URL="${PROXY_URL:-http://localhost:8080}"
PROXY_WS="${PROXY_WS:-ws://localhost:8080/ws/messages}"
UPSTREAM_URL="${UPSTREAM_URL:-http://localhost:8089}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
SELLER_ID="${SELLER_ID:-usr-01912f20-0000-7000-8000-000000000002}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"

echo "============================================================"
echo "  [Taca Message Service] Cross-Service Test via Gateway Proxy"
echo "  Proxy: ${PROXY_URL} -> Message Service: ${UPSTREAM_URL}"
echo "============================================================"

SRV_PID=""
PROXY_PID=""
cleanup() {
  if [ -n "$PROXY_PID" ]; then kill "$PROXY_PID" 2>/dev/null || true; fi
  if [ -n "$SRV_PID" ]; then kill "$SRV_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

is_up() {
  node -e "fetch('$1').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
}

if ! is_up "${UPSTREAM_URL}/health/ready"; then
  echo ">>> Khởi động tạm Message Service (${UPSTREAM_URL})..."
  if [ ! -f dist/main.js ]; then npm run build; fi
  node dist/main.js > /tmp/msg-svc-proxy-test.log 2>&1 &
  SRV_PID=$!
  for _ in $(seq 1 40); do
    if is_up "${UPSTREAM_URL}/health/ready"; then break; fi
    sleep 0.5
  done
fi

if ! is_up "${PROXY_URL}/_mock/health"; then
  echo ">>> Khởi động tạm API Gateway Proxy + Mock Neighbor Services (${PROXY_URL})..."
  node scripts/dev-gateway-proxy.mjs > /tmp/dev-gateway-proxy.log 2>&1 &
  PROXY_PID=$!
  for _ in $(seq 1 40); do
    if is_up "${PROXY_URL}/_mock/health"; then break; fi
    sleep 0.5
  done
fi

node - "${PROXY_URL}" "${PROXY_WS}" "${BUYER_ID}" "${SELLER_ID}" "${CONV_ID}" <<'EOF'
const { WebSocket } = require('ws');
const [proxyUrl, proxyWs, buyerId, sellerId, convId] = process.argv.slice(2);

function openWs(url, protocols) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitEvent(ws, name, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for WS ${name}`)), timeoutMs);
    const fn = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.event === name) {
        clearTimeout(timer);
        ws.off('message', fn);
        resolve(m);
      }
    };
    ws.on('message', fn);
  });
}

(async () => {
  let passed = 0;
  const ok = (msg) => { passed += 1; console.log(`  [PASS] ${msg}`); };

  // 1. Gateway blocks spoofed X-User-ID without Bearer [REDACTED]
  const spoofRes = await fetch(`${proxyUrl}/api/v1/conversations`, {
    headers: { 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
  });
  if (spoofRes.status !== 401) throw new Error(`Expected 401 spoofed header block, got ${spoofRes.status}`);
  ok('API Gateway chặn giả mạo header X-User-ID khi thiếu Bearer [REDACTED] (401)');

  // 2. Mock Auth Service issues JWTs for Buyer & Seller
  const buyerTok = (await (await fetch(`${proxyUrl}/_mock/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: buyerId, roles: ['BUYER'] }),
  })).json()).access_token;

  const sellerTok = (await (await fetch(`${proxyUrl}/_mock/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: sellerId, roles: ['SELLER'] }),
  })).json()).access_token;
  ok('Mock Auth Service cấp JWT cho Buyer & Seller');

  // 3. Seller connects WebSocket THROUGH Gateway Proxy & joins conversation
  const sellerWs = await openWs(proxyWs, ['bearer', sellerTok]);
  const joinP = waitEvent(sellerWs, 'conversation.join');
  sellerWs.send(JSON.stringify({ event: 'conversation.join', data: { conversation_id: convId } }));
  await joinP;
  ok('Seller kết nối WebSocket xuyên API Gateway Proxy (/ws/messages) & join phòng thành công');

  // 4. Buyer sends message with PII THROUGH Gateway -> Seller receives WS realtime -> Mock Notification Service receives sanitized Kafka command
  const wsCreatedP = waitEvent(sellerWs, 'message.created');
  const sendRes = await fetch(`${proxyUrl}/api/v1/conversations/${convId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${buyerTok}`,
      'Idempotency-Key': `idem-proxy-e2e-${Date.now()}`,
    },
    body: JSON.stringify({
      body: 'Đặt qua Gateway Proxy: email buyer@taca.vn SĐT 0909555666 https://pay.taca.vn/x',
    }),
  });
  const sendJson = await sendRes.json();
  if (sendRes.status !== 201) throw new Error(`Send via proxy failed: ${JSON.stringify(sendJson)}`);
  const messageId = sendJson.data.message_id;

  const wsMsg = await wsCreatedP;
  if (wsMsg.data.message_id !== messageId) throw new Error('WS message_id mismatch');
  sellerWs.close();
  ok(`Buyer gửi tin qua Gateway -> Seller nhận realtime qua WS Proxy (seq=${wsMsg.data.sequence})`);

  // Poll Mock Notification Service for Kafka notification.commands.v1
  let notif = null;
  for (let i = 0; i < 20; i += 1) {
    const nJson = await (await fetch(`${proxyUrl}/_mock/notifications`)).json();
    notif = (nJson.items || []).find((n) => n.message_id === messageId);
    if (notif) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!notif) throw new Error('Mock Notification Service did not receive MESSAGE_RECEIVED from Kafka');
  const notifPreview = String(notif.data?.preview ?? notif.preview ?? '');
  if (notifPreview.includes('buyer@taca.vn') || notifPreview.includes('0909555666')) {
    throw new Error(`PII leaked to Notification Service: ${notifPreview}`);
  }
  ok(`Mock Notification Service nhận Kafka MESSAGE_RECEIVED sạch PII: "${notifPreview}"`);

  // 5. Mock Order Service publishes order.cancelled -> Kafka -> Message Service
  const ordRes = await fetch(`${proxyUrl}/_mock/order/event`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: 'order.cancelled', order_id: 'order-01912f91-0000-7000-8000-000000000001' }),
  });
  if (ordRes.status !== 202) throw new Error('Mock Order Service event failed');
  ok('Mock Order Service đẩy order.cancelled lên Kafka order.events.v1 (202)');

  // 6. Mock Auth Service suspends Buyer -> Message Service blocks send (403) -> Reactivates Buyer -> Send succeeds (201)
  await fetch(`${proxyUrl}/_mock/auth/user-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: buyerId, status: 'SUSPENDED' }),
  });
  let blocked403 = false;
  for (let i = 0; i < 15; i += 1) {
    const r = await fetch(`${proxyUrl}/api/v1/conversations/${convId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerTok}`,
        'Idempotency-Key': `idem-proxy-susp-${Date.now()}-${i}`,
      },
      body: JSON.stringify({ body: 'Thử gửi khi bị Auth Service khóa' }),
    });
    if (r.status === 403) { blocked403 = true; break; }
    await new Promise((r2) => setTimeout(r2, 400));
  }
  if (!blocked403) throw new Error('Expected 403 after Mock Auth Service suspended Buyer');
  ok('Mock Auth Service khóa user (SUSPENDED qua Kafka) -> Message Service chặn gửi (403)');

  // Restore Buyer to ACTIVE so local seed stays clean for tester!
  await fetch(`${proxyUrl}/_mock/auth/user-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: buyerId, status: 'ACTIVE' }),
  });
  let restored201 = false;
  for (let i = 0; i < 15; i += 1) {
    const r = await fetch(`${proxyUrl}/api/v1/conversations/${convId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerTok}`,
        'Idempotency-Key': `idem-proxy-restore-${Date.now()}-${i}`,
      },
      body: JSON.stringify({ body: 'Khôi phục tài khoản sau kiểm thử proxy' }),
    });
    if (r.status === 201) { restored201 = true; break; }
    await new Promise((r2) => setTimeout(r2, 400));
  }
  if (!restored201) throw new Error('Expected 201 after Mock Auth Service reactivated Buyer');
  ok('Mock Auth Service mở khóa user (ACTIVE qua Kafka) -> Buyer gửi lại thành công (201)');

  console.log(`\n==> HOÀN TẤT: ${passed}/8 kịch bản liên dịch vụ xuyên API Gateway Proxy PASS 100%!`);
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
