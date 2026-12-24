# Architecture — Tomato Live

> **Core Principle:** PostgreSQL owns durable state and safety invariants. Redis owns fast, rebuildable geospatial, pub/sub, rate-limit, and queue state. One codebase runs as two process roles (`ROLE=api` and `ROLE=worker`).

---

## 1. System Topology

```mermaid
flowchart LR
  Client["Web UI (MapLibre + OSRM) / API Clients"] -->|HTTP + SSE| Caddy["Caddy (:80 / :443)<br/>flush_interval -1"]
  Caddy --> API["Fastify API<br/>ROLE=api :3000"]
  API -->|ACID Tx + Outbox| PG[("PostgreSQL 16<br/>Source of Truth")]
  API -->|GEO / PubSub / Rate Limit| Redis[("Redis 7<br/>Fast Rebuildable State")]
  API -->|Enqueue Jobs| Bull["BullMQ Queues"]
  Bull --> W1["Worker 1<br/>ROLE=worker"]
  Bull --> W2["Worker 2<br/>ROLE=worker"]
  W1 -->|GEOSEARCH| Redis
  W2 -->|GEOSEARCH| Redis
  W1 -->|FOR UPDATE + Constraints| PG
  W2 -->|FOR UPDATE + Constraints| PG
  W1 -->|Outbox Relay: order:id| Redis
  API -->|Grounded Context| LLM["Gemini LLM<br/>(Template Fallback)"]
```

### One Codebase, Two Process Roles
| Role | Entrypoint | Responsibilities |
| :--- | :--- | :--- |
| **`ROLE=api`** | `src/main.ts` → `buildApp()` | Fastify REST API, Zod validation, Swagger `/docs`, SSE `/api/orders/:id/track`, `/health`, `/metrics`, Redis rate limiter, and serving `web/dist`. |
| **`ROLE=worker`** | `src/main.ts` → `dispatch-worker.ts` | BullMQ consumers for `dispatch` and `expire-offer` jobs plus a 5-second Postgres sweeper (stale rider cleanup, overdue offers, orphaned `READY` orders, outbox relay). |

Running multiple worker replicas (`replicas: 2` in `docker-compose.yml`) exercises concurrent dispatch by default.

---

## 2. Module Boundaries

Every feature lives under `src/modules/<feature>/`:

- **`routes.ts`** — Zod request/response schemas and HTTP glue. Zero business logic.
- **`service.ts`** — Business workflows, authorization checks, and transaction boundaries.
- **`repository.ts`** — Parameterized SQL queries and atomic DB updates.
- **`schemas.ts`** — Shared Zod schemas.
- **`domain/`** — Pure functions with zero I/O (`state-machine.ts`, `geo.ts`, `batching.ts`, `eta.ts`, `signature.ts`, `classifier.ts`, `verifier.ts`).

Modules communicate through service interfaces (never by importing another module's repository directly). Shared infrastructure lives in `src/platform/` (`db.ts`, `redis.ts`, `queue.ts`, `auth.ts`, `rate-limit.ts`, `errors.ts`, `logger.ts`, `static.ts`).

---

## 3. Data Model & Database Invariants

```mermaid
erDiagram
  users ||--o| restaurants : "is"
  users ||--o| riders : "is"
  users ||--o{ orders : "places"
  restaurants ||--o{ orders : "fulfills"
  riders ||--o{ orders : "delivers"
  orders ||--o{ offers : "has"
  riders ||--o{ offers : "receives"
  orders ||--o{ order_events : "records"
  users ||--o{ idempotency_keys : "owns"
```

All safety invariants live in [migrations/001_initial.sql](migrations/001_initial.sql):

| Invariant | Database Enforcement |
| :--- | :--- |
| At most one active offer per order | `CREATE UNIQUE INDEX one_pending_offer ON offers(order_id) WHERE status = 'PENDING'` |
| At most one accepted offer per order | `CREATE UNIQUE INDEX one_accepted_offer ON offers(order_id) WHERE status = 'ACCEPTED'` |
| Rider load never negative or above capacity | `CHECK (load >= 0 AND load <= capacity)` on `riders` |
| Valid order & payment states | `CHECK (status IN (...))` and `CHECK (payment_status IN (...))` on `orders` |
| Idempotent order creation | `PRIMARY KEY (customer_id, key)` on `idempotency_keys` with `request_hash` |
| Idempotent payment webhooks | `event_id text PRIMARY KEY` on `webhook_events` |
| Flight-recorder audit trail | Every mutation appends to `order_events` in the same Postgres transaction |

---

## 4. Walkthrough Deep Dives

### 4.1 How Double Assignment Is Prevented
We enforce single assignment with **defense in depth** — never relying on in-memory flags or distributed locks:

1. **Global lock ordering (`orders` → `offers`/`riders`):** Every dispatch, accept, and expire transaction calls `lockOrderForDispatch(client, orderId)` (`SELECT ... FROM orders WHERE id = $1 FOR UPDATE`) **first**. Because all competing transactions contend on the same `orders` row first, deadlocks between order locks and rider locks are eliminated.
2. **No external I/O inside transactions:** Redis `GEOSEARCH`, HTTP calls, and LLM calls happen *before* or *after* `db.withTransaction(...)`. Transactions stay sub-millisecond.
3. **Atomic capacity reservation:** Claiming a rider slot runs a single conditional update:
   ```sql
   UPDATE riders SET load = load + 1 WHERE id = $1 AND load < capacity RETURNING id
   ```
   Two concurrent orders competing for a rider's last slot cannot both succeed.
4. **Partial unique indexes as the final backstop:** Even if a bug bypassed application checks, `one_pending_offer` and `one_accepted_offer` make double-offering or double-assigning an order physically impossible in PostgreSQL.
5. **Re-check on job retry:** When a BullMQ job retries, `dispatchOrder` locks the order and re-checks `status === 'READY'`, `rider_id === null`, and `hasPendingOffer`.

**Key files:** [src/modules/dispatch/service.ts](src/modules/dispatch/service.ts), [src/modules/dispatch/repository.ts](src/modules/dispatch/repository.ts), [migrations/001_initial.sql](migrations/001_initial.sql).

### 4.2 What Happens When a Rider Accepts After Timeout
Offer expiration is a classic race condition: a rider clicks *Accept* at the exact millisecond the 30-second TTL fires. We handle it deterministically using PostgreSQL's real wall clock:

1. **Offer creation sets `expires_at` using `clock_timestamp()`:**
   ```sql
   expires_at = clock_timestamp() + ($6 || ' seconds')::interval
   ```
   Unlike `now()`, `clock_timestamp()` advances during transaction execution and lock waits, so waiting on a row lock cannot extend an expired offer.
2. **Both `acceptOffer` and `expireOffer` lock the `orders` row first**, serializing the race.
3. **If `acceptOffer` acquires the lock after `expires_at`:** `acceptOfferAtomic` runs:
   ```sql
   UPDATE offers
   SET status = 'ACCEPTED'
   WHERE id = $1
     AND rider_id = $2
     AND status = 'PENDING'
     AND expires_at > clock_timestamp()
   RETURNING order_id
   ```
   Zero rows are updated. A follow-up check sees `status = 'EXPIRED'` or `expires_at <= clock_timestamp()`, returns `{ outcome: 'EXPIRED' }`, and the API responds with **`409 OFFER_EXPIRED`**.
4. **If `expireOffer` acquires the lock first** (from the BullMQ delayed job or the 5-second sweeper): it marks the offer `EXPIRED`, atomically decrements `riders.load` (`WHERE load > 0`), records the `order_events` entry, and re-enqueues `dispatch` for the next closest untried rider.
5. **If `acceptOffer` wins before `expires_at`:** `offers.status` becomes `ACCEPTED`, `orders.rider_id` is set, and the delayed expiry job becomes a harmless no-op (`status = 'PENDING'` no longer matches).

### 4.3 How Location Writes Scale
High-frequency GPS pings are isolated completely from PostgreSQL:

1. **Zero Postgres writes per ping:** `POST /api/riders/:id/location` writes only to Redis.
2. **Single pipelined Redis round trip:** `LocationsService.recordPing` batches four commands in one `redis.pipeline()`:
   - `GEOADD riders:geo <lng> <lat> <riderId>` — updates the spatial index (sorted set / geohash).
   - `ZADD riders:seen <nowMs> <riderId>` — updates heartbeat freshness timestamp.
   - `HSET rider:<id> lat lng speed_mps updated_at` — caches position and EMA-smoothed speed.
   - `PUBLISH order:<orderId> <payload>` — fans out only to active orders in `rider:<id>:orders`.
3. **Fast nearest-rider queries + offline detection:** Dispatch queries `GEOSEARCH riders:geo FROMLONLAT ... BYRADIUS ... ASC COUNT 20 WITHDIST`, then pipelines a single `ZMSCORE riders:seen` call to drop any rider older than `RIDER_STALE_S` (60s).
4. **Sweeper cleanup:** Every 5 seconds, the worker removes stale riders from both `riders:geo` and `riders:seen` with `ZREM`.
5. **SSE backpressure:** The tracking stream throttles `rider_location` events to at most 1/sec per client.
6. **How to scale further:**
   - Shard `riders:geo` and `riders:seen` by city or geohash prefix (`riders:geo:{city_id}`).
   - Run Redis Cluster with hash tags per city so `GEOSEARCH` stays single-slot.
   - Add client-side adaptive ping intervals (e.g., 2–3s when moving, 15s when idle).
   - Sample/batch historical breadcrumbs asynchronously to object storage or TimescaleDB only if replay analytics are needed.

**Key file:** [src/modules/locations/service.ts](src/modules/locations/service.ts).

---

## 5. Order State Machine & Idempotency

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant
  ACCEPTED --> READY: restaurant (triggers dispatch)
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider (frees rider load)
  PLACED --> CANCELLED: customer / restaurant / admin
  ACCEPTED --> CANCELLED: customer / restaurant / admin
  READY --> CANCELLED: customer / restaurant / admin (frees rider load)
```

- Pure transition rules live in [src/modules/orders/domain/state-machine.ts](src/modules/orders/domain/state-machine.ts).
- Illegal transitions and unauthorized roles are rejected before state mutation.
- `POST /api/orders` requires an `Idempotency-Key` header. We store `(customer_id, key, request_hash, status_code, response)` in `idempotency_keys`:
  - Same key + same payload hash → replays the original response without creating a duplicate order.
  - Same key + different payload hash → returns `409`.

---

## 6. Real-Time Tracking & ETA

- Endpoint: `GET /api/orders/:id/track` (accepts `Authorization: Bearer` or `?token=` for browser `EventSource`).
- On connect, `TrackingService` sends a `snapshot` (current status, rider position, deterministic ETA) and replays any `order_events` after `Last-Event-ID`.
- Live updates arrive via Redis Pub/Sub (`order:{id}`), backed by the Postgres outbox relay (`order_events.published_at IS NULL`) so no state event is lost even if Redis blips.
- ETA is computed purely in [src/modules/tracking/domain/eta.ts](src/modules/tracking/domain/eta.ts) using haversine distance and EMA-smoothed rider speed (clamped to realistic bounds, falling back to `DEFAULT_SPEED_MPS`).
- Reverse proxy (`Caddyfile`) sets `flush_interval -1` to disable response buffering for SSE.

---

## 7. Payment Webhook Security

`POST /api/payments/webhook` validates every incoming webhook before touching order state:
1. **Timestamp replay guard:** Rejects stale or future timestamps outside `±300s` (`400`).
2. **HMAC-SHA256 verification:** Constant-time comparison (`crypto.timingSafeEqual`) against `PAYMENT_WEBHOOK_SECRET` using [src/modules/payments/domain/signature.ts](src/modules/payments/domain/signature.ts). Invalid/missing signatures return `401`.
3. **Amount integrity check:** Verifies `data.amount === order.total` (integer unit); mismatch returns `422`.
4. **Deduplication:** Inserts `event_id` into `webhook_events` inside the same Postgres transaction. Replayed `event_id`s return `200 { "duplicate": true }` with zero mutation (documented in [docs/decisions/001-contract-assumptions.md](docs/decisions/001-contract-assumptions.md)).

---

## 8. AI Customer Support Grounding

`POST /api/support/ask` prevents hallucinated order statuses:
1. Classifies the user question with a pure classifier ([src/modules/support/domain/classifier.ts](src/modules/support/domain/classifier.ts)).
2. Reads the authoritative order state, `order_events` timeline, and live rider ETA from PostgreSQL / Redis.
3. Calls `GeminiLlmProvider` (behind the `LlmProvider` interface) with **only** grounded facts.
4. Runs a pure response verifier ([src/modules/support/domain/verifier.ts](src/modules/support/domain/verifier.ts)) to ensure the model never invents a status or contradicts DB facts.
5. If Gemini is unconfigured (`GEMINI_API_KEY=""`), times out, or fails verification, falls back seamlessly to a deterministic template response.

---

## 9. Failure Handling & Recovery

| Failure | What Happens |
| :--- | :--- |
| **Worker crashes mid-dispatch** | BullMQ retries the job; DB transactions roll back cleanly; 5s sweeper catches missed offers or orders. |
| **Redis delayed job lost** | 5s sweeper queries Postgres for overdue `PENDING` offers (`expires_at <= clock_timestamp()`) and `READY` orders without active offers. |
| **Rider goes silent before pickup** | After a 90s grace period, sweeper revokes the assignment, frees `riders.load`, and re-dispatches. |
| **Rider goes silent after pickup** | Sweeper records a `RIDER_OFFLINE` event without revoking food custody. |
| **Redis pub/sub blip** | State transitions remain in `order_events` with `published_at IS NULL`; outbox relay publishes them on the next tick. |
| **Rate limiter Redis error** | Rate limiter fails open so transient Redis hiccups do not take down API traffic. |
| **LLM unavailable** | Support endpoint falls back to deterministic DB-grounded templates. |

---

## 10. Evaluation Checklist Map

| Area | Points | Where Implemented |
| :--- | :--- | :--- |
| **API design & auth** | 10 | Fastify + Zod, JWT RBAC (`src/platform/auth.ts`), unified error envelope (`src/platform/errors.ts`), Swagger `/docs` |
| **State machine & idempotency** | 15 | `src/modules/orders/domain/state-machine.ts`, `idempotency_keys` table |
| **Location store** | 10 | `src/modules/locations/service.ts` (`riders:geo`, `riders:seen`, pipelined writes, stale eviction) |
| **Dispatch under concurrency** | 20 | `src/modules/dispatch/` (`FOR UPDATE`, `orders → riders`, `one_pending_offer`, `one_accepted_offer`, `CHECK (load <= capacity)`) |
| **Realtime tracking & ETA** | 15 | `src/modules/tracking/` (SSE, `Last-Event-ID`, outbox relay, EMA speed + deterministic ETA) |
| **Payment webhook** | 10 | `src/modules/payments/` (HMAC-SHA256, ±300s guard, `webhook_events` dedup) |
| **AI support** | 10 | `src/modules/support/` (grounded DB context, verifier, template fallback) |
| **Engineering** | 10 | Strict TS, ESLint, Vitest unit/integration/race tests, Dockerfile, Compose, Caddy, `/health`, `/metrics` |
| **Bonus** | +30 | Same-restaurant batching, surge-aware radius expansion, Redis rate limiting, MapLibre + OSRM live dispatch UI |
