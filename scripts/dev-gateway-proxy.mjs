#!/usr/bin/env node
/**
 * Temporary Local API Gateway Proxy + Neighbor Services Simulator
 * - Listens on http://localhost:8080 (HTTP + WebSocket /ws/messages)
 * - Validates Bearer [REDACTED], strips spoofed X-User-* headers, injects trusted Gateway headers,
 *   and forwards HTTP + WebSocket traffic to message-service (http://localhost:8089).
 * - Simulates Auth, Shop, Order, Catalog, and Notification services over real Docker Kafka.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';
import { Kafka, logLevel } from 'kafkajs';
import { WebSocket, WebSocketServer } from 'ws';

const PROXY_PORT = Number(process.env.PROXY_PORT || 8080);
const UPSTREAM_HOST = process.env.UPSTREAM_HOST || '127.0.0.1';
const UPSTREAM_PORT = Number(process.env.UPSTREAM_PORT || 8089);
const KAFKA_BROKER = process.env.KAFKA_BROKER || '127.0.0.1:9092';

const receivedNotifications = [];
const receivedMessageEvents = [];

function signLocalJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.local-gateway-sig`;
}

function verifyLocalJwt(token) {
  if (!token || token.split('.').length !== 3) return null;
  try {
    const payloadSeg = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(Buffer.from(payloadSeg, 'base64').toString('utf8'));
    if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) {
      return null;
    }
    const sub = String(claims.sub || claims.user_id || '').trim();
    if (!sub) return null;
    return {
      userId: sub,
      roles: Array.isArray(claims.roles) && claims.roles.length > 0 ? claims.roles : ['BUYER'],
      shopScope: Array.isArray(claims.shop_scope) ? claims.shop_scope : [],
    };
  } catch {
    return null;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

// Kafka Producer + Mock Notification/Event Consumer
const kafka = new Kafka({
  clientId: 'taca-dev-gateway-proxy',
  brokers: [KAFKA_BROKER],
  logLevel: logLevel.NOTHING,
});
const producer = kafka.producer();
const consumer = kafka.consumer({ groupId: `taca-mock-neighbors-${Date.now()}` });

async function initKafka() {
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.createTopics({
      waitForLeaders: true,
      topics: [
        { topic: 'message.events.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'notification.commands.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'user.events.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'shop.events.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'order.events.v1', numPartitions: 1, replicationFactor: 1 },
        { topic: 'catalog.events.v1', numPartitions: 1, replicationFactor: 1 },
      ],
    });
  } catch {}
  await admin.disconnect();

  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: 'notification.commands.v1', fromBeginning: false });
  await consumer.subscribe({ topic: 'message.events.v1', fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      const raw = message.value ? message.value.toString('utf8') : '';
      try {
        const parsed = JSON.parse(raw);
        if (topic === 'notification.commands.v1') {
          receivedNotifications.push({ received_at: new Date().toISOString(), ...parsed });
          if (receivedNotifications.length > 200) receivedNotifications.shift();
        } else if (topic === 'message.events.v1') {
          receivedMessageEvents.push({ received_at: new Date().toISOString(), ...parsed });
          if (receivedMessageEvents.length > 200) receivedMessageEvents.shift();
        }
      } catch {}
    },
  });
}

async function publishDomainEvent(topic, eventType, source, payload, eventId) {
  const id = eventId || `evt-mock-${crypto.randomUUID()}`;
  const envelope = {
    event_id: id,
    event_type: eventType,
    source,
    occurred_at: new Date().toISOString(),
    payload,
  };
  await producer.send({
    topic,
    messages: [{ key: id, value: JSON.stringify(envelope) }],
  });
  return envelope;
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://localhost:${PROXY_PORT}`);
  const path = reqUrl.pathname;

  // --- Mock Neighbor Services Endpoints ---
  if (path === '/_mock/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      status: 'ok',
      proxy_port: PROXY_PORT,
      upstream: `http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`,
      kafka: KAFKA_BROKER,
      notifications_captured: receivedNotifications.length,
      message_events_captured: receivedMessageEvents.length,
    });
  }

  if (path === '/_mock/auth/token' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const sub = body.user_id || 'usr-01912f10-0000-7000-8000-000000000001';
    const roles = Array.isArray(body.roles) ? body.roles : ['BUYER'];
    const ttlSec = typeof body.expires_in_seconds === 'number' ? body.expires_in_seconds : 3600;
    const token = signLocalJwt({
      sub,
      roles,
      shop_scope: Array.isArray(body.shop_scope) ? body.shop_scope : [],
      exp: Math.floor(Date.now() / 1000) + ttlSec,
    });
    return sendJson(res, 200, { access_token: token, token_type: 'Bearer', sub, roles });
  }

  if (path === '/_mock/auth/user-status' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const evt = await publishDomainEvent(
      'user.events.v1',
      'user.status_changed',
      'auth-user-service',
      { user_id: body.user_id, new_status: body.new_status ?? body.status },
      body.event_id,
    );
    return sendJson(res, 202, { published: true, topic: 'user.events.v1', event: evt });
  }

  if (path === '/_mock/shop/status' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const evt = await publishDomainEvent(
      'shop.events.v1',
      'shop.status_changed',
      'auth-user-service',
      { shop_id: body.shop_id, new_status: body.new_status ?? body.status },
      body.event_id,
    );
    return sendJson(res, 202, { published: true, topic: 'shop.events.v1', event: evt });
  }

  if (path === '/_mock/order/event' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const eventType = body.event_type || 'order.cancelled';
    const evt = await publishDomainEvent(
      'order.events.v1',
      eventType,
      'order-service',
      { order_id: body.order_id },
      body.event_id,
    );
    return sendJson(res, 202, { published: true, topic: 'order.events.v1', event: evt });
  }

  if (path === '/_mock/catalog/product-archived' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const evt = await publishDomainEvent(
      'catalog.events.v1',
      'product.archived',
      'catalog-service',
      { product_id: body.product_id },
      body.event_id,
    );
    return sendJson(res, 202, { published: true, topic: 'catalog.events.v1', event: evt });
  }

  if (path === '/_mock/notifications' && req.method === 'GET') {
    return sendJson(res, 200, { count: receivedNotifications.length, items: receivedNotifications });
  }

  if (path === '/_mock/message-events' && req.method === 'GET') {
    return sendJson(res, 200, { count: receivedMessageEvents.length, items: receivedMessageEvents });
  }

  // --- API Gateway Proxy to Message Service ---
  const headers = { ...req.headers };
  // Strip any client-spoofed trusted Gateway headers
  delete headers['x-user-id'];
  delete headers['x-user-roles'];
  delete headers['x-user-permissions'];
  delete headers['x-user-shop-scope'];

  if (path.startsWith('/api/v1/')) {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const actor = verifyLocalJwt(token);
    if (!actor) {
      return sendJson(res, 401, {
        error: {
          code: 'GATEWAY_UNAUTHORIZED',
          message: 'Missing, invalid, or expired Bearer [REDACTED] at API Gateway',
        },
      });
    }
    headers['x-user-id'] = actor.userId;
    headers['x-user-roles'] = actor.roles.join(',');
    if (actor.shopScope.length > 0) {
      headers['x-user-shop-scope'] = actor.shopScope.join(',');
    }

    // Mock neighbor service endpoints needed by web-service shell/buyer/seller during local E2E
    if (path === '/api/v1/seller/shop' && req.method === 'GET') {
      const shopId = actor.shopScope[0] || 'shop-browser-01';
      return sendJson(res, 200, {
        data: {
          shop_id: shopId,
          id: shopId,
          name: 'Taca Flagship Store',
          status: 'ACTIVE',
          kyc_status: 'APPROVED',
          logo_url: null,
        },
      });
    }
    if ((path === '/api/v1/users/me' || path === '/api/v1/auth/me') && req.method === 'GET') {
      return sendJson(res, 200, {
        data: {
          id: actor.userId,
          user_id: actor.userId,
          name: actor.roles.includes('SELLER') ? 'NV Shop Taca' : 'Nguyễn Minh Anh',
          full_name: actor.roles.includes('SELLER') ? 'NV Shop Taca' : 'Nguyễn Minh Anh',
          email: actor.roles.includes('SELLER') ? 'staff@taca.vn' : 'buyer@taca.vn',
          roles: actor.roles,
          shop_id: actor.shopScope[0] || null,
          shop_scope: actor.shopScope,
        },
      });
    }
    if (path === '/api/v1/notifications/unread-count' && req.method === 'GET') {
      return sendJson(res, 200, { data: { unread_count: 0, count: 0 } });
    }
    if (path === '/api/v1/notifications' && req.method === 'GET') {
      return sendJson(res, 200, { data: { items: [], total: 0, page: 1, size: 20 } });
    }
  }

  headers['x-request-id'] = headers['x-request-id'] || crypto.randomUUID();
  headers.host = `${UPSTREAM_HOST}:${UPSTREAM_PORT}`;

  const proxyReq = http.request(
    {
      hostname: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('error', (err) => {
    sendJson(res, 502, { error: { code: 'GATEWAY_BAD_GATEWAY', message: err.message } });
  });
  req.pipe(proxyReq);
});

// --- WebSocket Gateway Proxy (/ws/messages) ---
const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has('bearer') ? 'bearer' : false),
});

server.on('upgrade', (req, socket, head) => {
  const reqUrl = new URL(req.url || '/', `http://localhost:${PROXY_PORT}`);
  if (reqUrl.pathname !== '/ws/messages') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  let token = '';
  const proto = req.headers['sec-websocket-protocol'];
  if (typeof proto === 'string') {
    const parts = proto.split(',').map((s) => s.trim());
    const idx = parts.findIndex((p) => p.toLowerCase() === 'bearer');
    if (idx >= 0 && parts[idx + 1]) token = parts[idx + 1];
  }
  if (!token) {
    token = reqUrl.searchParams.get('access_token') || '';
  }

  const actor = verifyLocalJwt(token);
  if (!actor) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (clientWs) => {
    const wsHeaders = {
      'x-user-id': actor.userId,
      'x-user-roles': actor.roles.join(','),
    };
    if (actor.shopScope.length > 0) {
      wsHeaders['x-user-shop-scope'] = actor.shopScope.join(',');
    }
    const upstreamWs = new WebSocket(`ws://${UPSTREAM_HOST}:${UPSTREAM_PORT}/ws/messages`, {
      headers: wsHeaders,
    });
    const pending = [];
    upstreamWs.on('open', () => {
      while (pending.length > 0) {
        const item = pending.shift();
        upstreamWs.send(item.data, { binary: item.isBinary });
      }
    });
    clientWs.on('message', (data, isBinary) => {
      if (upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(data, { binary: isBinary });
      } else {
        pending.push({ data, isBinary });
      }
    });
    upstreamWs.on('message', (data, isBinary) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(data, { binary: isBinary });
      }
    });
    clientWs.on('close', () => upstreamWs.close());
    upstreamWs.on('close', () => clientWs.close());
    upstreamWs.on('error', () => clientWs.close(1011, 'Upstream WS error'));
  });
});

initKafka()
  .then(() => {
    server.listen(PROXY_PORT, () => {
      console.log(`[Dev Gateway Proxy] Listening on http://localhost:${PROXY_PORT} -> http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`);
      console.log(`[Dev Gateway Proxy] Kafka connected at ${KAFKA_BROKER} (Mock Auth, Shop, Order, Catalog, Notification active)`);
    });
  })
  .catch((err) => {
    console.error('[Dev Gateway Proxy] Failed to start:', err.message);
    process.exit(1);
  });

const shutdown = async () => {
  server.close();
  try { await consumer.disconnect(); } catch {}
  try { await producer.disconnect(); } catch {}
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
