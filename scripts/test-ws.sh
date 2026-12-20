#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
WS_URL="${WS_URL:-ws://localhost:8089/ws/messages}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
SELLER_ID="${SELLER_ID:-usr-01912f20-0000-7000-8000-000000000002}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"

echo "============================================================"
echo "  [Taca Message Service] WebSocket Live Test (M-WS-01..06)"
echo "  Target: ${WS_URL}"
echo "============================================================"

node - "${WS_URL}" "${BASE_URL}" "${BUYER_ID}" "${SELLER_ID}" "${CONV_ID}" <<'EOF'
const { WebSocket } = require('ws');
const [wsUrl, baseUrl, buyerId, sellerId, convId] = process.argv.slice(2);

function makeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${b}.local-sig`;
}

function openWs(url, protocols) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function expectRejected(url, protocols) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.once('open', () => { ws.close(); reject(new Error('Expected 401 rejection')); });
    ws.once('error', () => {});
  });
}

function waitEvent(ws, name, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${name}`)), timeoutMs);
    const handler = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.event === name) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    };
    ws.on('message', handler);
  });
}

(async () => {
  let passed = 0;
  const ok = (label) => { passed += 1; console.log(`  [PASS] ${label}`); };

  // 1. Reject missing token (M-WS-04)
  const s1 = await expectRejected(wsUrl);
  if (s1 !== 401) throw new Error(`Expected 401 missing token, got ${s1}`);
  ok('M-WS-04: Từ chối kết nối thiếu token (401)');

  // 2. Reject expired JWT (M-WS-05)
  const expiredJwt = makeJwt({ sub: buyerId, roles: ['BUYER'], exp: Math.floor(Date.now() / 1000) - 30 });
  const s2 = await expectRejected(wsUrl, ['bearer', expiredJwt]);
  if (s2 !== 401) throw new Error(`Expected 401 expired JWT, got ${s2}`);
  ok('M-WS-05: Từ chối JWT đã hết hạn (401)');

  // 3. Handshake Sec-WebSocket-Protocol: bearer, <jwt> + ping/pong (M-WS-03)
  const validJwt = makeJwt({ sub: buyerId, roles: ['BUYER'], exp: Math.floor(Date.now() / 1000) + 3600 });
  const buyerWs = await openWs(wsUrl, ['bearer', validJwt]);
  const pongP = waitEvent(buyerWs, 'pong');
  buyerWs.send(JSON.stringify({ event: 'ping', data: {} }));
  await pongP;
  ok('M-WS-03: Handshake Sec-WebSocket-Protocol (101) & ping/pong');

  // 4. Fallback ?access_token= + Join + Realtime send + Leave (M-WS-01)
  const sellerWs = await openWs(`${wsUrl}?access_token=dev:${sellerId}`);
  const j1 = waitEvent(buyerWs, 'conversation.join');
  buyerWs.send(JSON.stringify({ event: 'conversation.join', data: { conversation_id: convId } }));
  await j1;
  const j2 = waitEvent(sellerWs, 'conversation.join');
  sellerWs.send(JSON.stringify({ event: 'conversation.join', data: { conversation_id: convId } }));
  await j2;

  const createdP = waitEvent(sellerWs, 'message.created');
  buyerWs.send(JSON.stringify({
    event: 'message.send',
    data: {
      conversation_id: convId,
      body: `WS bash smoke ${Date.now()}`,
      idempotency_key: `idem-bash-ws-${Date.now()}`,
    },
  }));
  const created = await createdP;
  ok(`M-WS-01: Gửi & nhận tin nhắn realtime (sequence=${created.data.sequence})`);

  const leftP = waitEvent(sellerWs, 'conversation.left');
  sellerWs.send(JSON.stringify({ event: 'conversation.leave', data: { conversation_id: convId } }));
  await leftP;
  sellerWs.close();
  ok('Rời phòng conversation.leave thành công');

  // 5. Non-participant send -> MESSAGE_FORBIDDEN (M-WS-06)
  const outsiderWs = await openWs(`${wsUrl}?access_token=dev:usr-outsider-bash`);
  const forbP = waitEvent(outsiderWs, 'error');
  outsiderWs.send(JSON.stringify({
    event: 'message.send',
    data: { conversation_id: convId, body: 'hack', idempotency_key: `idem-forb-${Date.now()}` },
  }));
  const forb = await forbP;
  if (forb.data.code !== 'MESSAGE_FORBIDDEN') throw new Error(`Expected MESSAGE_FORBIDDEN, got ${forb.data.code}`);
  outsiderWs.close();
  ok('M-WS-06: Chặn người ngoài gửi tin qua WS (MESSAGE_FORBIDDEN)');

  // 6. Flood > 60 events/min -> MESSAGE_RATE_LIMITED (M-SEC-02)
  const rlP = waitEvent(buyerWs, 'error', 6000);
  for (let i = 0; i < 65; i += 1) {
    buyerWs.send(JSON.stringify({ event: 'ping', data: {} }));
  }
  const rl = await rlP;
  if (rl.data.code !== 'MESSAGE_RATE_LIMITED') throw new Error(`Expected MESSAGE_RATE_LIMITED, got ${rl.data.code}`);
  buyerWs.close();
  ok('M-SEC-02: Chặn flood WebSocket > 60 events/phút (MESSAGE_RATE_LIMITED)');

  console.log(`\n==> HOÀN TẤT: ${passed}/7 bài kiểm thử WebSocket PASS!`);
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
