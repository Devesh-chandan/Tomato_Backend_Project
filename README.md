# Tomato Live

> Real-time order dispatch and live tracking backend with database-enforced concurrency invariants and a MapLibre dispatch command center.

[Live API](http://localhost:3000) | [Swagger Docs](http://localhost:3000/docs) | [Architecture](ARCHITECTURE.md) | [Deployment Guide](docs/DEPLOYMENT.md) | [Contract Assumptions](docs/decisions/001-contract-assumptions.md)

![TypeScript](https://img.shields.io/badge/TypeScript-5.7_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5.2-000000?style=flat-square&logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7_GEO-DC382D?style=flat-square&logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)
![MapLibre](https://img.shields.io/badge/MapLibre_GL-5.x-396CB2?style=flat-square)

---

## 1. Overview

**Tomato Live** is a production-style, real-time food delivery dispatch backend and live operations dashboard built around a **"flight recorder"** architecture. Every order state transition, rider offer, skip, and expiry is appended to a single `order_events` table inside the same PostgreSQL transaction that mutates state.

### Problem Being Solved
Real-time delivery systems fail under concurrency when:
- Parallel dispatch workers offer or assign the same order to multiple riders.
- Two orders claim a rider's last remaining capacity slot simultaneously.
- Offer expiration (`30s` TTL) races with a rider's accept request.
- Retried HTTP requests or replayed payment webhooks create duplicate orders or double charges.

### Solution Summary
- **PostgreSQL owns source-of-truth state and safety invariants** via partial unique indexes (`one_pending_offer`, `one_accepted_offer`), `CHECK (load >= 0 AND load <= capacity)`, strict lock ordering (`orders` before `riders`), and `clock_timestamp()` expiry checks.
- **Redis owns fast, rebuildable state** (`riders:geo`, `riders:seen`, `rider:{id}`, pub/sub channels, rate-limit counters, and BullMQ queues).
- **One codebase, two process roles (`ROLE=api` and `ROLE=worker`)** communicate asynchronously via BullMQ and a Postgres outbox/sweeper.

### Key Engineering Challenges
1. Eliminating double-assignment and capacity leaks under parallel worker execution without distributed locks.
2. Preventing deadlocks between order locks and rider locks under high contention.
3. Streaming low-latency live GPS updates and deterministic ETAs over Server-Sent Events (SSE) with gapless `Last-Event-ID` replay.
4. Grounding AI customer support responses strictly in database state with deterministic fallback.

---

## 2. Key Features

- **Authentication & Role-Based Access:** Stateless JWT auth supporting `customer`, `restaurant`, `rider`, and `admin` roles.
- **Order Lifecycle Management:** Strict state machine (`PLACED` → `ACCEPTED` → `READY` → `PICKED_UP` → `DELIVERED` / `CANCELLED`).
- **Idempotent Order Creation:** `Idempotency-Key` + SHA-256 request-hash validation in `idempotency_keys`.
- **Asynchronous Rider Dispatch:** BullMQ delayed/retryable dispatch jobs decoupled from HTTP request handlers.
- **Geospatial Rider Matching:** Redis `GEOSEARCH` within configurable radius (`DISPATCH_RADIUS_M`) filtered by ping freshness (`RIDER_STALE_S`).
- **Concurrency-Safe Assignment:** Row-level `FOR UPDATE` locking + partial unique indexes prevent double assignment even under race conditions.
- **Rider Capacity Management:** Atomic `UPDATE riders SET load = load + 1 WHERE id = $1 AND load < capacity` slot reservation.
- **Offer Expiration & Reassignment:** 30-second offer TTL evaluated with `clock_timestamp()`, releasing capacity and advancing rounds on expiry.
- **Real-Time Tracking & ETA:** SSE stream (`/api/orders/:id/track`) with throttled GPS updates, smoothed speed, and deterministic ETA.
- **Payment Webhook Verification:** HMAC-SHA256 signature verification, 300s timestamp replay guard, and `webhook_events` deduplication.
- **AI-Powered Customer Support:** Gemini function-calling behind an `LlmProvider` interface, grounded in `order_events` with a verifier fallback.

---

## 3. System Architecture

```mermaid
flowchart LR
  Client["Web UI (MapLibre + OSRM) / API Clients"] -->|HTTP + SSE| Caddy["Caddy Reverse Proxy (:80)"]
  Caddy --> API["Fastify API (ROLE=api :3000)"]
  API -->|ACID Tx + Outbox| PG[("PostgreSQL 16")]
  API -->|GEO / Rate Limit / PubSub| Redis[("Redis 7")]
  API -->|Enqueue Jobs| Bull["BullMQ Queues"]
  Bull --> Worker["Dispatch & Expiry Worker (ROLE=worker)"]
  Worker -->|GEOSEARCH| Redis
  Worker -->|FOR UPDATE + Constraints| PG
  Worker -->|Publish order:id| Redis
  API -->|GEMINI_API_KEY| Gemini["Gemini LLM (with Template Fallback)"]
```

### Component Responsibilities

| Component | Responsibility |
| :--- | :--- |
| **Caddy** | Reverse proxy (`:80` / `:443`) with `flush_interval -1` for zero-buffering SSE streaming. |
| **Fastify API (`ROLE=api`)** | Zod-validated REST endpoints, Swagger `/docs`, `/metrics`, SSE tracking, rate limiting, and serving `web/dist`. |
| **Worker (`ROLE=worker`)** | BullMQ dispatch/expiry consumers plus a 5-second Postgres sweeper & outbox relay. |
| **PostgreSQL 16** | Canonical ownership of users, restaurants, riders, orders, offers, idempotency keys, webhooks, and `order_events`. |
| **Redis 7** | `riders:geo`, `riders:seen`, `rider:{id}`, `order:{id}` Pub/Sub, rate-limit buckets, and BullMQ backing store. |
| **Web Console (`web/`)** | React + TypeScript dispatch command center with MapLibre GL JS, OpenStreetMap tiles, and OSRM routing. |

### Data Flow
1. HTTP mutations write state + `order_events` in one Postgres transaction and return immediately.
2. When an order becomes `READY`, `OrdersService` enqueues a `dispatch` job in BullMQ.
3. The worker queries Redis `GEOSEARCH`, filters stale riders, then runs a short Postgres transaction locking `orders` → `riders` to issue an offer.
4. Rider GPS pings update Redis GEO and publish to `order:{id}`, which the API streams to connected SSE clients.

> Deep-dive architecture, concurrency proofs, and walkthrough answers are in [ARCHITECTURE.md](ARCHITECTURE.md). Contract decisions are in [docs/decisions/001-contract-assumptions.md](docs/decisions/001-contract-assumptions.md).

---

## 4. Technology Stack

| Layer | Choice | Purpose |
| :--- | :--- | :--- |
| **Backend Framework** | Node.js 22 LTS, TypeScript (`strict: true`), Fastify 5, Zod | Type-safe HTTP API, validation, and auto-generated OpenAPI (`/docs`) |
| **Database** | PostgreSQL 16 (`pg` + SQL migrations) | Source-of-truth state, row locks, partial unique indexes, and outbox |
| **Cache & Geospatial** | Redis 7 (`ioredis`) | `GEOSEARCH`, freshness tracking, Pub/Sub, and fixed-window rate limiting |
| **Queue & Workers** | BullMQ 5 | Delayed offer-expiry jobs, dispatch retries, and background workers |
| **Real-Time** | Server-Sent Events (SSE) | Unidirectional live tracking with `Last-Event-ID` event replay |
| **AI Integration** | Gemini API (`LlmProvider` interface) | Grounded customer support with verifier & deterministic template fallback |
| **Frontend Map UI** | React 19, Vite, MapLibre GL JS, OSRM | Live street map, road-snapped routes, directional rider pucks, and ETAs |
| **Testing & Ops** | Vitest, Testcontainers, Docker Compose, Caddy, Pino | Unit/integration/race tests, structured JSON logs, and `/metrics` |

---

## 5. Core Workflows

### 5.1 Order Lifecycle
`PLACED` → `ACCEPTED` (restaurant) → `READY` (restaurant triggers dispatch) → `PICKED_UP` (rider) → `DELIVERED` (rider). Orders can transition to `CANCELLED` prior to completion, releasing any reserved rider capacity.

### 5.2 Rider Dispatch
```mermaid
sequenceDiagram
  participant R as Restaurant
  participant API as Fastify API
  participant Q as BullMQ
  participant W as Worker
  participant Redis as Redis GEO
  participant PG as PostgreSQL

  R->>API: POST /api/orders/:id/status (READY)
  API->>PG: Update order + insert order_events
  API->>Q: Enqueue dispatch(orderId)
  W->>Redis: GEOSEARCH riders:geo + filter stale (>60s)
  W->>PG: BEGIN; SELECT order FOR UPDATE
  W->>PG: UPDATE riders SET load=load+1 WHERE load<capacity
  W->>PG: INSERT offers (PENDING, 30s TTL) + order_events; COMMIT
```

### 5.3 Offer Acceptance and Expiration
- **Acceptance:** Rider calls `POST /api/riders/:id/offers/:offerId/accept`. Inside a transaction, the worker/API locks `orders` then `offers`, verifies `status = 'PENDING'` and `expires_at > clock_timestamp()`, sets `offers.status = 'ACCEPTED'` and `orders.rider_id = :id`.
- **Expiration:** If `clock_timestamp() >= expires_at` before acceptance, the expiry job (or 5s sweeper) marks the offer `EXPIRED`, decrements `riders.load`, and re-enqueues dispatch for the next candidate.

### 5.4 Rider Location Ingestion
Riders POST coordinates to `POST /api/riders/:id/location`. `LocationsService` computes smoothed speed (`computeSmoothedSpeedMps`), updates `riders:geo`, `riders:seen`, and `rider:{id}`, and publishes `rider_location` to every active `order:{id}` channel in `rider:{id}:orders`.

### 5.5 Live Tracking and ETA
Clients connect to `GET /api/orders/:id/track` (via `Authorization: Bearer` or `?token=` for browser `EventSource`). On connect, `TrackingService` emits a `snapshot` (including deterministic ETA) and replays any events after `Last-Event-ID`, then streams live `status`, `rider_assigned`, `rider_location` (throttled to max 1/sec), and recalculated `eta` events with 15-second `: heartbeat` comments.

### 5.6 Payment Processing
`POST /api/payments/webhook` validates the `X-Signature` HMAC-SHA256 header against `PAYMENT_WEBHOOK_SECRET`, enforces a ±300s timestamp window, checks `amount == order.total`, records `event_id` in `webhook_events` to guarantee idempotency, and sets `payment_status = 'PAID'`.

### 5.7 AI Support
`POST /api/support/ask` fetches the order's current state and `order_events` timeline from PostgreSQL, passes grounded context to `GeminiLlmProvider`, and runs a response verifier. If Gemini is unconfigured, times out, or contradicts DB state, it falls back to a deterministic template response.

---

## 6. Concurrency and Data Integrity

### 6.1 Double Assignment Prevention
Two partial unique indexes on `offers` enforce single-ownership at the database layer:
- `one_pending_offer ON offers(order_id) WHERE status = 'PENDING'`
- `one_accepted_offer ON offers(order_id) WHERE status = 'ACCEPTED'`

### 6.2 Rider Capacity Enforcement
`riders` carries `CHECK (load >= 0 AND load <= capacity)`. Slot reservation uses an atomic conditional update (`WHERE id = $1 AND load < capacity RETURNING id`), and capacity is decremented atomically on offer expiry, cancellation, or delivery.

### 6.3 Idempotency
- **Orders:** `idempotency_keys(customer_id, key)` stores `request_hash`, `status_code`, and `response`. Matching keys return the stored response; mismatched payloads return `409`.
- **Webhooks:** `webhook_events(event_id PRIMARY KEY)` deduplicates replayed payment events.

### 6.4 Transaction Management
- Every state change and its `order_events` row are committed in the same Postgres transaction.
- Global lock order is strictly **`orders` before `riders`** to eliminate deadlocks.
- Zero network, Redis, or LLM calls are performed inside Postgres transactions.

### 6.5 Retry and Failure Recovery
If BullMQ loses a delayed job or a worker crashes mid-run, the 5-second sweeper in `ROLE=worker` scans Postgres for expired `PENDING` offers, `READY` orders without active offers, and unpublished `order_events` outbox rows.

---

## 7. API Reference

Interactive OpenAPI documentation is available at `/docs`.

### 7.1 Authentication
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register a user (`customer`, `restaurant`, `rider`, `admin`) |
| `POST` | `/api/auth/login` | Authenticate and receive a 24h JWT |

### 7.2 Orders
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/orders` | Create an order (requires `Idempotency-Key` header) |
| `GET` | `/api/orders/:id` | Fetch order details |
| `POST` | `/api/orders/:id/status` | Transition status (`ACCEPTED`, `READY`, `PICKED_UP`, `DELIVERED`, `CANCELLED`) |

### 7.3 Riders
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/riders/:id/location` | Ingest rider GPS ping (`lat`, `lng`) |

### 7.4 Dispatch Offers
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/riders/:id/offers` | List `PENDING` offers for a rider |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Accept a pending offer |

### 7.5 Live Tracking
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/orders/:id/track` | SSE stream (`snapshot`, `status`, `rider_assigned`, `rider_location`, `eta`) |

### 7.6 Payments
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/payments/webhook` | HMAC-SHA256 signed payment webhook |
| `POST` | `/api/payments/mock/pay` | Mock payment trigger (eval/demo helper) |

### 7.7 AI Support
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/support/ask` | Ask a question about an order (`order_id`, `question`) |

### 7.8 Evaluation & Operations Endpoints
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/eval/actors` | Seed riders, restaurants, and customers (`EVAL_HOOKS_ENABLED=true`) |
| `POST` | `/api/eval/admin-token` | Issue an admin JWT for local ops/eval (`EVAL_HOOKS_ENABLED=true`) |
| `GET` | `/api/ops/overview` | Live orders, riders, and invariant counts |
| `GET` | `/api/ops/invariants` | Live audit of safety invariant violations |
| `GET` | `/api/ops/delays` | Delay classification for active orders |
| `GET` | `/api/ops/orders/:id/timeline` | Full `order_events` flight-recorder timeline |

### 7.9 Error Responses
All endpoints return a consistent JSON error envelope:
```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests, please retry shortly",
    "details": {},
    "request_id": "a1b2c3d4-..."
  }
}
```

---

## 8. Database Design

```mermaid
erDiagram
  users ||--o| restaurants : "is"
  users ||--o| riders : "is"
  users ||--o{ orders : "places (customer_id)"
  restaurants ||--o{ orders : "fulfills"
  riders ||--o{ orders : "delivers"
  orders ||--o{ offers : "has"
  riders ||--o{ offers : "receives"
  orders ||--o{ order_events : "records"
  users ||--o{ idempotency_keys : "owns"
```

### Core Entities & Constraints
- **`users`**: `id (PK)`, `role` (`customer|restaurant|rider|admin`), `email (UNIQUE)`, `password_hash`.
- **`restaurants`**: `id (PK -> users)`, `lat`, `lng`, `prep_seconds`.
- **`riders`**: `id (PK -> users)`, `capacity (> 0)`, `load` (`CHECK (load >= 0 AND load <= capacity)`).
- **`orders`**: `id (PK)`, `customer_id`, `restaurant_id`, `rider_id`, `status`, `payment_status`, `total (>= 0)`, `items (jsonb)`, `drop_lat`, `drop_lng`, `created_at`, `ready_at`.
- **`offers`**: `id (PK)`, `order_id`, `rider_id`, `status`, `distance_m`, `round`, `expires_at` + partial unique indexes `one_pending_offer` and `one_accepted_offer`.
- **`order_events`**: `id (bigserial PK)`, `order_id`, `type`, `data (jsonb)`, `created_at`, `published_at`.
- **`idempotency_keys`**: `PRIMARY KEY (customer_id, key)`, `request_hash`, `order_id`, `status_code`, `response`.
- **`webhook_events`**: `event_id (PK)`, `received_at`.

### Data Ownership
PostgreSQL owns all durable business state and constraints. Redis holds only ephemeral spatial/session state that can be rebuilt from Postgres + fresh rider pings.

---

## 9. Getting Started

### 9.1 Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose (for PostgreSQL, Redis, and Testcontainers)

### 9.2 Installation
```bash
npm install
cd web && npm install && cd ..
```

### 9.3 Environment Configuration
```bash
cp .env.example .env
```

### 9.4 Database Migrations
```bash
npm run migrate
```

### 9.5 Running with Docker
```bash
docker compose up -d --build
```
Services started: `postgres`, `redis`, `migrate`, `api` (`:3000`), `worker` (2 replicas), and `caddy` (`:80`).

### 9.6 Accessing API Documentation
- **Web Dispatch UI:** `http://localhost` (or `http://localhost:3000`)
- **Swagger / OpenAPI Docs:** `http://localhost:3000/docs`
- **Health Check:** `http://localhost:3000/health`
- **Prometheus Metrics:** `http://localhost:3000/metrics`

---

## 10. Environment Variables

Validated at startup by [src/config/env.ts](src/config/env.ts) (fail-fast on invalid config):

| Variable | Purpose | Required | Default |
| :--- | :--- | :--- | :--- |
| `ROLE` | Process role (`api` or `worker`) | No | `api` |
| `PORT` | HTTP listen port | No | `3000` |
| `HOST` | HTTP bind host | No | `0.0.0.0` |
| `LOG_LEVEL` | Pino log level | No | `info` |
| `DATABASE_URL` | PostgreSQL connection string | **Yes** | — |
| `REDIS_URL` | Redis connection string | **Yes** | — |
| `JWT_SECRET` | HMAC secret for JWTs (min 16 chars) | **Yes** | — |
| `PAYMENT_WEBHOOK_SECRET` | HMAC-SHA256 secret for payment webhooks | No | `whsec_aiopen_r2_test` |
| `EVAL_HOOKS_ENABLED` | Enable `/api/eval/*` seeding endpoints | No | `false` |
| `OFFER_TTL_S` | Rider offer expiration in seconds | No | `30` |
| `RIDER_STALE_S` | Seconds before an un-pinged rider is offline | No | `60` |
| `DISPATCH_RADIUS_M` | Base rider search radius in meters | No | `3000` |
| `BATCHING_ENABLED` | Enable same-restaurant order batching | No | `true` |
| `SURGE_ENABLED` | Expand dispatch radius when demand > supply | No | `true` |
| `RATE_LIMIT_ENABLED` | Enable global Redis fixed-window rate limiter | No | `true` |
| `RATE_LIMIT_MAX` | Max requests per window per route-group & IP | No | `300` |
| `RATE_LIMIT_WINDOW_S` | Global rate-limit window in seconds | No | `60` |
| `GEMINI_API_KEY` | Google Gemini API key (empty uses fallback) | No | `""` |
| `GEMINI_MODEL` | Gemini model identifier | No | `gemini-3.8-flash` |

---

## 11. Automated Evaluation Compatibility

When `EVAL_HOOKS_ENABLED=true`:
- **Actor Generation (`POST /api/eval/actors`):** Seeds `riders`, `restaurants`, and `customers`, places riders within 500m of `near` in `riders:geo` and `riders:seen`, and returns 24h JWT tokens.
- **Rider Offers (`GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`):** Allows automated harnesses to poll pending offers and accept them concurrently.
- **Payment Webhook (`POST /api/payments/webhook`):** Signed with `scripts/sign-webhook.ts` using `PAYMENT_WEBHOOK_SECRET`; replays return `200 { "duplicate": true }`.
- **Contract Verification:** `npm run verify:contract` runs an end-to-end smoke check against the running API.

---

## 12. Testing

### 12.1 Unit Tests (`tests/unit/`)
Covers pure domain logic and isolated components: state machine transitions, geo/haversine & speed smoothing, ETA calculation, batching priority, HMAC webhook verification, AI support verifier/fallback, env validation, health checks, and rate limiting.

### 12.2 Integration Tests (`tests/integration/`)
Runs against real PostgreSQL and Redis via Testcontainers (`orders.test.ts`, `payments.test.ts`, `tracking.test.ts`).

### 12.3 Concurrency Tests (`tests/race/`)
`dispatch.race.test.ts` hammers parallel workers, simultaneous offer accepts vs. expirations, and capacity contention against real Postgres/Redis containers.

### 12.4 Test Coverage & Quality Gates
- Strict ESLint (`no-any`, `no-floating-promises`) and `tsc --noEmit`.
- 9 unit test files (34 unit tests) plus integration and race suites.

### 12.5 Running Tests
```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration   # Requires Docker
npm run test:race          # Requires Docker
```

---

## 13. Load Testing and Performance

- **Simulation Methodology:** `scripts/simulate.ts` spawns concurrent virtual riders (streaming GPS pings) and virtual orders (placed → paid → accepted → ready → dispatched → delivered), then queries `/api/ops/invariants`.
- **Running the Simulator:**
  ```bash
  npm run simulate -- --orders=200 --riders=100
  ```
- **Metrics Reported:** Assignment counts, p50/p95/p99 dispatch latency, throughput, double-assignment violations (`0` expected), and capacity violations (`0` expected).

---

## 14. Deployment

- **Full Deployment Guide:** See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for step-by-step Railway, Render, optional Vercel, and VPS instructions.
- **Hosting Infrastructure:** Containerized via multi-stage [Dockerfile](Dockerfile) (`builder`, `web-builder`, `runner`) and orchestrated with [docker-compose.yml](docker-compose.yml).
- **Reverse Proxy:** Caddy (`Caddyfile`) proxies `:80`/`:443` to `api:3000` with `flush_interval -1` for SSE.
- **Worker Configuration:** `worker` service runs `ROLE=worker` with `replicas: 2` to validate multi-worker concurrency.
- **Health Checks:** `GET /health` verifies live Postgres and Redis connectivity (`200` ok / `503` degraded).

---

## 15. Observability

- **Structured Logging:** Pino JSON logs with `req.id` (`X-Request-Id` propagation).
- **Metrics:** Prometheus-compatible `GET /metrics` endpoint exposing `tomato_postgres_up`, `tomato_redis_up`, `tomato_orders_active`, `tomato_orders_delivered`, `tomato_riders_online`, and `tomato_invariant_violations_total`.
- **Flight-Recorder Tracing:** `GET /api/ops/orders/:id/timeline` returns the full chronological `order_events` audit trail.
- **Operational Monitoring:** `GET /api/ops/overview`, `GET /api/ops/invariants`, and `GET /api/ops/delays`.

---

## 16. Bonus Features

### 16.1 Order Batching (`BATCHING_ENABLED=true`)
`prioritizeBatchCandidates` in `src/modules/dispatch/domain/batching.ts` prioritizes riders already carrying an active order from the same restaurant whose dropoff is geographically aligned.

### 16.2 Surge-Aware Dispatch (`SURGE_ENABLED=true`)
When waiting `READY` orders exceed free rider slots, `DispatchService` expands the search radius from `DISPATCH_RADIUS_M` (3,000m) to 5,000m and tags `OFFER_CREATED` / `NO_RIDER` events with `surge: true`.

### 16.3 Rate Limiting (`RATE_LIMIT_ENABLED=true`)
Global Redis fixed-window limiter (`createGlobalRateLimitHook`) plus tighter per-route limits (`createRateLimitHook`) on `locations` (120/min) and `support`.

### 16.4 Additional Enhancements
- Baseline HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).
- Full-bleed MapLibre GL JS + OpenStreetMap + OSRM live dispatch UI with 3D tilt, driver de-cluttering, and click-rider-to-view-dropoff.

---

## 17. Engineering Decisions

- **Postgres constraints over distributed locks:** Eliminates lock-lease split-brain; correctness is guaranteed by ACID transactions and partial unique indexes.
- **SSE over WebSockets:** Order tracking is server-to-client; SSE works natively over HTTP/1.1 & HTTP/2 with built-in `Last-Event-ID` reconnection.
- **Redis as rebuildable cache:** Postgres remains the single source of truth; Redis GEO/seen keys can be repopulated without data loss.

---

## 18. Failure Handling

| Failure Mode | Handling Strategy |
| :--- | :--- |
| **Worker Crash** | BullMQ retries the job; Postgres 5s sweeper catches any missed dispatches or expired offers. |
| **Queue Retry / Duplicate Job** | Dispatch transaction re-checks `status === 'READY'`, `rider_id === null`, and `hasPendingOffer` under `FOR UPDATE`. |
| **Database Contention** | Short transactions with no external I/O; strict `orders` → `riders` lock ordering prevents deadlocks. |
| **Rider Disconnection** | `riders:seen` expires riders after `RIDER_STALE_S` (60s) so offline riders are excluded from `GEOSEARCH`. |
| **Redis Rate-Limit Error / LLM Down** | Rate limiter fails open on Redis errors; AI support falls back to deterministic DB-grounded templates. |

---

## 19. Project Structure

```text
Tomato_Backend_Project/
├── docs/decisions/          # Contract assumptions & ADRs
├── migrations/              # PostgreSQL SQL migrations (001_initial.sql)
├── scripts/                 # simulate.ts, verify-contract.ts, sign-webhook.ts
├── src/
│   ├── config/              # Zod-validated env.ts
│   ├── modules/             # auth, dispatch, eval, locations, ops, orders, payments, support, tracking
│   ├── platform/            # db, redis, queue, rate-limit, auth, errors, logger, static
│   ├── app.ts               # Fastify app wiring, hooks, /health, /metrics
│   └── main.ts              # ROLE=api | ROLE=worker entrypoint
├── tests/                   # unit/, integration/, race/
├── web/                     # React + Vite + MapLibre GL JS Dispatch Command Center
├── Caddyfile                # Reverse proxy with SSE flush_interval -1
├── docker-compose.yml       # Full multi-container stack
└── Dockerfile               # Multi-stage build (API + Worker + Web UI)
```

---

## 20. Demo

- **Web Dispatch Console:** `http://localhost` — Click **Seed Fleet** to spawn active riders, **New Order** to create & pay an order, and click any rider on the map to inspect their `Pickup Spot`, `Drop`, and live OSRM route.
- **API & Swagger:** `http://localhost:3000/docs`
- **Live SSE Tracking:**
  ```bash
  curl -N -H "Authorization: Bearer <TOKEN>" http://localhost:3000/api/orders/<ORDER_ID>/track
  ```

---

## 21. Known Limitations

- **Single-city Redis GEO:** `riders:geo` is a single global GEO key; multi-city production requires sharding by `city_id`.
- **Public Map/Routing Endpoints:** `web/` uses public OpenStreetMap tiles and `router.project-osrm.org`, which have fair-use rate limits.
- **Demo Auth in Web UI:** `web/` uses `/api/eval/admin-token` when `EVAL_HOOKS_ENABLED=true` for zero-login local evaluation.

---

## 22. Future Improvements

- Self-hosted OSRM / Valhalla and Protomaps `.pmtiles` for zero-rate-limit routing and vector tiles.
- City/geohash sharding (`riders:geo:{city_id}`) for multi-region scale.
- Real PSP integration (Stripe / Razorpay) with automated refund and rider payout ledgers.
- Multi-stop route optimization for batched orders and full RBAC login in the ops UI.

---

## 23. License

Private / Educational & Evaluation Project.
