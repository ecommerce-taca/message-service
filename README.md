# Message Service — Taca E-commerce

Buyer–Seller & Support realtime messaging microservice built with **NestJS 11**, **MongoDB 8**, **Kafka**, **Redis**, and **S3/MinIO** following **Spec-Driven Design (SDD)** and **Gitflow**.

## Quick Start

```bash
cp .env.example .env
docker compose up -d
npm ci
npm run start:dev
```

## Verification & Tests

```bash
npm run lint
npm run typecheck
npm run build
npm run test:cov
```

## Yaak GUI / CLI Testing

Open the `yaak/` directory directly in **Yaak GUI** via **New Workspace → Open Folder** (Git Sync YAML), or run requests via `yaak` CLI. Every phase updates `yaak/` with happy-path, edge-case, and error-case requests.

## Specifications
- `specs/openapi.yaml` — REST API contract
- `specs/asyncapi.yaml` — Kafka event contract
- `specs/ws-events.json` — WebSocket `/ws/messages` contract

For production WebSocket upgrades, the API Gateway must verify the access JWT signature and claims, remove client-provided `X-User-*` and `X-Message-Gateway-Token` headers, then inject the verified actor headers and `X-Message-Gateway-Token`. Set the same nonempty `MESSAGE_WS_GATEWAY_TOKEN` secret on the Gateway and this service. Keep the service port private to the Gateway. Without the token, production WebSocket upgrades return 401.
- `specs/adr/0001-phase0-architecture-decisions.md` — Architecture Decision Record
