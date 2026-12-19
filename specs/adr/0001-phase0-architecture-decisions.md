# ADR-0001: Phase 0 Architecture & Spec-Driven Design Decisions

- **Status**: Accepted (2026-12-19)
- **Source of Truth**: `ecommerce-taca/docs/message-docs/docs/{api,db,lld,test}/message.md` & `CONTRACT-MATRIX.md` §8

## Decisions
1. **Clean / SOLID Module Layering**: Every module separates `domain/` (pure logic, errors, ports), `application/` (use cases), `infrastructure/` (MongoDB, Kafka, Redis, S3), and `presentation/` (HTTP/WS controllers). External dependencies are injected via DI tokens.
2. **Multi-Pod WebSocket Fan-Out**: Adopt Redis Pub/Sub adapter (`REDIS_URL`) for `realtime/` so horizontal K8s replicas deliver events regardless of which pod holds the recipient socket.
3. **MongoDB 8 Replica Set**: Required in local (`docker-compose.yml`) and production to support multi-document ACID transactions for atomic monotonic `sequence` allocation + `messages` + `outbox_events`.
4. **Attachment Scanner Port**: Define `ATTACHMENT_SCANNER_PORT` interface; v1 ships with `NoopAttachmentScanner` and allows swapping ClamAV/cloud scanner without touching domain logic.
5. **Node Environment Variable Naming**: Follow `CONTRACT-MATRIX.md` §8 (`PORT`, `KAFKA_BROKERS`, `KAFKA_CLIENT_ID`, `KAFKA_CONSUMER_GROUP_ID`, `KAFKA_CONSUMER_ENABLED`).
6. **Exception & PII Policy**: Global HTTP & WS filters map all errors into `{ error: { code, message, details, trace_id } }` covering all 14 spec error codes. Logger redacts body, tokens, emails, phones, and presigned URLs.
