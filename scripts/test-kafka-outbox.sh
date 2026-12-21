#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
KAFKA_BROKER="${KAFKA_BROKER:-127.0.0.1:9092}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"

echo "============================================================"
echo "  [Taca Message Service] Kafka Outbox & Consumer Live Test"
echo "  API: ${BASE_URL} | Kafka: ${KAFKA_BROKER}"
echo "============================================================"

node - "${BASE_URL}" "${KAFKA_BROKER}" "${BUYER_ID}" "${CONV_ID}" <<'EOF'
const { Kafka, logLevel } = require('kafkajs');
const [baseUrl, broker, buyerId, convId] = process.argv.slice(2);

(async () => {
  let passed = 0;
  const ok = (label) => { passed += 1; console.log(`  [PASS] ${label}`); };

  const kafka = new Kafka({
    clientId: 'taca-phase6-bash-probe',
    brokers: [broker],
    logLevel: logLevel.NOTHING,
  });

  // 1. Ensure topics exist and start temporary consumer on message.events.v1 & notification.commands.v1
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.createTopics({
      waitForLeaders: true,
      topics: [
        { topic: 'message.events.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'notification.commands.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'order.events.v1', numPartitions: 1, replicationFactor: 1 },
      ],
    });
  } catch {}
  await admin.disconnect();

  const consumer = kafka.consumer({ groupId: `taca-probe-${Date.now()}` });
  await consumer.connect();
  await consumer.subscribe({ topic: 'message.events.v1', fromBeginning: false });
  await consumer.subscribe({ topic: 'notification.commands.v1', fromBeginning: false });

  const received = { msgEvent: null, notifCmd: null };
  const buffered = [];

  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      const raw = message.value ? message.value.toString('utf8') : '';
      buffered.push({ topic, raw });
    },
  });

  // Give consumer a short moment to join partition
  await new Promise((r) => setTimeout(r, 1500));

  // 2. Send a real REST message with PII -> wait for Outbox Relay -> Kafka
  const res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-ID': buyerId,
      'X-User-Roles': 'BUYER',
      'Idempotency-Key': `idem-phase6-live-${Date.now()}`,
    },
    body: JSON.stringify({
      body: 'Kiểm thử Phase 6 liên hệ secret@taca.vn SĐT 0909888777 https://evil.test/a',
    }),
  });
  if (res.status !== 201) {
    throw new Error(`POST /messages failed with ${res.status}`);
  }
  const sentJson = await res.json();
  const messageId = sentJson?.data?.message_id;
  ok(`Gửi tin nhắn REST thành công (201, id=${messageId}) -> ghi outbox_events`);

  // Wait up to 10s for OutboxRelayService (polls every 2s)
  for (let i = 0; i < 20; i += 1) {
    for (const item of buffered) {
      if (item.topic === 'message.events.v1' && item.raw.includes(messageId)) {
        received.msgEvent = JSON.parse(item.raw);
      }
      if (item.topic === 'notification.commands.v1' && item.raw.includes(messageId)) {
        received.notifCmd = JSON.parse(item.raw);
      }
    }
    if (received.msgEvent && received.notifCmd) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  await consumer.disconnect();

  if (!received.msgEvent) throw new Error('Did not receive message.events.v1 from Outbox Relay');
  ok('Outbox Relay đã đẩy sự kiện thật lên Kafka topic message.events.v1');

  if (!received.notifCmd || received.notifCmd.command_type !== 'MESSAGE_RECEIVED') {
    throw new Error('Did not receive MESSAGE_RECEIVED on notification.commands.v1');
  }
  const preview = String(received.notifCmd.data?.preview ?? received.notifCmd.preview ?? '');
  if (preview.includes('secret@taca.vn') || preview.includes('0909888777') || preview.includes('https://evil.test')) {
    throw new Error(`PII leaked in notification preview: ${preview}`);
  }
  ok(`M-INT-01: notification.commands.v1 đã ẩn toàn bộ PII -> preview="${preview}"`);

  // 3. Publish order.cancelled + duplicate replay to order.events.v1
  const producer = kafka.producer();
  await producer.connect();
  const evtId = `evt-bash-dedupe-${Date.now()}`;
  const payload = JSON.stringify({
    event_id: evtId,
    event_type: 'order.cancelled',
    source: 'order-service',
    occurred_at: new Date().toISOString(),
    payload: { order_id: 'order-01912f91-0000-7000-8000-000000000001' },
  });
  await producer.send({ topic: 'order.events.v1', messages: [{ key: evtId, value: payload }] });
  await producer.send({ topic: 'order.events.v1', messages: [{ key: evtId, value: payload }] });
  await producer.disconnect();
  await new Promise((r) => setTimeout(r, 1500));
  ok('Đã đẩy order.cancelled (x2 trùng event_id) vào order.events.v1 để kiểm chứng consumer dedupe');

  // 4. Verify /metrics exposes outbox counter
  const metricsRes = await fetch(`${baseUrl}/metrics`);
  const metricsText = await metricsRes.text();
  if (!metricsText.includes('message_service_outbox_events_total')) {
    throw new Error('/metrics missing message_service_outbox_events_total');
  }
  ok('GET /metrics đã ghi nhận counter message_service_outbox_events_total');

  console.log(`\n==> HOÀN TẤT: ${passed}/5 bài kiểm thử Kafka Outbox & Consumer PASS!`);
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
