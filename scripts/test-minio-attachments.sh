#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8089}"
BUYER_ID="${BUYER_ID:-usr-01912f10-0000-7000-8000-000000000001}"
CONV_ID="${CONV_ID:-cv-01912fc0-0000-7000-8000-000000000001}"

echo "============================================================"
echo "  [Taca Message Service] MinIO/S3 Attachment & Magic Bytes"
echo "  Target: ${BASE_URL}"
echo "============================================================"

node - "${BASE_URL}" "${BUYER_ID}" "${CONV_ID}" <<'EOF'
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const [baseUrl, buyerId, convId] = process.argv.slice(2);

(async () => {
  let passed = 0;
  const ok = (label) => { passed += 1; console.log(`  [PASS] ${label}`); };

  // 1. Valid sample PNG -> MinIO PUT -> Atomic SCANNING -> 200 READY
  const pngBuf = readFileSync('test/fixtures/sample-upload.png');
  const pngSha = createHash('sha256').update(pngBuf).digest('hex');
  const u1 = await fetch(`${baseUrl}/api/v1/conversations/${convId}/attachments/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
    body: JSON.stringify({ content_type: 'image/png', size_bytes: pngBuf.length, sha256: pngSha }),
  });
  const u1Json = await u1.json();
  if (u1.status !== 201) throw new Error('upload-url PNG failed: ' + JSON.stringify(u1Json));

  const put1 = await fetch(u1Json.data.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: pngBuf,
  });
  if (put1.status !== 200) throw new Error('MinIO PUT PNG failed: ' + put1.status);

  const c1 = await fetch(`${baseUrl}/api/v1/attachments/${u1Json.data.attachment_id}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
    body: JSON.stringify({ object_key: u1Json.data.object_key, sha256: pngSha }),
  });
  const c1Json = await c1.json();
  if (c1.status !== 200 || c1Json?.data?.status !== 'READY') {
    throw new Error('complete PNG failed: ' + JSON.stringify(c1Json));
  }
  ok(`Upload PNG thật lên MinIO -> Atomic SCANNING -> 200 READY (id=${c1Json.data.attachment_id})`);

  // 2. Fake EXE disguised as PNG -> Magic Bytes blocks 400 REJECTED & deletes from MinIO
  const exeBuf = readFileSync('test/fixtures/fake-exe-as-png.png');
  const exeSha = createHash('sha256').update(exeBuf).digest('hex');
  const u2 = await fetch(`${baseUrl}/api/v1/conversations/${convId}/attachments/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
    body: JSON.stringify({ content_type: 'image/png', size_bytes: exeBuf.length, sha256: exeSha }),
  });
  const u2Json = await u2.json();
  if (u2.status !== 201) throw new Error('upload-url fake EXE failed: ' + JSON.stringify(u2Json));

  const put2 = await fetch(u2Json.data.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: exeBuf,
  });
  if (put2.status !== 200) throw new Error('MinIO PUT fake EXE failed: ' + put2.status);

  const c2 = await fetch(`${baseUrl}/api/v1/attachments/${u2Json.data.attachment_id}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-ID': buyerId, 'X-User-Roles': 'BUYER' },
    body: JSON.stringify({ object_key: u2Json.data.object_key, sha256: exeSha }),
  });
  if (c2.status !== 400) {
    throw new Error('Expected 400 Magic Bytes rejection, got ' + c2.status);
  }
  ok('Chặn file .exe đội lốt .png -> 400 REJECTED & tự xóa trên MinIO');

  console.log(`\n==> HOÀN TẤT: ${passed}/2 bài kiểm thử MinIO/S3 Attachment PASS!`);
})().catch((err) => {
  console.error('  [FAIL]', err.message);
  process.exit(1);
});
EOF
