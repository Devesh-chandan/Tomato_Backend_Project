# Tomato_Backend_Project

Real-time food delivery dispatch backend and **Live Dispatch Command Center** built with Node.js, TypeScript (strict), Fastify, PostgreSQL, Redis GEO, BullMQ, React, MapLibre GL JS, and OSRM.

## Live Dispatch Command Center (`web/`)

- **Real-Time Map UI**: Powered by [MapLibre GL JS](https://maplibre.org/) with OpenStreetMap tiles, 3D tilt, and road-snapped routes + ETA via [OSRM](https://project-osrm.org/) (with automatic direct-line fallback).
- **Live Fleet & Order Tracking**: Subscribes to `/api/orders/:id/track` (SSE) for real-time rider movement, directional heading pucks, `Pickup Spot` / `Drop` callouts, and live ETA updates.
- **One-Click Simulation**: Use **Seed Fleet** and **New Order** directly in the Dispatch view to test end-to-end order placement, mock webhook payment, restaurant acceptance, and rider delivery.
- **Multi-Page Ops Console**: Dispatch Map, Orders, Riders, Payments, AI Support, Analytics, and Settings.

```bash
# Run frontend dev server locally
cd web && npm install && npm run dev
```

## Architecture

- **Two process roles from one codebase/image:**
  - `ROLE=api`: Fastify HTTP API, Zod validation, OpenAPI (`/docs`), SSE tracking stream (`/api/orders/:id/track`).
  - `ROLE=worker`: BullMQ dispatch/expiry worker + 5-second Postgres sweeper & outbox relay.
- **Postgres owns state and safety invariants:**
  - Partial unique indexes: `one_pending_offer` and `one_accepted_offer` on `offers(order_id)`.
  - Rider capacity constraint: `CHECK (load >= 0 AND load <= capacity)`.
  - Global lock ordering: transactions always lock `orders` before `riders` to prevent deadlocks.
  - `clock_timestamp()` used for offer expiry checks so lock wait time never freezes the clock.
- **Redis holds fast, rebuildable state:**
  - `riders:geo` (GEO set), `riders:seen` (sorted set of last ping timestamps), `rider:{id}` (hash), `rider:{id}:orders` (set), and `order:{id}` (pub/sub).

## Quickstart (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

- API: `http://localhost:3000`
- OpenAPI Docs: `http://localhost:3000/docs`
- Health Check: `http://localhost:3000/health`

## 5-Minute Curl Walkthrough

1. **Seed test actors:**
   ```bash
   curl -s -X POST http://localhost:3000/api/eval/actors \
     -H "Content-Type: application/json" \
     -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}'
   ```
2. **Create an order (idempotent):**
   ```bash
   curl -s -X POST http://localhost:3000/api/orders \
     -H "Authorization: Bearer <CUSTOMER_TOKEN>" \
     -H "Idempotency-Key: order-1" \
     -H "Content-Type: application/json" \
     -d '{"restaurant_id":"<RESTAURANT_ID>","items":[{"name":"Biryani","qty":1,"price":300}],"delivery":{"lat":12.98,"lng":77.60}}'
   ```
3. **Send signed payment webhook:**
   ```bash
   BODY='{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"<ORDER_ID>","amount":300}}'
   SIG=$(npx tsx scripts/sign-webhook.ts "$BODY")
   curl -s -X POST http://localhost:3000/api/payments/webhook \
     -H "Content-Type: application/json" \
     -H "X-Signature: $SIG" \
     -d "$BODY"
   ```
4. **Accept & mark READY:**
   ```bash
   curl -s -X POST http://localhost:3000/api/orders/<ORDER_ID>/status \
     -H "Authorization: Bearer <RESTAURANT_TOKEN>" -H "Content-Type: application/json" -d '{"status":"ACCEPTED"}'
   curl -s -X POST http://localhost:3000/api/orders/<ORDER_ID>/status \
     -H "Authorization: Bearer <RESTAURANT_TOKEN>" -H "Content-Type: application/json" -d '{"status":"READY"}'
   ```
5. **Track live via SSE:**
   ```bash
   curl -N -H "Authorization: Bearer <CUSTOMER_TOKEN>" http://localhost:3000/api/orders/<ORDER_ID>/track
   ```

## SSE Event Format (`/api/orders/:id/track`)

- `snapshot`: initial order state, latest rider coordinates, and deterministic ETA (`eta_seconds`, `eta_at`, `basis`).
- `status`: order status transitions.
- `rider_assigned`: fired when a rider accepts an offer.
- `rider_location`: throttled to max 1/sec per order (`lat`, `lng`, `speed_mps`, `ts`).
- `eta`: recalculated on each throttled `rider_location` event.
- `: heartbeat`: comment every 15 seconds.
- Supports `Last-Event-ID` header for replaying missed `order_events` and `?token=` query auth for browser `EventSource`.

## Verification & Scripts

- `npm run lint` — ESLint (strict TypeScript, no `any`, no floating promises)
- `npm run typecheck` — `tsc --noEmit`
- `npm run test:unit` — Unit tests (state machine, HMAC webhook, ETA, geo, AI verifier)
- `npm run test:integration` — Testcontainers Postgres + Redis integration tests
- `npm run test:race` — Testcontainers dispatch concurrency & race tests
- `npm run verify:contract` — End-to-end contract smoke test
- `npm run simulate` — 100 riders / 200 orders load simulator (pass `--orders=300 --duration=120`)

## Contract Assumptions & Known Limits

- See [docs/decisions/001-contract-assumptions.md](docs/decisions/001-contract-assumptions.md).
- Single-city Redis GEO key (`riders:geo`); multi-city scaling would shard by `city_id`.
- Testcontainers integration and race suites require a running Docker daemon.
