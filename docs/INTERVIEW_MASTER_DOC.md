# Tomato Live — Master Interview & AI Walkthrough Document

> **Purpose:** The single, exhaustive, codebase-grounded reference covering every architectural decision, SQL query, concurrency mechanism, Redis structure, security control, AI grounding layer, failure mode, trade-off, known limitation, and potential interviewer question about **Tomato Live**. Every file path, function name, table, constraint, formula, and error code in this document is taken directly from the repository.

---

## Table of Contents

1. [Executive Summary & Elevator Pitches](#1-executive-summary--elevator-pitches)
2. [Project Architecture & Module Boundaries](#2-project-architecture--module-boundaries)
3. [Database Schema & Postgres-Enforced Invariants](#3-database-schema--postgres-enforced-invariants)
4. [Redis Architecture & Key Inventory](#4-redis-architecture--key-inventory)
5. [Concurrency & Dispatch Engine (Deep Dive)](#5-concurrency--dispatch-engine-deep-dive)
6. [Bonus Dispatch Optimizations (Batching & Surge)](#6-bonus-dispatch-optimizations-batching--surge)
7. [Order State Machine & Idempotency](#7-order-state-machine--idempotency)
8. [Location Ingestion, Speed Smoothing & Scaling](#8-location-ingestion-speed-smoothing--scaling)
9. [Real-Time Tracking (SSE) & Deterministic ETA](#9-real-time-tracking-sse--deterministic-eta)
10. [Payment Webhook Security & Reliability](#10-payment-webhook-security--reliability)
11. [Grounded AI Customer Support & Delay Classifier](#11-grounded-ai-customer-support--delay-classifier)
12. [Authentication, Authorization, Rate Limiting & Security](#12-authentication-authorization-rate-limiting--security)
13. [Observability, Ops Audit & Failure-Mode Matrix](#13-observability-ops-audit--failure-mode-matrix)
14. [Frontend Dispatch Command Center (`web/`)](#14-frontend-dispatch-command-center-web)
15. [Testing Strategy, Race Tests, Scripts & CI](#15-testing-strategy-race-tests-scripts--ci)
16. [Contract Assumptions, ADRs & Notable Engineering Fixes](#16-contract-assumptions-adrs--notable-engineering-fixes)
17. [Deployment, Docker & Production Topology](#17-deployment-docker--production-topology)
18. [Exhaustive Interview & AI Walkthrough Q&A Bank](#18-exhaustive-interview--ai-walkthrough-qa-bank)
19. [Honest Limitations & What I Would Improve Next](#19-honest-limitations--what-i-would-improve-next)
20. [One-Page Rapid-Recall Cheat Sheet](#20-one-page-rapid-recall-cheat-sheet)

---

## 1. Executive Summary & Elevator Pitches

### The 30-Second Pitch
**Tomato Live** is a real-time food delivery dispatch, live tracking, and concurrency engine built with TypeScript (strict), Fastify 5, PostgreSQL 16, Redis 7, BullMQ, and a React 19 + MapLibre GL JS command center. Its core design principle is a **"flight recorder" architecture**: PostgreSQL owns all durable state and hard safety invariants (no double assignment, no over-capacity riders, transactional `order_events` audit log), while Redis owns fast, rebuildable geospatial, pub/sub, rate-limit, and queue state.

### The 2-Minute Pitch (System Walkthrough)
Real-time delivery backends break under concurrency in four classic ways:
1. **Double assignment** when parallel dispatch workers try to offer/assign the same order simultaneously.
2. **Capacity leaks & accept/expire races** when two orders claim a rider's last slot, or a rider clicks *Accept* at the exact millisecond an offer expires.
3. **Duplicate mutations & replayed webhooks** from retried clients or forged/replayed payment events.
4. **Database overload from GPS pings & hallucinated AI support** from naive writes or ungrounded LLMs.

Tomato Live solves all four with defense in depth:
- **Single-order safety:** Global lock order `orders` → `offers`/`riders` using `SELECT ... FOR UPDATE`, zero network/Redis calls inside Postgres transactions, atomic conditional updates (`WHERE load < capacity`, `WHERE expires_at > clock_timestamp()`), and PostgreSQL partial unique indexes (`one_pending_offer`, `one_accepted_offer`).
- **Crash recovery:** Every mutation writes an `order_events` row in the same transaction (transactional outbox). A 5-second sweeper in the worker process cleans stale riders, expires overdue offers, re-queues stranded `READY` orders, handles silent riders, and relays unpublished events to Redis Pub/Sub.
- **Scale & low latency:** GPS pings never touch Postgres — they run in a single pipelined Redis round trip (`GEOADD`, `ZADD`, `HSET`, `PUBLISH`). Tracking streams over SSE with `Last-Event-ID` replay, subscribe-before-snapshot ordering, and 1/sec throttling.
- **Security & grounding:** Payment webhooks preserve raw request bytes before JSON parsing, verify HMAC-SHA256 with `timingSafeEqual`, enforce a `±300s` replay window, verify integer amounts, and deduplicate via `webhook_events`. AI support uses Gemini function calling over 4 read-only DB/Redis tools, checks responses with a pure status verifier, and falls back deterministically to templates if unconfigured, timed out, or invalid.

### The 5-Minute Walkthrough Agenda (If Interviewer Says "Walk Me Through It")
1. **Topology:** One codebase, two process roles (`ROLE=api` and `ROLE=worker`) behind Caddy (`flush_interval -1`).
2. **Database invariants:** Show `migrations/001_initial.sql` — partial unique indexes + `CHECK (load >= 0 AND load <= capacity)` + `order_events` outbox.
3. **Dispatch lifecycle:** Trace `ORDER_READY` → BullMQ → `GEOSEARCH` + `ZMSCORE` (outside tx) → `FOR UPDATE` on `orders` → `reserveRiderSlot` → `insertPendingOffer` (with `clock_timestamp()`) → delayed `expire` job.
4. **Race condition:** Walk through `acceptOffer` vs `expireOffer` hitting the same row lock and why `clock_timestamp()` beats `now()`.
5. **Realtime + Payments + AI:** Briefly trace SSE subscribe-before-snapshot, raw-body HMAC webhook parser, and grounded AI verifier + template fallback.
6. **Verification:** Mention real Testcontainers race tests (`tests/race/dispatch.race.test.ts`), `/api/ops/invariants`, and the load simulator (`scripts/simulate.ts`).

---

## 2. Project Architecture & Module Boundaries

### System Topology

```mermaid
flowchart LR
  Client["Web UI (React 19 + MapLibre + OSRM) / API Clients"] -->|HTTP + SSE| Caddy["Caddy (:80/:443)<br/>flush_interval -1"]
  Caddy --> API["Fastify 5 API<br/>ROLE=api :3000"]
  API -->|ACID Tx + Outbox| PG[("PostgreSQL 16<br/>Source of Truth")]
  API -->|GEO / PubSub / Rate Limit| Redis[("Redis 7<br/>Fast Rebuildable State")]
  API -->|Enqueue Jobs| Bull["BullMQ (dispatch-queue)"]
  Bull --> W1["Worker 1<br/>ROLE=worker"]
  Bull --> W2["Worker 2<br/>ROLE=worker"]
  W1 -->|GEOSEARCH + ZMSCORE| Redis
  W2 -->|GEOSEARCH + ZMSCORE| Redis
  W1 -->|FOR UPDATE + Constraints| PG
  W2 -->|FOR UPDATE + Constraints| PG
  W1 -->|Outbox Relay: order:id| Redis
  API -->|Function Calling| Gemini["Gemini LLM<br/>(Template Fallback)"]
```

### One Codebase, Two Process Roles
Configured via `ROLE` in `src/config/env.ts` and executed in `src/main.ts`:

| Role | Entrypoint | Responsibilities |
| :--- | :--- | :--- |
| **`ROLE=api`** | `buildApp()` in `src/app.ts` | Fastify REST API, Zod validation/serialization, Swagger `/docs`, SSE `/api/orders/:id/track`, `/health`, `/metrics`, Redis rate limiter, security headers, serving built SPA from `web/dist` (`src/platform/static.ts`). |
| **`ROLE=worker`** | `startDispatchWorker()` in `src/workers/dispatch-worker.ts` | BullMQ `Worker` (`concurrency: 10`) consuming `dispatch` and `expire` jobs from `dispatch-queue`, plus a 5-second `setInterval` sweeper (`dispatchService.runSweeperTick()`). |

In `docker-compose.yml`, the `worker` service runs with `replicas: 2` so concurrent dispatch happens naturally even in local development.

### Feature-Oriented Module Boundaries (`AGENTS.md` Standards)
Every feature lives under `src/modules/<feature>/` with strict separation of concerns:

| Layer | Responsibility | Rule |
| :--- | :--- | :--- |
| **`routes.ts`** | Zod input/output schemas, auth preHandlers, HTTP status codes | Zero business logic |
| **`service.ts`** | Business workflows, authorization, transaction boundaries | Coordinates repository + external hooks |
| **`repository.ts`** | Parameterized SQL queries & atomic DB updates | No cross-module repository imports |
| **`schemas.ts`** | Shared Zod schemas (also generate OpenAPI docs) | Single source of truth for validation + docs |
| **`domain/`** | Pure functions with **zero I/O** | Deterministic, trivially unit-testable |

**All 9 modules:**
1. `auth` — registration, login, password hashing, JWT issuing
2. `eval` — evaluation actor seeding (`/api/eval/actors`, `/api/eval/admin-token`), gated by `EVAL_HOOKS_ENABLED`
3. `orders` — idempotent order creation, state machine (`domain/state-machine.ts`), lifecycle hooks
4. `payments` — raw-body HMAC webhook verification (`domain/signature.ts`), deduplication, `mock/pay`
5. `locations` — pipelined Redis GPS ingestion, `GEOSEARCH`, `ZMSCORE` freshness, stale eviction
6. `dispatch` — candidate matching, batching (`domain/batching.ts`), geo math (`domain/geo.ts`), atomic offer/accept/expire, 5s sweeper, outbox relay
7. `tracking` — SSE live stream, `Last-Event-ID` replay, deterministic ETA (`domain/eta.ts`)
8. `support` — grounded AI assistant (`llm.ts`), delay classifier (`domain/classifier.ts`), pure response verifier & templates (`domain/verifier.ts`)
9. `ops` — SQL invariant audits, order timeline, delay overview, live dashboard snapshot

**Platform Layer (`src/platform/`):**
- `db.ts` — `pg.Pool` wrapper (`max: 20`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`), `withTransaction()` (`BEGIN` / `COMMIT` / `ROLLBACK` / `release()`).
- `redis.ts` — `ioredis` factory (`maxRetriesPerRequest: null` for BullMQ compatibility) & health check.
- `queue.ts` — `DispatchQueue` wrapping BullMQ `dispatch-queue`.
- `auth.ts` — `jose` HS256 JWT sign/verify, `createAuthenticateHook` (with optional `?token=` for SSE), `requireRole()`.
- `rate-limit.ts` — global and per-route Redis fixed-window rate limiters.
- `errors.ts` — `AppError` and consistent error envelope formatter.
- `logger.ts` — Fastify/Pino structured logger options.
- `migrate.ts` — SQL migration runner applying `migrations/001_initial.sql`.
- `static.ts` — serves `web/dist` SPA from the same origin.

### Why These Technology Choices?

| Choice | Why Chosen | Alternative Considered |
| :--- | :--- | :--- |
| **PostgreSQL 16** | Strong ACID transactions, row-level `FOR UPDATE` locks, partial unique indexes, `CHECK` constraints, `clock_timestamp()`, `jsonb` | MongoDB (weaker multi-doc invariants), MySQL (no partial unique indexes) |
| **Redis 7** | Native `GEOADD`/`GEOSEARCH`, sorted sets for heartbeat freshness, Pub/Sub for SSE fan-out, atomic `INCR` for rate limits | Postgres/PostGIS for GPS (too many writes per second at scale) |
| **BullMQ 5** | Redis-backed persistent queues with delayed jobs, concurrency control, automatic retries, clean Node/TS ergonomics | Raw `setTimeout` (lost on crash), Kafka (overkill for delayed offer expiry) |
| **Fastify 5 + Zod** | High throughput, native plugin encapsulation (critical for raw-body webhook parsing), schema-driven OpenAPI via `fastify-type-provider-zod` | Express (no built-in encapsulation, weaker TS/schema story) |
| **SSE** | Server→client unidirectional updates fit delivery tracking natively; auto-reconnection with `Last-Event-ID`; works over plain HTTP/1.1 & HTTP/2 | WebSockets (bidirectional overhead, harder proxy/reconnect semantics) |
| **`pg` (raw SQL)** | Complete control over `FOR UPDATE`, `clock_timestamp()`, partial indexes, atomic `UPDATE ... WHERE ... RETURNING`, zero ORM surprises | Prisma/TypeORM (abstract away locking & conditional update semantics) |
| **`jose` (JWT)** | Lightweight, standards-compliant, modern Web Crypto API support, strict `algorithms: ['HS256']` enforcement | `jsonwebtoken` (older API, fewer modern defaults) |
| **Vitest + Testcontainers** | Fast ESM TS testing; real Postgres 16 and Redis 7 containers catch real SQL/lock/constraint bugs instead of lying mocks | Mocked DB repos (cannot prove concurrency safety or unique indexes) |

---

## 3. Database Schema & Postgres-Enforced Invariants

Source: `migrations/001_initial.sql`

### ER Diagram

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

### Every Table, Column & Constraint

#### `users`
- `id uuid PRIMARY KEY`
- `role text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin'))`
- `email text UNIQUE`
- `password_hash text`

#### `restaurants`
- `id uuid PRIMARY KEY REFERENCES users(id)`
- `lat double precision NOT NULL`
- `lng double precision NOT NULL`
- `prep_seconds int NOT NULL DEFAULT 600` (10 minutes default)

#### `riders`
- `id uuid PRIMARY KEY REFERENCES users(id)`
- `capacity int NOT NULL CHECK (capacity > 0)`
- `load int NOT NULL DEFAULT 0`
- `CHECK (load >= 0 AND load <= capacity)` — **Hard DB guarantee:** a rider's load can never go negative or exceed capacity.

#### `orders`
- `id uuid PRIMARY KEY`
- `customer_id uuid NOT NULL REFERENCES users(id)`
- `restaurant_id uuid NOT NULL REFERENCES restaurants(id)`
- `rider_id uuid REFERENCES riders(id)`
- `status text NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'))`
- `payment_status text NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING', 'PAID', 'REFUND_REQUIRED'))`
- `total bigint NOT NULL CHECK (total >= 0)` — **Integer currency units** (no floating-point rounding bugs).
- `items jsonb NOT NULL`
- `drop_lat double precision`, `drop_lng double precision` (nullable)
- `created_at timestamptz NOT NULL DEFAULT now()`
- `ready_at timestamptz` (set once when transitioning to `READY`: `COALESCE(ready_at, now())`)
- Index: `idx_orders_status_rider ON orders(status, rider_id)`

#### `offers`
- `id uuid PRIMARY KEY`
- `order_id uuid NOT NULL REFERENCES orders(id)`
- `rider_id uuid NOT NULL REFERENCES riders(id)`
- `status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'REVOKED'))`
- `distance_m int`
- `round int NOT NULL DEFAULT 1`
- `expires_at timestamptz NOT NULL`
- `created_at timestamptz NOT NULL DEFAULT now()`
- **Critical Partial Unique Indexes:**
  - `CREATE UNIQUE INDEX one_pending_offer ON offers(order_id) WHERE status = 'PENDING';`
  - `CREATE UNIQUE INDEX one_accepted_offer ON offers(order_id) WHERE status = 'ACCEPTED';`
- Index: `idx_offers_rider_status ON offers(rider_id, status)`

> **Why partial unique indexes?** An order can have many historical `EXPIRED`, `CANCELLED`, or `REVOKED` offers over time (multi-round dispatch), so a plain `UNIQUE(order_id)` won't work. Partial unique indexes enforce that at any instant, an order has **at most one `PENDING` offer** and **at most one `ACCEPTED` offer** directly inside PostgreSQL's B-tree index.

#### `order_events` (Flight Recorder + Transactional Outbox)
- `id bigserial PRIMARY KEY` — strictly monotonic ID used for SSE `Last-Event-ID` replay.
- `order_id uuid NOT NULL REFERENCES orders(id)`
- `type text NOT NULL` (e.g. `ORDER_PLACED`, `PAYMENT_SUCCEEDED`, `PAYMENT_REFUND_REQUIRED`, `ORDER_ACCEPTED`, `ORDER_READY`, `OFFER_CREATED`, `OFFER_EXPIRED`, `OFFER_ACCEPTED`, `RIDER_ASSIGNED`, `OFFER_REVOKED`, `RIDER_OFFLINE`, `NO_RIDER`, `ORDER_PICKED_UP`, `ORDER_DELIVERED`, `ORDER_CANCELLED`)
- `data jsonb NOT NULL`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `published_at timestamptz` — `NULL` until relayed to Redis Pub/Sub by the outbox relay.
- Index: `idx_order_events_order_id ON order_events(order_id, id)`

#### `idempotency_keys`
- `customer_id uuid NOT NULL`
- `key text NOT NULL`
- `request_hash text NOT NULL` (SHA-256 of JSON request body)
- `order_id uuid`, `status_code int`, `response jsonb`
- `PRIMARY KEY (customer_id, key)` — scoped per customer so two different customers can safely use the same key string.

#### `webhook_events`
- `event_id text PRIMARY KEY`
- `received_at timestamptz NOT NULL DEFAULT now()`

---

## 4. Redis Architecture & Key Inventory

In `docker-compose.yml`, Redis runs with:
`redis-server --appendonly yes --maxmemory-policy noeviction`
- `--appendonly yes` persists BullMQ jobs and state across restarts.
- `--maxmemory-policy noeviction` is **critical for BullMQ** — evicting queue keys silently drops dispatch or expiry jobs.

| Key Pattern | Redis Type | Purpose | Written By | TTL / Cleanup |
| :--- | :--- | :--- | :--- | :--- |
| `riders:geo` | Sorted Set (GEO) | Spatial index of online riders (`lng, lat -> riderId`) | `LocationsService.recordPing` (`GEOADD`) | Stale riders removed by sweeper (`ZREM`) every 5s |
| `riders:seen` | Sorted Set | Heartbeat epoch ms (`riderId -> nowMs`) | `LocationsService.recordPing` (`ZADD`) | Stale riders removed by sweeper (`ZREM`) every 5s |
| `rider:{id}` | Hash | Latest `{ lat, lng, speed_mps, updated_at }` | `LocationsService.recordPing` (`HSET`) | Overwritten on each ping |
| `rider:{id}:orders` | Set | Active `orderId`s assigned to this rider | `attachRiderToOrder` (`SADD`) / `detachRiderFromOrder` (`SREM`) | Cleaned on revoke/completion |
| `order:{id}` | Pub/Sub Channel | Live `rider_location` and relayed `order_events` | `LocationsService`, `OrdersService`, outbox relay | Ephemeral Pub/Sub |
| `ratelimit:{prefix}:{actorKey}:{bucket}` | String (Counter) | Per-route fixed-window counter (`locations`: 120/min, `support`: 60/min) | `createRateLimitHook` (`INCR`) | `EXPIRE windowSeconds + 5` |
| `ratelimit:global:{routeGroup}:{actorKey}:{windowId}` | String (Counter) | Global fixed-window counter (default 300/60s) | `createGlobalRateLimitHook` (`INCR`) | `EXPIRE windowSeconds + 5` |
| `bull:dispatch-queue:*` | BullMQ Keys | Pending, delayed, active, failed `dispatch` & `expire` jobs | `DispatchQueue` / `Worker` | `removeOnComplete: true`, `removeOnFail: 100` |

### Why Separate `riders:geo` and `riders:seen`?
Redis GEO keys do **not** support per-member TTLs (only key-level TTL). Storing heartbeat timestamps in a companion sorted set (`riders:seen`) lets us:
1. Run `GEOSEARCH riders:geo ... BYRADIUS ... ASC COUNT 20 WITHDIST`.
2. Batch-check freshness in **one** round trip via `ZMSCORE riders:seen ...ids`.
3. Drop anyone older than `RIDER_STALE_S` (default `60s`).
4. Periodically clean up stale entries from both sets using `ZRANGEBYSCORE riders:seen -inf <cutoff>` + pipelined `ZREM`.

### What Happens If Redis Is Wiped?
PostgreSQL is unaffected. Riders automatically reappear in `riders:geo` and `riders:seen` on their next GPS ping, active `order_events` are re-read from Postgres via SSE `snapshot` / `Last-Event-ID`, and the 5-second sweeper re-queues any `READY` orders needing dispatch and expires any overdue `PENDING` offers.

---

## 5. Concurrency & Dispatch Engine (Deep Dive)

Source: `src/modules/dispatch/service.ts`, `src/modules/dispatch/repository.ts`, `src/workers/dispatch-worker.ts`

### Defense in Depth Against Double Assignment (5 Layers)

1. **Global Lock Ordering (`orders` → `offers`/`riders`):**
   Every transaction that mutates order assignment (`dispatchOrder`, `acceptOffer`, `expireOffer`, `revokeStaleRiderBeforePickup`, `OrdersService.updateStatus`) acquires `SELECT ... FROM orders WHERE id = $1 FOR UPDATE` **first**. Because competing transactions always contend on the same `orders` row first, lock-order inversion deadlocks between `orders` and `riders`/`offers` are prevented.
2. **Zero External I/O Inside Transactions:**
   Redis `GEOSEARCH`, `findActiveSameRestaurantOrders`, BullMQ enqueueing, and LLM calls happen **strictly before or after** `db.withTransaction(...)`. Postgres row locks are held for sub-millisecond SQL only.
3. **Atomic Conditional Capacity Reservation:**
   ```sql
   UPDATE riders
   SET load = load + 1
   WHERE id = $1 AND load < capacity
   RETURNING id
   ```
   If two orders concurrently pick the same rider with 1 slot left, Postgres serializes the row update on `riders`: the first gets `RETURNING id`, the second gets 0 rows and simply moves to the next candidate in the loop.
4. **Partial Unique Indexes as Final Backstop:**
   `one_pending_offer` and `one_accepted_offer` make it physically impossible for even a buggy application layer to create two active offers or two accepted offers for the same order.
5. **Re-Check State Inside the Lock:**
   Even if 50 duplicate BullMQ jobs arrive for the same order, `dispatchOrder` checks inside the `FOR UPDATE` transaction:
   - `order.status === 'READY'`
   - `order.rider_id === null`
   - `!await this.repo.hasPendingOffer(client, orderId)`
   The other 49 immediately return `{ action: 'STOP' }`.

### The Accept vs. Expire Race Condition (`clock_timestamp()` Deep Dive)

**Why `clock_timestamp()` instead of `now()`?**
In PostgreSQL, `now()` (alias for `transaction_timestamp()`) returns the timestamp when the **transaction began**. If Transaction A waits 500 ms for a row lock held by Transaction B, `now()` is frozen in the past — meaning an offer that expired *while waiting for the lock* would wrongly look valid!
`clock_timestamp()` returns the **real current wall-clock time** at the moment the SQL statement executes.

Both `insertPendingOffer`, `acceptOfferAtomic`, and `expireOfferAtomic` use `clock_timestamp()`:

```sql
-- Creating offer (insertPendingOffer)
INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, expires_at)
VALUES ($1, $2, $3, 'PENDING', $4, $5, clock_timestamp() + ($6 || ' seconds')::interval)

-- Accepting offer (acceptOfferAtomic)
UPDATE offers
SET status = 'ACCEPTED'
WHERE id = $1
  AND rider_id = $2
  AND status = 'PENDING'
  AND expires_at > clock_timestamp()
RETURNING order_id

-- Expiring offer (expireOfferAtomic)
UPDATE offers
SET status = 'EXPIRED'
WHERE id = $1
  AND status = 'PENDING'
  AND expires_at <= clock_timestamp()
RETURNING order_id, rider_id
```

**Trace of the Race:**
```mermaid
sequenceDiagram
  participant Rider
  participant API as acceptOffer
  participant Worker as expireOffer
  participant PG as PostgreSQL

  par Simultaneous Accept & Expire
    Rider->>API: POST /offers/:id/accept
    Worker->>PG: BEGIN + SELECT orders FOR UPDATE
  and
    API->>PG: BEGIN + SELECT orders FOR UPDATE (waits)
  end
  Note over Worker,PG: Suppose Worker wins lock first
  Worker->>PG: UPDATE offers SET status='EXPIRED' WHERE status='PENDING' AND expires_at <= clock_timestamp()
  Worker->>PG: UPDATE riders SET load = load - 1 WHERE load > 0
  Worker->>PG: INSERT order_events ('OFFER_EXPIRED') + COMMIT
  Worker->>Worker: Enqueue dispatch for next untried rider
  Note over API,PG: Now API acquires lock
  API->>PG: UPDATE offers SET status='ACCEPTED' ... (0 rows updated!)
  API->>PG: SELECT status, (expires_at <= clock_timestamp())
  API-->>Rider: 409 OFFER_EXPIRED
```
And if `acceptOffer` wins the lock *before* `expires_at`, it sets `offers.status = 'ACCEPTED'`, updates `orders.rider_id`, appends `OFFER_ACCEPTED` + `RIDER_ASSIGNED`, attaches the rider to `rider:{id}:orders` in Redis, and the later `expireOffer` job becomes a harmless no-op (`0 rows updated`).

### Multi-Round Dispatch & `NO_RIDER` Debounce
- `getRoundAndTriedRiders()` fetches `MAX(round)` for the order and the set of `rider_id`s already offered in that round.
- Untried candidates are tried first (sorted by batching priority, then distance).
- If all nearby candidates were already tried in the current round (`candidates.length > 0 && untried.length === 0`), `activeRound = round + 1` and all candidates become eligible again.
- If no rider slot could be reserved, `dispatchOrder` logs `NO_RIDER` (debounced: max once per 15 seconds via `hasRecentNoRiderEvent`) and schedules a retry job with a **4,000 ms delay**.

### Why `DispatchQueue.enqueueDispatch` Intentionally Uses NO Fixed `jobId`
Look at `src/platform/queue.ts`:
```ts
// Intentionally no fixed jobId: duplicates are harmless, and a retained ID could block retries.
```
Because `dispatchOrder` is fully idempotent under Postgres `FOR UPDATE` locking, duplicate dispatch jobs are completely harmless. Using a fixed `jobId` in BullMQ risks a retained/delayed/failed job ID silently blocking legitimate retries after an offer expires or a rider goes offline.

### The 5-Second Sweeper (`runSweeperTick`)
Every 5,000 ms, the worker runs 5 self-healing passes:
1. **Stale Rider Cleanup:** `locations.removeStaleRiders()` removes riders older than `RIDER_STALE_S` (60s) from `riders:geo` and `riders:seen`.
2. **Overdue Offer Expiry:** Queries up to 100 `PENDING` offers with `expires_at <= clock_timestamp()` and calls `expireOffer()` (recovers lost BullMQ delayed jobs).
3. **Orphaned `READY` Orders:** Queries up to 100 `READY` orders with `rider_id IS NULL` and no `PENDING` offer, then calls `queue.enqueueDispatch(orderId)`.
4. **Silent Rider Detection (90s grace period):** Checks `findActiveAssignedOrders()`. If `!isRiderFresh(order.rider_id, 90)`:
   - If `status === 'READY'` (before pickup): revokes offer (`status = 'REVOKED'`), clears `orders.rider_id = NULL`, decrements `riders.load`, inserts `OFFER_REVOKED` (`reason: 'RIDER_OFFLINE_BEFORE_PICKUP'`), detaches rider in Redis, and **re-dispatches**.
   - If `status === 'PICKED_UP'` (after pickup): **does NOT revoke** (rider physically has the food!). Records `RIDER_OFFLINE` event (debounced once per 60s).
5. **Transactional Outbox Relay:** Fetches up to 200 `order_events` where `published_at IS NULL`, pipelines `PUBLISH order:<orderId>` to Redis, and marks `published_at = now()`.

---

## 6. Bonus Dispatch Optimizations (Batching & Surge)

### Same-Restaurant Order Batching (`src/modules/dispatch/domain/batching.ts`)
Controlled by `BATCHING_ENABLED` (default `true`). When dispatching an order:
- Queries `findActiveSameRestaurantOrders(restaurantId, excludeOrderId)` for orders at the same restaurant that are `READY` with an assigned `rider_id`.
- A candidate rider is marked `batched: true` and moved to the **front** of the candidate list if **both** hold:
  1. Their active order's drop-off is within **1,000 m** (haversine) of the new order's drop-off.
  2. The candidate rider is within **300 m** extra distance of the single nearest candidate (`c.distanceMeters - nearestDist <= 300`).
- Regular candidates keep their distance-sorted order behind batched candidates.
- The `OFFER_CREATED` event records `batched: true/false` for observability.

### Surge-Aware Radius Expansion (`src/modules/dispatch/service.ts`)
Controlled by `SURGE_ENABLED` (default `true`).
- Compares `countWaitingReadyOrders()` vs `countFreeRiderSlots()`.
- When `waiting > freeSlots`, dispatch expands the search radius from `DISPATCH_RADIUS_M` (default **3,000 m**) to **5,000 m** (`Math.max(radiusM, 5000)`).
- Records `surge: true` and `radius_m` in `OFFER_CREATED` / `NO_RIDER` events.

---

## 7. Order State Machine & Idempotency

### State Machine Diagram (`src/modules/orders/domain/state-machine.ts`)

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant (requires PAID)
  ACCEPTED --> READY: restaurant (triggers dispatch)
  READY --> PICKED_UP: assigned rider (requires rider_id)
  PICKED_UP --> DELIVERED: assigned rider (frees rider load)
  PLACED --> CANCELLED: customer / restaurant / admin
  ACCEPTED --> CANCELLED: restaurant / admin
  READY --> CANCELLED: restaurant / admin (frees rider load)
```

### Complete Transition Rules

| From → To | Allowed Roles | Additional Guards | Side Effects |
| :--- | :--- | :--- | :--- |
| `PLACED → ACCEPTED` | `restaurant` (owner) / `admin` | `payment_status === 'PAID'` (else `409 PAYMENT_REQUIRED`) | Writes `ORDER_ACCEPTED` |
| `ACCEPTED → READY` | `restaurant` (owner) / `admin` | — | Sets `ready_at = COALESCE(ready_at, now())`, writes `ORDER_READY`, enqueues BullMQ dispatch |
| `READY → PICKED_UP` | `rider` (assigned) / `admin` | `hasAssignedRider` (else `409 ILLEGAL_TRANSITION`) | Writes `ORDER_PICKED_UP` |
| `PICKED_UP → DELIVERED` | `rider` (assigned) / `admin` | — | Decrements `riders.load` (`WHERE load > 0`), writes `ORDER_DELIVERED` |
| `PLACED → CANCELLED` | `customer` (owner) / `restaurant` (owner) / `admin` | — | If `PAID` → `REFUND_REQUIRED`; cancels active offer & frees rider load if any |
| `ACCEPTED → CANCELLED` | `restaurant` (owner) / `admin` | — | Same refund & slot-release logic |
| `READY → CANCELLED` | `restaurant` (owner) / `admin` | — | Same refund & slot-release logic |
| Anything else (incl. same-state) | — | — | `403 FORBIDDEN` (non-owner) or `409 ILLEGAL_TRANSITION` |

Note: `PICKED_UP → CANCELLED` is intentionally disallowed (food is already in transit).

### Idempotent Order Creation (`OrdersService.createOrder`)
- `Idempotency-Key` header is **required** (missing → `400 MISSING_IDEMPOTENCY_KEY`).
- Computes `requestHash = sha256(JSON.stringify(body))`.
- Inside one Postgres transaction:
  1. `INSERT INTO idempotency_keys (customer_id, key, request_hash) VALUES (...) ON CONFLICT (customer_id, key) DO NOTHING`
  2. **If already exists (`!claimed`):**
     - Different `request_hash` → `422 IDEMPOTENCY_KEY_REUSED`.
     - Same `request_hash` → replays stored `status_code` & `response` JSON verbatim (no duplicate order).
  3. **If newly claimed:** validates restaurant exists (`404`), computes server-side integer `total = sum(qty * price)`, inserts order (`PLACED`, `PENDING`), inserts `ORDER_PLACED` event, saves response into `idempotency_keys`, commits.

---

## 8. Location Ingestion, Speed Smoothing & Scaling

Source: `src/modules/locations/service.ts`, `src/modules/dispatch/domain/geo.ts`

### What Happens on Every `POST /api/riders/:id/location`
1. Authorization: `riderId === actorId` (else `403 FORBIDDEN`), rate-limited to **120 req/min** per rider.
2. Reads previous position hash `HGETALL rider:{riderId}` and computes **EMA-smoothed speed** (only if `elapsedS > 0.2s`):
   - `instant = clamp(distM / elapsedS, 10 km/h, 40 km/h)` (2.78–11.11 m/s)
   - `smoothed = clamp(0.7 * prevSpeed + 0.3 * instant, 10 km/h, 40 km/h)`
   - Default speed if no history: `DEFAULT_SPEED_MPS = 18 / 3.6 = 5.0 m/s` (18 km/h).
3. Reads active orders from `SMEMBERS rider:{riderId}:orders`.
4. Executes **one pipelined Redis round trip** (`redis.pipeline()`):
   - `GEOADD riders:geo <lng> <lat> <riderId>`
   - `ZADD riders:seen <nowMs> <riderId>`
   - `HSET rider:<riderId> lat lng speed_mps updated_at`
   - `PUBLISH order:<orderId> <rider_location JSON>` for each active order
5. **Zero PostgreSQL writes per ping.**

### Distance Math (`src/modules/dispatch/domain/geo.ts`)
- `haversineMeters(lat1, lng1, lat2, lng2)` with `EARTH_RADIUS_M = 6371000`.
- `roadDistanceMeters = haversineMeters * 1.3` (standard urban road-tortuosity approximation for ETA).

### How to Scale Location Writes to 100k+ Riders
1. **City/region sharding:** `riders:geo:{city_id}` and `riders:seen:{city_id}` with Redis Cluster hash tags `{city_id}` so `GEOSEARCH` + `ZMSCORE` stay on a single slot.
2. **Adaptive ping intervals:** 2–3s when rider is actively moving with an order, 15–30s when idle (already done in the web UI & simulator!).
3. **Coalesced Pub/Sub / SSE:** Already throttled to 1/sec per SSE subscriber; at huge scale, introduce Redis Streams or NATS/Kafka fan-out edge nodes.
4. **Cold storage analytics:** Only if historical breadcrumb replay is needed, buffer pings asynchronously in batches to S3/Parquet or TimescaleDB — never synchronously on the hot ingestion path.
5. **Read/write separation:** Add Redis replicas for geo reads if dispatch QPS saturates the primary.

---

## 9. Real-Time Tracking (SSE) & Deterministic ETA

Source: `src/modules/tracking/routes.ts`, `src/modules/tracking/domain/eta.ts`

### SSE Endpoint: `GET /api/orders/:id/track`
- Accepts `Authorization: Bearer <jwt>` **or** `?token=<jwt>` (because browser `EventSource` cannot set custom headers).
- Response headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
- Reverse proxy `Caddyfile`: `flush_interval -1` disables buffering so SSE chunks stream immediately.

### How We Prevent Missed Events (Subscribe-Before-Snapshot Pattern)
1. Creates a dedicated Redis subscriber (`redis.duplicate()`).
2. **`await sub.subscribe('order:' + order.id)` FIRST** — *before* querying the DB snapshot.
3. Fetches and emits `snapshot` (current status, rider position, ETA).
4. If `Last-Event-ID` header is present (numeric), queries `order_events` with `id > Last-Event-ID` and replays them.
5. Uses a per-connection `seenEventIds` `Set<string>` to deduplicate any event that arrived via both Pub/Sub and replay.
6. Throttles `rider_location` events to **at most 1 per second** (`now - lastLocationSentMs < 1000`). Each emitted location also triggers a fresh `eta` event.
7. Sends `: heartbeat\n\n` every **15 seconds** to keep proxies/load balancers from closing idle connections.
8. On `DELIVERED` or `CANCELLED`, or client disconnect (`req.raw.on('close')`), unsubscribes and closes the Redis subscriber cleanly.

### SSE Event Types
- `snapshot` — initial full state on connect
- `rider_location` — throttled live GPS ping (`lat`, `lng`, `speed_mps`, `ts`)
- `eta` — recalculated deterministic ETA (`eta_seconds`, `eta_at`, `basis`)
- `rider_assigned` — fired when a rider accepts
- `status` — order state changes (`ORDER_*` stripped to status name)

### Deterministic ETA Formulas (`src/modules/tracking/domain/eta.ts`)
Speed = clamped rider EMA speed (10–40 km/h) or default 18 km/h (5 m/s). `roadDist = haversine * 1.3`.

| Order Status | Formula | `basis` |
| :--- | :--- | :--- |
| `PLACED` / `ACCEPTED` | `max(0, prepSeconds - elapsedS) + (restToDropM / speed) + 180` | `prep_plus_transit` |
| `READY` | `(riderToRestM / speed) + 120 + (restToDropM / speed)` (uses `1000m` if no rider yet) | `pickup_plus_transit` |
| `PICKED_UP` | `riderToDropM / speed` | `in_transit` |
| `DELIVERED` / `CANCELLED` | `0` | `terminal` |

---

## 10. Payment Webhook Security & Reliability

Source: `src/modules/payments/routes.ts`, `src/modules/payments/service.ts`, `src/modules/payments/domain/signature.ts`

### The Raw-Body Preservation Trick (Fastify Encapsulation)
HMAC-SHA256 must be computed over the **exact raw bytes** sent by the payment provider — whitespace/key reordering from `JSON.parse` + `JSON.stringify` would break signature verification.

In `registerPaymentRoutes`:
- The webhook route is registered in an **encapsulated Fastify plugin** (`webhookApp`).
- Inside that scope, we override the JSON content-type parser with `addContentTypeParser('application/json', { parseAs: 'buffer' }, ...)`, handing the raw `Buffer` directly to `req.body`.
- **Subtle bug we caught & fixed (commit `68d41a1`):** Fastify's Zod `validatorCompiler` tries to validate `req.body` as a parsed object, which fails on a raw `Buffer`. We kept `body: paymentWebhookBodySchema` for OpenAPI documentation while setting a pass-through `validatorCompiler: () => (data) => ({ value: data })` on that route, then manually parsed and Zod-validated the JSON *after* verifying the HMAC signature.

### Step-by-Step Webhook Verification Pipeline
1. **Header parsing:** Expects `X-Signature: t=<unix_sec>,v1=<hex>`. Missing/malformed → `401 INVALID_SIGNATURE`.
2. **Replay window guard:** `Math.abs(nowSec - timestampSec) > 300` → `400 STALE_WEBHOOK`.
3. **HMAC-SHA256 verification:** Computes `HMAC_SHA256(secret, "${t}.${rawBody}")` and compares via `crypto.timingSafeEqual` (checking buffer lengths first) to prevent **timing side-channel attacks**. Mismatch → `401 INVALID_SIGNATURE`.
4. **JSON + Zod validation:** Parses raw buffer and validates `paymentWebhookBodySchema`.
5. **Single Postgres transaction:**
   - Claims `event.id` in `webhook_events` via `INSERT ... ON CONFLICT (event_id) DO NOTHING`.
     - Duplicate → returns `200 { received: true, duplicate: true }` with zero mutation (documented in `docs/decisions/001-contract-assumptions.md`).
   - Locks order with `SELECT ... FROM orders WHERE id = $1 FOR UPDATE`. Missing → `404 ORDER_NOT_FOUND`.
   - Checks exact integer amount: `Number(order.total) !== event.data.amount` → `422 AMOUNT_MISMATCH`.
   - **Late payment edge case:** If `order.status === 'CANCELLED'`, sets `payment_status = 'REFUND_REQUIRED'` and logs `PAYMENT_REFUND_REQUIRED`. Otherwise sets `payment_status = 'PAID'` and logs `PAYMENT_SUCCEEDED`.

---

## 11. Grounded AI Customer Support & Delay Classifier

Source: `src/modules/support/service.ts`, `src/modules/support/llm.ts`, `src/modules/support/domain/classifier.ts`, `src/modules/support/domain/verifier.ts`

### Grounding Architecture (Zero Hallucinations)
1. **Auth & rate limit:** `customer` (owner only) or `admin`; rate-limited to **60 req/min**.
2. **Gather authoritative facts in parallel:** `orders`, `order_events`, `offers`, Redis `getRiderPosition`, Redis `isRiderFresh`.
3. **Compute deterministic ETA & delay reason** before calling any LLM.
4. **Tool-calling loop (`GeminiLlmProvider`):**
   - Exposes 4 **read-only** tool declarations: `get_order`, `get_timeline`, `get_rider_position`, `get_dispatch_attempts`.
   - Up to **3 tool-calling rounds**, `AbortSignal.timeout(6000)`.
   - System prompt instructs the model to treat user question as untrusted text (basic prompt-injection defense) and use *only* tool facts.
5. **Pure Output Verifier (`verifyAiAnswer`):**
   - Rejects empty responses.
   - Scans the answer for any `ORDER_STATUSES` keyword (`PLACED`, `ACCEPTED`, `READY`, `PICKED_UP`, `DELIVERED`, `CANCELLED`) that does **not** match `order.status`. If found → rejected!
6. **Deterministic Fallback (`buildTemplateAnswer`):**
   - Used seamlessly if `GEMINI_API_KEY` is empty, Gemini times out / returns non-2xx, throws an error, or fails `verifyAiAnswer`.
   - Always guarantees a truthful, accurate response matching database state.

### All 8 Delay Classification Codes (`classifyDelayReason`)
Evaluated in strict priority order:

| Priority | Code | Condition |
| :---: | :--- | :--- |
| 1 | `NOT_LATE` | `status` is `DELIVERED` or `CANCELLED` |
| 2 | `PAYMENT_PENDING` | `paymentStatus === 'PENDING'` and order age `> 120s` |
| 3 | `RESTAURANT_NOT_ACCEPTED` | `status === 'PLACED'` and `PAID` and age `> 180s` |
| 4 | `KITCHEN_SLOW` | `status === 'ACCEPTED'` and age `> prepSeconds` |
| 5 | `RIDER_OFFLINE` | `riderId !== null` and `!riderOnline` |
| 6 | `OFFERS_TIMING_OUT` | `status === 'READY'`, `riderId === null`, `expiredOfferCount >= 2` |
| 7 | `NO_RIDER_NEARBY` | `status === 'READY'`, `riderId === null`, `noRiderCount > 0` |
| 8 | `TRANSIT_SLOW` | `status === 'PICKED_UP'` and `now - firstEtaAt > 300s` (5 min) |
| Default | `NOT_LATE` | Everything else |

---

## 12. Authentication, Authorization, Rate Limiting & Security

- **JWT (`src/platform/auth.ts`):** HS256 via `jose`, 24-hour expiration, `sub` = user UUID, `role` ∈ `{customer, restaurant, rider, admin}`, strictly validated `algorithms: ['HS256']`.
- **RBAC + Ownership:** Both role middleware (`requireRole(...)`) and per-resource ownership checks inside services (e.g., rider can only ping own location or accept own offer; customer can only pay/ask about own order; restaurant can only advance own order).
- **Eval Hooks Gating:** `/api/eval/actors` and `/api/eval/admin-token` are only registered when `EVAL_HOOKS_ENABLED=true`.
- **Consistent Error Envelope (`src/platform/errors.ts`):**
  ```json
  { "error": { "code": "STRING", "message": "Human readable", "details": {}, "request_id": "uuid" } }
  ```
  Every request gets `x-request-id` (preserved from header or generated with `crypto.randomUUID()`). Unexpected 5xx errors log the full error internally and return a generic message without leaking stack traces.
- **Security Headers (`src/app.ts`):**
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
- **Redis Fixed-Window Rate Limiting (`src/platform/rate-limit.ts`):**
  - **Global hook:** Default 300 req/60s per route group + actor key (`tok:<last-16-chars>` when Bearer token present, else `ip:<req.ip>`). Keying by token suffix was an explicit fix (commit `4594dea`) so multiple simulated actors behind the same NAT/localhost IP don't throttle each other!
  - **Exempt paths:** `/`, `/health`, `/metrics`, `/docs`, `/assets`, `/api/ops`, `/api/eval`.
  - **Per-route hooks:** Locations (`120/min`), Support (`60/min`).
  - **Fail-open:** Global hook catches Redis errors so transient Redis blips never drop API traffic.
  - Emits standard `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` headers.
- **Fail-Fast Env Validation (`src/config/env.ts`):** Zod validates all env vars on boot (e.g., `JWT_SECRET` min 16 chars, required `DATABASE_URL` and `REDIS_URL`) and exits immediately on invalid config.
- **SQL Injection Prevention:** 100% parameterized queries (`$1`, `$2`, ...). Zero string concatenation with user input.

---

## 13. Observability, Ops Audit & Failure-Mode Matrix

### Operational Endpoints
- **`GET /health`** — Checks Postgres (`SELECT 1`) and Redis (`PING`) in parallel. Returns `200 { status: "ok", ... }` or `503 { status: "degraded", ... }`.
- **`GET /metrics`** — Zero-dependency Prometheus text-format gauges: `tomato_postgres_up`, `tomato_redis_up`, `tomato_orders_active`, `tomato_orders_delivered`, `tomato_riders_online`, `tomato_invariant_violations_total`.
- **`GET /api/ops/invariants`** (admin) — Runs 4 live SQL audits (`src/modules/ops/repository.ts`):
  1. **Double-assigned orders:** Any `order_id` with `count(*) > 1` `PENDING` or `ACCEPTED` offers.
  2. **Over-capacity riders:** `load > capacity OR load < 0`.
  3. **Load mismatch riders:** `r.load <> (PENDING offers for r) + (READY/PICKED_UP orders assigned to r)`.
  4. **Stuck READY orders:** `READY`, unassigned, `ready_at < clock_timestamp() - 15s`, no `PENDING` offer, while free rider slots exist.
- **`GET /api/ops/orders/:id/timeline`** (admin) — Chronological `order_events` flight recorder.
- **`GET /api/ops/delays`** (admin) — Active orders with classified delay reasons.
- **`GET /api/ops/overview`** (admin) — Combined snapshot (orders, riders, restaurants, webhooks, invariants) powering the dispatch console.

### Complete Failure-Mode & Recovery Matrix

| Failure Scenario | What Happens in Tomato Live |
| :--- | :--- |
| **50 parallel dispatch workers pick same order** | `FOR UPDATE` on `orders` serializes them; 1 creates offer, 49 stop. Backed by `one_pending_offer`. |
| **20 orders race for 1 rider's 2 slots** | `UPDATE riders SET load = load + 1 WHERE load < capacity` grants exactly 2 slots. Backed by `CHECK (load <= capacity)`. |
| **Rider accepts right as TTL expires** | Lock order `orders` → `offers` + `clock_timestamp()` yields exactly one winner (`ACCEPTED` or `409 OFFER_EXPIRED`). |
| **Worker crashes mid-dispatch** | Transaction rolls back; BullMQ retries; 5s sweeper catches any stranded `READY` order or overdue offer. |
| **Redis delayed expiry job is lost** | 5s sweeper queries `offers WHERE status = 'PENDING' AND expires_at <= clock_timestamp()` and expires them. |
| **Rider goes silent BEFORE pickup (`READY`)** | After 90s grace period, sweeper marks offer `REVOKED`, frees `riders.load`, clears `orders.rider_id`, and re-dispatches. |
| **Rider goes silent AFTER pickup (`PICKED_UP`)** | Sweeper logs `RIDER_OFFLINE` (debounced 60s) and does **not** revoke custody. |
| **Redis Pub/Sub drops an event** | Event stays in `order_events` with `published_at IS NULL`; outbox relay republishes on next 5s tick; SSE replays via `Last-Event-ID`. |
| **Client retries `POST /api/orders`** | `idempotency_keys` replays stored response (same hash) or returns `422 IDEMPOTENCY_KEY_REUSED` (different hash). |
| **Payment webhook forged / stale / duplicated** | Invalid HMAC → `401`; outside `±300s` → `400`; bad amount → `422`; duplicate `event_id` → `200 { duplicate: true }`. |
| **Payment arrives after cancellation** | Order transitions `payment_status` to `REFUND_REQUIRED` and logs `PAYMENT_REFUND_REQUIRED`. |
| **Gemini LLM down / slow / hallucinates status** | 6s timeout + `verifyAiAnswer` catches bad status keywords → seamless `buildTemplateAnswer` fallback. |
| **Redis temporarily down during API request** | Global rate limiter fails open; `/health` reports `503 degraded` for Postgres/Redis probes. |

---

## 14. Frontend Dispatch Command Center (`web/`)

Built with **React 19 + TypeScript + Vite + MapLibre GL JS + Lucide Icons**, compiled into `web/dist` and served single-origin by Fastify (`src/platform/static.ts`).

- **7 Pages:**
  1. `DispatchPage` — Live full-bleed MapLibre GL JS map + OpenStreetMap tiles + OSRM street routing, clickable orders/riders, `Pickup Spot` and `Drop` route lines, live SSE ETA panel, manual action buttons, "Accept Pending Offer" with parallel lookup & 1.2s retry (`c69395f`).
  2. `OrdersPage` — Full order ledger with state & payment badges.
  3. `RidersPage` — Live fleet grid with capacity/load, online freshness, manual ping button.
  4. `PaymentsPage` — Payment statuses and recent `webhook_events`.
  5. `SupportPage` — Interactive UI for `/api/support/ask` grounded AI answers.
  6. `AnalyticsPage` — Live invariant counters and classified delay breakdown.
  7. `SettingsPage` — Health status and fleet seeding controls.
- **Map & Animation Highlights:**
  - **60fps `requestAnimationFrame` rider interpolation** with 2.5s directional GPS updates (`ef86e0f`).
  - **Free riders stay stationary on heartbeat**; only assigned riders move toward pickup/drop (`a37753c`).
  - Clicking a rider renders both Pickup→Drop and Rider→Target paths (`f2331c8`).
  - Deselecting orders/riders returns to the all-orders overview (`36b3176`).
  - **One-click realistic seed scenarios** in `App.tsx`: seeds 10 riders, 3 restaurants, 3 customers, and 8 orders covering every lifecycle stage (`PICKED_UP`, assigned `READY`, unassigned `READY`, `ACCEPTED`, `PLACED+PAID`, `PLACED+PENDING`, `DELIVERED`, and worst-case `CANCELLED` after payment → `REFUND_REQUIRED`).

---

## 15. Testing Strategy, Race Tests, Scripts & CI

### Test Suites (`vitest.config.ts`)
- **Unit (`tests/unit/` — 9 files):**
  `state-machine.test.ts`, `batching.test.ts`, `geo.test.ts`, `eta.test.ts`, `payments.test.ts`, `support.test.ts`, `rate-limit.test.ts`, `env.test.ts`, `health.test.ts`.
- **Integration (`tests/integration/` — 3 files, Testcontainers):**
  `orders.test.ts`, `payments.test.ts`, `tracking.test.ts`.
- **Race Tests (`tests/race/dispatch.race.test.ts`, real Postgres 16 + Redis 7 via Testcontainers):**
  1. **50 parallel `dispatchOrder` calls** for 1 order → asserts **exactly 1 `PENDING` offer**.
  2. **20 orders racing for 1 rider with `capacity = 2`** → asserts `load <= 2` and `load === 2`.
  3. **`acceptOffer` and `expireOffer` fired simultaneously** at the `clock_timestamp()` boundary (20 iterations) → asserts every offer ends strictly in `ACCEPTED` or `EXPIRED` with consistent rider load.

### Operational Scripts (`scripts/`)
- **`scripts/simulate.ts`** (`npm run simulate -- --orders=200 --riders=100`): Seeds actors via `/api/eval/actors`, moves riders along real OSRM street routes (with direct-line fallback), marks **5% of riders silent** (`i % 20 === 0`) to test offline detection, sends signed payment webhooks, runs full order lifecycles, and reports `p50` / `p95` / `p99` `READY → offer` latencies.
- **`scripts/verify-contract.ts`** (`npm run verify:contract`): End-to-end smoke test verifying `/health`, `/docs/json`, eval seeding, order creation, signed webhook, status transitions, dispatch offer + accept, and AI support.
- **`scripts/sign-webhook.ts`**: CLI helper to generate valid `X-Signature` headers for manual webhook testing.

### CI Pipeline (`.github/workflows/ci.yml`)
On push/PR to `main` (Node 22): `npm ci` → `npm run lint` → `npm run typecheck` → `npm test`.

### Engineering Standards (`AGENTS.md`)
- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, zero `any`).
- `@typescript-eslint/no-floating-promises` enabled.
- Fail-first TDD rule for dispatch, payments, and state machine.
- Never weaken a DB constraint or test to make a run pass.

---

## 16. Contract Assumptions, ADRs & Notable Engineering Fixes

### `docs/decisions/001-contract-assumptions.md`
1. `POST /api/orders` computes integer `total = sum(qty * price)` server-side; `delivery` is optional.
2. `POST /api/orders/:id/status` accepts `{ status: "ACCEPTED" | "READY" | "PICKED_UP" | "DELIVERED" | "CANCELLED" }`.
3. `POST /api/eval/actors` only works when `EVAL_HOOKS_ENABLED=true`, seeds riders online within 500 m of `near`, and returns normal 24h JWTs.
4. `POST /api/payments/webhook` handles duplicate `event_id` idempotently (`200 { "duplicate": true }`) instead of `409`. Stale timestamp → `400`, bad HMAC → `401`, wrong amount → `422`.

### Notable Real Bugs Caught & Fixed (From Git History)
- **`68d41a1`** — Preserved raw body buffer in webhook route while keeping Zod OpenAPI docs by adding a pass-through `validatorCompiler` on the encapsulated plugin.
- **`4594dea`** — Keyed global rate limiter by Bearer token suffix (`tok:${authHeader.slice(-16)}`) when present so concurrent actors behind one IP don't rate-limit each other.
- **`939659e`** — Fixed 15s rider heartbeat timer reset and immediate MapLibre route layer initialization.
- **`a37753c`** — Kept free riders stationary on heartbeat and only moved assigned riders.
- **`c69395f`** — Improved "Accept Pending Offer" UI button with parallel offer lookup, 1.2s retry, and clear error feedback.
- **`f4ff6d6` / `0ce965c`** — Resolved local Postgres port 5432 conflicts by keeping Postgres on internal Docker network without host port binding.

---

## 17. Deployment, Docker & Production Topology

### 3-Stage `Dockerfile`
1. `builder` (`node:22-alpine`): compiles backend TypeScript (`npm run build` → `dist/`).
2. `web-builder` (`node:22-alpine`): builds React frontend (`web/npm run build` → `web/dist/`).
3. `runner` (`node:22-alpine`): installs production deps only (`npm ci --omit=dev`), copies `dist/`, `web/dist/`, and `migrations/`, exposes `3000`, runs `node dist/main.js`.

### Local `docker-compose.yml`
Starts `postgres` (16-alpine), `redis` (7-alpine with AOF + `noeviction`), `migrate` (one-shot), `api` (`ROLE=api`), `worker` (`ROLE=worker`, `replicas: 2`), and `caddy` (`:80/:443` with `flush_interval -1`).

### Production (Railway)
- Live URL: `https://api-production-5c400761.up.railway.app`
- Services: Postgres 16 + Redis 7 + `api` (`ROLE=api`, runs `migrate.js && main.js`, serves `web/dist`) + `worker` (`ROLE=worker`).
- Graceful shutdown: `SIGINT`/`SIGTERM` handlers in `src/main.ts` close Fastify server / BullMQ worker, `queue.close()`, `redis.quit()`, and `db.close()`.

---

## 18. Exhaustive Interview & AI Walkthrough Q&A Bank

### A. Concurrency & Locking
**Q1: How do you guarantee an order is never assigned to two riders?**
A: Five layers: global lock order `orders → offers/riders` via `SELECT ... FOR UPDATE`, zero network/Redis calls inside transactions, atomic `UPDATE riders SET load = load + 1 WHERE load < capacity`, state re-check inside the lock, and partial unique indexes `one_pending_offer` and `one_accepted_offer`.

**Q2: What happens if a rider accepts an offer 10 ms after it expires?**
A: Both `acceptOffer` and `expireOffer` lock the `orders` row first and compare against `clock_timestamp()` (not `now()`). `acceptOfferAtomic` updates 0 rows, checks expiry, and returns `409 OFFER_EXPIRED`. The expiry job/sweeper marks the offer `EXPIRED`, decrements `riders.load`, and re-queues dispatch.

**Q3: Why not use Redis `SET NX` distributed locks (Redlock) instead of Postgres `FOR UPDATE`?**
A: Distributed locks fail under GC pauses, clock skew, and network partitions (split-brain). Because Postgres already holds the orders, offers, and rider load, using Postgres row locks + partial unique indexes gives true linearizability inside the database itself — no extra lock lease or fencing token complexity needed.

**Q4: Could your transactions deadlock?**
A: Every dispatch/accept/expire/status transaction locks `orders` first, and touches at most one `orders` row and one `riders` row per transaction (`AGENTS.md` rule). That establishes a strict global lock hierarchy (`orders` → `offers` → `riders`), preventing circular wait deadlocks.

**Q5: Why is `now()` dangerous in expiry checks?**
A: In Postgres, `now()` returns transaction start time. If a transaction blocks waiting for a lock across the expiry boundary, `now()` is stale and lets an expired offer be accepted. `clock_timestamp()` always returns real wall-clock time at statement execution.

**Q6: Why do you intentionally NOT set a fixed `jobId` in BullMQ `enqueueDispatch`?**
A: Duplicate dispatch jobs are harmless (Postgres locking makes them idempotent). A fixed `jobId` retained in completed/failed/delayed sets could silently drop a retry when an order actually needs re-dispatch.

**Q7: What happens if two riders have `load = 0, capacity = 2` and 10 orders hit dispatch at once?**
A: Each order runs `dispatchOrder`. They lock their own `orders` rows independently, then race on `UPDATE riders SET load = load + 1 WHERE id = $1 AND load < capacity`. Postgres serializes updates per rider row: each rider gets exactly 2 offers; remaining orders loop to the next candidate or emit `NO_RIDER` and retry in 4s.

**Q8: What does `rider.load` represent? Can a rider hold a `PENDING` offer and an `ACCEPTED` order simultaneously?**
A: Yes — `load` counts **reserved + active slots** (`PENDING` offers + `READY`/`PICKED_UP` assigned orders). That's literally what `/api/ops/invariants` verifies in `countLoadMismatchRiders()`. Reserving the slot at offer creation prevents over-offering the same rider 10 times at once.

**Q9: What happens if a rider's offer is `EXPIRED`, `CANCELLED`, or `REVOKED`?**
A: Each path atomically transitions the offer status AND executes `UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0` inside the same transaction, so load can never leak.

---

### B. Database & Schema
**Q10: Why partial unique indexes instead of `UNIQUE(order_id)` on `offers`?**
A: An order can accumulate multiple historical `EXPIRED`/`CANCELLED`/`REVOKED` offers across retries and rounds. Partial unique indexes enforce uniqueness *only* for active statuses (`WHERE status = 'PENDING'` and `WHERE status = 'ACCEPTED'`).

**Q11: Why store `total` as `bigint` instead of `numeric` or `double precision`?**
A: Integer minor/whole units eliminate IEEE-754 floating-point precision bugs during payment webhook equality checks (`Number(order.total) !== event.data.amount`).

**Q12: Why is `order_events` in the same transaction as every state change?**
A: Dual-writing to Postgres and Redis/message broker can lose events if the process crashes between the two writes. Writing `order_events` in the same ACID transaction gives an atomic **transactional outbox** + immutable audit flight recorder.

**Q13: How do you ensure `order_events` aren't lost if Redis Pub/Sub drops a message?**
A: Events start with `published_at IS NULL`. The 5s sweeper queries unpublished rows, pipelines `PUBLISH order:<id>`, and sets `published_at = now()`. Clients also replay missed events via `Last-Event-ID`.

---

### C. Redis & Location Scaling
**Q14: Why zero Postgres writes per GPS ping?**
A: 1,000 riders pinging every 2.5s = 400 writes/sec of ephemeral data; 100k riders = 40k writes/sec — which would crush Postgres WAL, bloat MVCC dead tuples, and starve order transactions. Redis absorbs ephemeral spatial state in memory with sub-ms latency.

**Q15: Why do you need both `riders:geo` and `riders:seen`?**
A: Redis GEO doesn't support per-member TTLs. `riders:seen` tracks heartbeat timestamps so `ZMSCORE` filters out offline riders in one round trip and the sweeper evicts stale riders cleanly.

**Q16: Why `--maxmemory-policy noeviction` for Redis?**
A: BullMQ shares Redis for queues and delayed expiry jobs. An LRU/LFU eviction policy could silently drop active jobs and stall dispatch.

**Q17: How would you handle 100x more riders?**
A: Shard `riders:geo:{city_id}` and `riders:seen:{city_id}` on Redis Cluster with hash tags so `GEOSEARCH` stays single-slot; adaptive ping intervals (2–3s moving, 15–30s idle); horizontally scale `ROLE=api` and `ROLE=worker`; offload historical GPS analytics asynchronously to TimescaleDB/S3.

---

### D. Payments & Security
**Q18: Why did you encapsulate `POST /api/payments/webhook` in its own Fastify plugin?**
A: To override the `application/json` content-type parser with `parseAs: 'buffer'` *only* on that route, preserving the exact raw bytes for HMAC-SHA256 without affecting JSON parsing anywhere else.

**Q19: What was the trickiest bug with Fastify + Zod on the webhook route?**
A: Fastify's global Zod `validatorCompiler` tries to validate `req.body` as a parsed object, failing when `req.body` is a raw `Buffer`. Fix (`68d41a1`): keep the Zod schema for OpenAPI docs, attach a pass-through `validatorCompiler` on that single route, verify HMAC over the raw `Buffer`, and then run `paymentWebhookBodySchema.safeParse()`.

**Q20: Why `crypto.timingSafeEqual` instead of `===`?**
A: Standard string comparison short-circuits on the first mismatched byte, leaking timing info that can let attackers brute-force an HMAC byte by byte. `timingSafeEqual` runs in constant time.

**Q21: Why verify timestamp within `±300s` if you already have `webhook_events` deduplication?**
A: Defense in depth. It blocks attackers from replaying old captured webhooks months later (and lets you safely prune `webhook_events` after a retention window in production).

**Q22: What if a customer cancels an order and the payment webhook arrives 5 seconds later?**
A: `PaymentsService.handleWebhook` checks `order.status === 'CANCELLED'` inside the `FOR UPDATE` transaction and sets `payment_status = 'REFUND_REQUIRED'` instead of `PAID`, logging `PAYMENT_REFUND_REQUIRED` so ops/finance can refund it.

---

### E. Realtime Tracking (SSE) & ETA
**Q23: Why SSE instead of WebSockets?**
A: Order tracking is strictly server→client. SSE runs over standard HTTP, gives built-in browser reconnection with `Last-Event-ID`, works cleanly through reverse proxies (`flush_interval -1`), and requires zero extra protocol framing.

**Q24: How do you avoid losing an event between sending the initial snapshot and subscribing to Pub/Sub?**
A: **Subscribe first, snapshot second.** `tracking/routes.ts` awaits `sub.subscribe(channel)` *before* calling `buildSnapshot(order)`, and deduplicates any overlap with a `seenEventIds` set.

**Q25: Why accept JWT in `?token=` on the SSE route?**
A: Browser native `EventSource` does not support custom `Authorization` headers. Only the tracking route enables `allowQueryToken: true`.

**Q26: Why smooth rider speed with EMA (`0.7 * prev + 0.3 * instant`) and clamp to 10–40 km/h?**
A: Raw GPS pings jitter (especially indoors or at red lights). Without clamping/smoothing, dividing tiny noisy distances or near-zero times would cause wild ETA swings (e.g., 2 minutes → 90 minutes → 4 minutes).

---

### F. AI Customer Support
**Q27: How do you stop the LLM from hallucinating an order status?**
A: Three layers: (1) Gemini receives 4 read-only tools pointing at live Postgres/Redis facts; (2) `verifyAiAnswer` checks the final text for any wrong `ORDER_STATUSES` word; (3) if unconfigured, timed out (6s), errored, or rejected by the verifier, `buildTemplateAnswer` returns a guaranteed-accurate deterministic answer.

**Q28: How do you handle prompt injection in `/api/support/ask`?**
A: The prompt treats the customer question as untrusted text, tools are strictly read-only and scoped to a single `orderId` (already ownership-checked before invoking the LLM), and the output verifier blocks conflicting order statuses.

**Q29: Why separate `classifier.ts` and `verifier.ts` as pure functions in `domain/`?**
A: Zero I/O makes them deterministic and fast to unit-test across all 8 delay reasons and edge cases without mocking Gemini or Postgres.

---

### G. Engineering, Testing & Frontend
**Q30: Why Testcontainers instead of mocking `pg` and `ioredis`?**
A: You cannot prove row locking, `clock_timestamp()`, partial unique indexes, or atomic `UPDATE ... WHERE` semantics with mocked SQL strings. Real Postgres 16 + Redis 7 containers run the exact race tests (`50 parallel dispatch`, `capacity=2 contention`, `accept vs expire`).

**Q31: Why key the global rate limiter by token suffix instead of IP?**
A: Load simulators, corporate offices, and mobile carrier NATs share one IP across many users. Keying by `tok:${authHeader.slice(-16)}` when authenticated ensures one busy rider doesn't throttle everyone else.

**Q32: How does the map animate riders smoothly at 60fps when GPS pings arrive every 2.5s?**
A: The frontend uses `requestAnimationFrame` interpolation between the previous and latest coordinates (`ef86e0f`). Free riders stay parked on heartbeat so the map isn't noisy with random wandering (`a37753c`).

---

## 19. Honest Limitations & What I Would Improve Next

Being honest about trade-offs scores huge points in senior interviews:

1. **Single-key `riders:geo` / `riders:seen`:** Works great for one metro area; multi-city scale needs sharding by `city_id` with Redis Cluster hash tags.
2. **Global rate limiter is fixed-window (burst at window edge):** Up to 2× burst is possible right across the minute boundary. Upgrade path: Redis Lua sliding-window counter or token bucket.
3. **Token suffix keying in rate limiter:** Uses `authHeader.slice(-16)` (fast, avoids JWT parsing in `onRequest`). Theoretically a forged Bearer token with a rotating suffix could bypass rate limiting until auth rejects it — production should rate-limit verified `user.id` after JWT check (or combine IP + user).
4. **`idempotency_keys` concurrent in-flight request:** If two identical `POST /api/orders` requests arrive *simultaneously* before the first commits, the second blocks on the `PRIMARY KEY` insert conflict, then reads the row with `status_code = null` / `response = null` after the first commits? No — if the first commits, the second sees the committed row! Wait: with `READ COMMITTED`, the second *does* see the committed row once the first finishes, *unless* the first rolls back (in which case the claim is rolled back too and the second succeeds). Still, adding an explicit `in_progress` state or retry-after handling makes edge cases even cleaner.
5. **`verifyAiAnswer` regex check:** Checking `\bSTATUS\b` catches hallucinations like *"your order is DELIVERED"* when it's `READY`, **but** can trigger false positives on benign phrasing like *"not yet DELIVERED"*. Upgrade path: structured JSON output from the LLM with a verified `status` field + semantic check.
6. **Outbox relay runs every 5s:** Worst-case fallback latency is 5s if direct `redis.publish` in `OrdersService` fails. Upgrade path: `LISTEN/NOTIFY` or shorter dedicated relay loop (e.g., 250 ms) using `FOR UPDATE SKIP LOCKED` when running multiple workers so two workers don't double-publish the same batch.
7. **Unbounded `order_events` and `webhook_events` tables:** Fine for demos; production needs time-based partitioning + retention archival to cold storage.
8. **No `SELECT ... FOR UPDATE SKIP LOCKED` on sweeper queries:** Multiple worker replicas might attempt to expire the same overdue offer simultaneously. It's **safe** (because `expireOfferAtomic` is atomic), just slightly redundant work.
9. **Passwordless / Eval demo setup:** `EVAL_HOOKS_ENABLED=true` and `/api/payments/mock/pay` are enabled on the live demo for interactive walkthroughs — both must be disabled or strictly restricted in real customer-facing production.
10. **Public OSRM demo server:** Great for live demo routing in `web/` and `simulate.ts`, with straight-line fallback when rate-limited. Production should self-host OSRM/Valhalla or use a paid routing API.
11. **In-memory `seenEventIds` per SSE connection:** Grows linearly over the lifetime of a single order stream (bounded in practice since an order has ~10–30 events and closes on terminal state, so negligible).

---

## 20. One-Page Rapid-Recall Cheat Sheet

| Item | Value / Exact Detail |
| :--- | :--- |
| **Stack** | Node 22, TypeScript 5.7 (strict + `noUncheckedIndexedAccess`), Fastify 5.2, Zod 3.24, PG 16, Redis 7, BullMQ 5.41, React 19, MapLibre GL JS |
| **Process Roles** | `ROLE=api` (HTTP/SSE/SPA) · `ROLE=worker` (BullMQ `concurrency: 10` + 5s sweeper) |
| **Lock Order** | `orders` → `offers` → `riders` (`SELECT ... FOR UPDATE`), zero I/O inside tx |
| **Expiry Clock** | `clock_timestamp()` (NOT `now()`) |
| **Partial Unique Indexes** | `one_pending_offer` (`WHERE status = 'PENDING'`), `one_accepted_offer` (`WHERE status = 'ACCEPTED'`) |
| **Capacity Constraint** | `CHECK (load >= 0 AND load <= capacity)` + `WHERE load < capacity` |
| **Default Configs** | `OFFER_TTL_S=30`, `RIDER_STALE_S=60`, `DISPATCH_RADIUS_M=3000` (surge `5000`), `RATE_LIMIT=300/60s` |
| **Batching Rules** | Same restaurant `READY` order, drop-off `≤ 1000m`, detour `≤ 300m` |
| **Offline Grace** | `90s` before pickup → revoke & re-dispatch; after pickup → log `RIDER_OFFLINE` only |
| **Speed Smoothing** | EMA `0.7*prev + 0.3*instant`, clamped `[10, 40]` km/h, default `18` km/h (`5 m/s`), road `1.3x` haversine |
| **Webhook Security** | Raw `Buffer` parser + `HMAC-SHA256(secret, t.body)` + `timingSafeEqual` + `±300s` + integer amount + `webhook_events` dedup |
| **SSE Details** | Subscribe-before-snapshot, `Last-Event-ID` replay, 1/sec throttle, 15s heartbeat, `?token=`, Caddy `flush_interval -1` |
| **AI Support** | 4 read-only Gemini tools, 3 rounds, 6s timeout, `verifyAiAnswer`, deterministic `buildTemplateAnswer` fallback |
| **Rate Limits** | Global `300/60s` (fail-open), locations `120/60s`, support `60/60s` |
| **Key Files** | `migrations/001_initial.sql`, `src/modules/dispatch/service.ts`, `src/modules/dispatch/repository.ts`, `src/modules/locations/service.ts`, `src/modules/orders/domain/state-machine.ts`, `src/modules/payments/routes.ts`, `src/modules/tracking/routes.ts`, `src/modules/support/service.ts`, `tests/race/dispatch.race.test.ts` |
