# Tomato Live implementation plan

Dec 21, 2026 · @devesh

## Winning strategy

Win on proof: build a dispatch backend whose correctness a judge can check live, not just read about. Mandatory and test-hook items come first, since bonus features cannot rescue a failed contract test.

The theme is a **flight recorder**. Every decision is appended to one `order_events` table. That single table drives live tracking, event replay, delay classification, AI support answers and the audit trail.

| Differentiator | What the judge sees | Points it supports |
| --- | --- | --- |
| Database-enforced safety | Double assignment and over-capacity are rejected by Postgres constraints, even if application code has a bug | Dispatch (20) |
| Live invariant audit, `GET /api/ops/invariants` | Violation counts, all zero, during and after the load run | Dispatch, engineering |
| Dispatch trace, `GET /api/ops/orders/:id/timeline` | Which riders were considered, skipped, offered or timed out, and why | Dispatch, AI (10) |
| Grounded AI with a verifier | Status comes from the database; a wrong or unavailable model falls back to a template | AI (10) |
| Reproducible race report | One command runs the load test and prints assignment counts and latency percentiles | Engineering (10) |
| Small ops map (optional) | Moving riders, live offers and the invariant counters on one page | Demo appeal |

Build the bonuses in this order: rate limiting, order batching, then surge-aware radius.

## Stack and architecture

Use one TypeScript codebase and one Docker image, started as two process types: `ROLE=api` and `ROLE=worker`. Postgres decides who owns what. Redis holds only fast, rebuildable state.

| Concern | Choice | Reason |
| --- | --- | --- |
| Runtime | Node 24 LTS, TypeScript strict | Good fit for many open connections |
| HTTP | Fastify, Zod type provider, `@fastify/swagger` | One schema gives validation, types and `/docs` |
| Database | PostgreSQL, Drizzle for schema and migrations, raw SQL for dispatch | Constraints and row locks stay visible |
| Locations and pub/sub | Redis 7 GEO | Fast nearest-rider search |
| Queue | BullMQ on the same Redis, plus `ioredis` | Delayed jobs for offer expiry |
| Realtime | Server-Sent Events | One-way tracking needs no WebSocket |
| AI | Gemini function calling behind an `LlmProvider` interface | Swappable and testable with a fake |
| Tests | Vitest, Testcontainers (real Postgres and Redis) | Races cannot be proven with mocks |
| Ops | Docker Compose, Caddy for HTTPS, GitHub Actions, Pino logs | Reproducible deployment |

Pin exact versions and commit the lockfile. BullMQ 6 [no longer installs ioredis for you](https://docs.bullmq.io/changelog), so add it explicitly.

*Diagram: Postgres decides ownership; Redis holds fast state (system architecture)*

HTTP requests never dispatch. The API writes the state change and its event, then the worker picks up the job.

## Data model and Redis keys

Three constraints carry the safety guarantee: one pending offer per order, one accepted offer per order, and a rider load that cannot exceed capacity.

```sql
CREATE TABLE users (id uuid PRIMARY KEY, role text NOT NULL
  CHECK (role IN ('customer','restaurant','rider','admin')),
  email text UNIQUE, password_hash text);

CREATE TABLE restaurants (id uuid PRIMARY KEY REFERENCES users,
  lat double precision NOT NULL, lng double precision NOT NULL,
  prep_seconds int NOT NULL DEFAULT 600);

CREATE TABLE riders (id uuid PRIMARY KEY REFERENCES users,
  capacity int NOT NULL CHECK (capacity > 0),
  load int NOT NULL DEFAULT 0,   -- pending offers + active orders
  CHECK (load >= 0 AND load <= capacity));

CREATE TABLE orders (id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users,
  restaurant_id uuid NOT NULL REFERENCES restaurants,
  rider_id uuid REFERENCES riders,
  status text NOT NULL CHECK (status IN
    ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status text NOT NULL DEFAULT 'PENDING',
  total bigint NOT NULL CHECK (total >= 0),
  items jsonb NOT NULL, drop_lat double precision, drop_lng double precision,
  created_at timestamptz NOT NULL DEFAULT now(), ready_at timestamptz);

CREATE TABLE offers (id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders,
  rider_id uuid NOT NULL REFERENCES riders,
  status text NOT NULL CHECK (status IN
    ('PENDING','ACCEPTED','EXPIRED','CANCELLED','REVOKED')),
  distance_m int, round int NOT NULL DEFAULT 1,
  expires_at timestamptz NOT NULL);
CREATE UNIQUE INDEX one_pending_offer ON offers(order_id) WHERE status='PENDING';
CREATE UNIQUE INDEX one_accepted_offer ON offers(order_id) WHERE status='ACCEPTED';

CREATE TABLE order_events (id bigserial PRIMARY KEY, order_id uuid NOT NULL,
  type text NOT NULL, data jsonb NOT NULL, created_at timestamptz DEFAULT now(),
  published_at timestamptz);       -- also the outbox

CREATE TABLE idempotency_keys (customer_id uuid, key text, request_hash text,
  order_id uuid, status_code int, response jsonb, PRIMARY KEY (customer_id, key));

CREATE TABLE webhook_events (event_id text PRIMARY KEY, received_at timestamptz DEFAULT now());
```

Also index `orders(status, rider_id)`, `offers(rider_id, status)` and `order_events(order_id, id)`.

| Redis key | Type | Purpose |
| --- | --- | --- |
| `riders:geo` | GEO set | Current rider positions |
| `riders:seen` | Sorted set, score = last ping time | Freshness and offline detection |
| `rider:{id}` | Hash | Last position and smoothed speed |
| `rider:{id}:orders` | Set | Which order channels receive this rider’s pings |
| `order:{id}` | Pub/sub channel | Tracking events |
| `bull:*` | BullMQ | Dispatch and expiry jobs |

## Dispatch engine and concurrency guarantees

Queue jobs may run twice or in parallel, so every dispatch step is a short Postgres transaction that re-checks state. No distributed lock is needed.

**Offer creation** (worker, job `dispatch {orderId}`)

1. Outside the transaction: `GEOSEARCH riders:geo FROMLONLAT … BYRADIUS 3000 m ASC COUNT 20`, then drop riders whose last ping is 60 s old or more.
2. `BEGIN`, then `SELECT … FROM orders WHERE id=$1 FOR UPDATE`. Stop unless it is READY, has no rider and has no pending offer.
3. For each candidate, nearest first, skipping riders already offered this order in this round, reserve a slot:

```sql
UPDATE riders SET load = load + 1
WHERE id = $1 AND load < capacity
RETURNING id;
```

4. On the first row returned, insert the offer (`expires_at = clock_timestamp() + 30 s`) and its event, then `COMMIT`.
5. After commit, queue a delayed `expire {offerId}` job.

**Accept** (`POST …/offers/:offerId/accept`): lock the order row, then run this, set `orders.rider_id` and commit.

```sql
UPDATE offers SET status='ACCEPTED'
WHERE id=$1 AND rider_id=$2 AND status='PENDING'
  AND expires_at > clock_timestamp()
RETURNING order_id;
```

No row means `409 OFFER_EXPIRED` or `409 OFFER_NOT_AVAILABLE`, with no state change. A repeat accept by the winning rider returns 200. Use `clock_timestamp()` because `now()` is frozen at transaction start, before any lock wait.

| Event | Action, in one transaction | Then |
| --- | --- | --- |
| Offer expires | PENDING becomes EXPIRED, load − 1 | Dispatch to the next rider |
| No candidate | Record `NO_RIDER` once per episode | Retry at 2, 4, 8, then 10 s; also on capacity freed or rider online |
| All nearby riders tried | Start a new offer round | Retry after backoff |
| Order delivered or cancelled | Release the slot once, tied to the status change | Wake waiting orders |
| Rider silent before pickup (90 s grace) | Offer becomes REVOKED, clear `rider_id`, load − 1 | Redispatch |
| Rider silent after pickup | Keep assignment, record `RIDER_OFFLINE` | Show in ops delays |

**Rules the code must keep**

- Lock the order row before the rider row, one of each per transaction. This prevents deadlock cycles.
- Postgres is the only clock for offer expiry. The delayed job is just a wake-up.
- A sweeper runs every 5 s. It expires overdue offers, re-queues READY orders with no pending offer and relays unpublished events. Lost jobs or a Redis restart then heal themselves.
- Do not give `dispatch` jobs a fixed job ID. Duplicates are harmless, and a retained ID could silently block a retry.
- Run two worker replicas in Compose, so parallel safety is exercised in the live demo.

The audit endpoint returns a count for each violation: orders with two live assignments, riders over capacity, `load` not matching pending offers plus active orders, and READY orders stuck with no offer while a free rider is in range.

## API contract, auth and state machine

Keep the required paths and field names exactly. The brief leaves several request bodies open, so confirm them with the organisers or any sample tests.

| Endpoint | Who | Success | Main errors |
| --- | --- | --- | --- |
| `POST /api/auth/register`, `/login` | Public (admin is seeded only) | 201, 200 | 400, 401, 409 |
| `POST /api/orders` + `Idempotency-Key` | Customer | 201 | 400 no key, 422 key reused with new body |
| `POST /api/orders/:id/status` | Per table below | 200 | 403, 409 `ILLEGAL_TRANSITION`, 409 `PAYMENT_REQUIRED` |
| `GET /api/orders/:id` | Owner, its restaurant, assigned rider, admin | 200 `{id, status, total, …}` | 403, 404 |
| `GET /api/orders/:id/track` | Same | SSE stream | 401, 403 |
| `POST /api/riders/:id/location` `{lat,lng}` | That rider | 204 | 400, 403, 429 |
| `GET /api/riders/:id/offers` | That rider | `{offers:[{offer_id, order_id}]}`, pending only | 403 |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | 200 | 403, 404, 409 |
| `POST /api/payments/webhook` | Signature | 200 | 400 stale, 401 bad signature, 422 amount mismatch |
| `POST /api/payments/mock/pay` | Customer | 202, sends a signed webhook | 404 |
| `POST /api/support/ask` `{order_id, question}` | Customer owner, admin | 200 | 403, 429 |
| `POST /api/eval/actors` | Only if `EVAL_HOOKS_ENABLED=true` | Shape from the brief | 404 when off |
| `GET /api/ops/invariants`, `/delays`, `/orders/:id/timeline` | Admin | 200 | 403 |
| `GET /health`, `GET /docs` | Public | 200 | 503 |

Every error uses one shape: `{"error":{"code","message","details","request_id"}}`.

| Transition | Allowed actor | Condition |
| --- | --- | --- |
| PLACED → ACCEPTED | Owning restaurant | `payment_status = PAID` |
| ACCEPTED → READY | Owning restaurant | Writes the dispatch event |
| READY → PICKED\_UP | Assigned rider | Rider is set |
| PICKED\_UP → DELIVERED | Assigned rider | Releases the slot |
| PLACED → CANCELLED | Customer, restaurant, admin | Flag refund if paid |
| ACCEPTED or READY → CANCELLED | Restaurant, admin | Cancel offer, release slot, flag refund |

All other moves, including repeating the current status, return 409. Keep the table as one pure function and test every pair.

**Idempotent creation:** insert the key row first, in the same transaction as the order. A concurrent duplicate waits on the primary key, then returns the stored response. The same key with a different body returns 422.

**Test-hook assumptions to confirm**

- `POST /api/orders` body: `{restaurant_id, items:[{name, qty, price}], delivery:{lat,lng}}`, with `delivery` optional. The server computes `total` as an integer. Webhook `amount` uses the same unit.
- Status body is `{"status":"READY"}`.
- Eval riders start online at random points within 500 m of `near`, then expire after 60 s without a ping. Restaurants sit at `near`.
- Eval tokens are normal JWTs, valid for 24 hours.

## Locations, tracking and ETA

A location ping touches only Redis, never Postgres. That keeps the write path cheap and easy to explain.

**Ingestion:** validate coordinates, check the token matches `:id`, then pipeline `GEOADD`, `ZADD riders:seen`, `HSET` and a publish to each of the rider’s order channels. The sweeper removes riders silent for 60 s from the GEO set. Searches filter by timestamp too, so a late sweep cannot offer to an offline rider.

| Load | Figure |
| --- | --- |
| Orders: 50,000 a day | About 0.6 a second on average |
| Judge simulator: 300 orders in 2 minutes | 2.5 a second |
| 100 riders pinging every 5 s | 20 writes a second |
| 10,000 riders pinging every 5 s | 2,000 pings a second |

To scale beyond one city, split the GEO keys by city, then shard by that key.

**SSE stream**

- Events: `snapshot`, `status`, `rider_assigned`, `rider_location`, `eta`, plus a heartbeat comment every 15 s.
- Subscribe to the channel before reading the snapshot, then de-duplicate by event ID. No update falls in the gap.
- Support `Last-Event-ID` by replaying `order_events`. Location pings are not replayed; the snapshot carries the latest one.
- Throttle location events to one a second per order. Close the stream after a final status.
- Accept a Bearer header, or `?token=` for browser `EventSource`. Redact it from logs.

**ETA** is deterministic and testable. Distance is haversine × 1.3 for roads. Speed is a smoothed rider speed, limited to 10–40 km/h, with 18 km/h as the default.

| Status | ETA formula |
| --- | --- |
| PLACED, ACCEPTED | Remaining prep + restaurant to customer + 3 min rider buffer |
| READY | Rider to restaurant + 2 min handover + restaurant to customer |
| PICKED\_UP | Rider to customer, plus any earlier batched stop |

Return `eta_seconds`, `eta_at` and `basis`, and recalculate on each throttled ping and status change.

## Payments, AI support and bonuses

### Payment webhook

1. Capture the raw request bytes before any JSON parsing.
2. Parse `t` and `v1`. Compute HMAC-SHA256 over `<t>.<raw body>` and compare with `timingSafeEqual`, checking lengths first.
3. Reject timestamps more than 300 s from server time.
4. In one transaction, insert the event ID, check the amount, set PAID and append an event. A failure rolls back the event ID too.
5. A repeated event ID returns 200 `{"duplicate":true}` and changes nothing. A payment for a cancelled order is flagged for refund.

The brief says replays are “rejected”. Ask whether a repeated ID should get an error code instead of a harmless 200.

### AI support

Rules decide the facts and the model only words them.

- Tools: `get_order`, `get_timeline`, `get_rider_position`, `get_dispatch_attempts`. The server binds them to the authorised order, so the model cannot read another customer’s data.
- The response holds `answer`, `status`, `delay_reason`, `eta_seconds` and `facts`. The server fills all fields except `answer` from the database.
- A verifier rejects answers that name a different status or an ETA not in the facts. Then, or on timeout (6 s), rate limit or missing key, return a template answer.
- Treat the question as untrusted text and give the model read-only tools.

| Delay reason | Rule (thresholds configurable) |
| --- | --- |
| `PAYMENT_PENDING` | Unpaid for over 2 min |
| `RESTAURANT_NOT_ACCEPTED` | Paid, still PLACED for over 3 min |
| `KITCHEN_SLOW` | ACCEPTED past the prep estimate |
| `NO_RIDER_NEARBY` | READY and no candidate found |
| `OFFERS_TIMING_OUT` | Two or more expired offers |
| `RIDER_OFFLINE` | Assigned rider is silent |
| `TRANSIT_SLOW` | PICKED\_UP past the first ETA by 5 min |
| `NOT_LATE` | None of the above |

Set `GEMINI_MODEL=gemini-3.8-flash` and confirm it is in your free list in AI Studio. Google’s [model page](https://aistudio.google.com/docs/models/gemini-3.6-flash) names 3.8 Flash as newest and shows a free tier for 3.6 Flash.

### Bonuses

- **Rate limiting:** Redis-backed, per user. Keep limits well above simulator traffic, and return 429 in the standard error shape.
- **Batching:** prefer a rider already heading to the same restaurant if drop points are within 1 km and pickup is at most 300 m farther than the nearest rider. Expose the chosen stop order.
- **Surge:** when waiting orders outnumber free slots, widen the radius from 3 km to 5 km and record why. The 30 s offer timeout stays fixed.

Put each behind a flag. With no batching or surge condition, behaviour must remain plain nearest-rider.

## Codebase standards and tests

Organise by feature, with pure domain logic kept apart from input and output.

```
src/
  main.ts                 # reads ROLE, wires dependencies, graceful shutdown
  config/env.ts           # Zod-validated env, fail fast
  platform/               # db, redis, queue, logger, errors, auth, clock
  modules/
    auth/  orders/  payments/  riders/  locations/
    dispatch/  tracking/  support/  ops/  eval/
      routes.ts  service.ts  repository.ts  schemas.ts
      domain/             # state machine, ETA, scoring: pure functions
  workers/                # dispatch, expiry, sweeper
migrations/
tests/{unit,integration,race}/
scripts/{simulate.ts,verify-contract.ts,sign-webhook.ts}
docker-compose.yml  Dockerfile  Caddyfile  .env.example
README.md  AGENTS.md  docs/decisions/
```

**Put this in `AGENTS.md`**

- Routes validate and call services. Services own transactions. Repositories own queries. Modules talk only through service interfaces.
- No `any`, no unhandled promises, no business logic in routes, no secrets in Git.
- Every state change and its event are written in the same transaction.
- Never do network or model calls while holding a database transaction.
- Never use an in-memory variable as the source of truth.
- Write the failing test first for dispatch, payments and the state machine.
- After each phase, run lint, type check and tests, then commit with a clear message. Do not start the next phase while red.
- If the brief and this plan disagree, the brief wins. Record assumptions in `docs/decisions/`.

| Environment variable | Default or example |
| --- | --- |
| `ROLE` | `api` or `worker` |
| `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET` | Required |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_aiopen_r2_test` |
| `EVAL_HOOKS_ENABLED` | `true` on the judged deployment |
| `OFFER_TTL_S`, `RIDER_STALE_S`, `DISPATCH_RADIUS_M` | 30, 60, 3000 |
| `BATCHING_ENABLED`, `SURGE_ENABLED` | `true` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional key; template fallback without it |

### Tests that must pass

| Test | Expected result |
| --- | --- |
| 50 parallel dispatch jobs for one order | One pending offer |
| 20 orders, one rider with capacity 2 | At most 2 reserved |
| Accept and expiry fired together, repeated 100 times | Exactly one outcome each time, load consistent |
| Accept after 30 s | 409, next rider keeps the offer |
| 20 parallel creates with one idempotency key | One order |
| Every state and actor pair | Only legal moves succeed |
| Forged, stale, altered, duplicate webhooks | No unwanted state change |
| Worker killed mid-run, Redis flushed | Sweeper recovers READY orders |
| Rider silent for 60 s | Gets no offers |
| Model returns a false status | Template answer replaces it |
| Customer reads another order or stream | 403 |

`scripts/simulate.ts` creates 100 riders and 200 orders by default, with a flag for 300 in 2 minutes. Riders ping every 5 s; some ignore offers, accept late or go silent. It drives orders to DELIVERED, then prints the audit and the p50, p95 and p99 time from READY to first offer. Target p95 under 2 s while riders are free. Put the measured output in the README.

## Build order, deployment and walkthrough

Deploy in the first phase and keep the live URL working. Each phase ends only when its gate passes.

1. **Skeleton:** new public repo (created after the brief unlocks), env config, Compose, migrations, errors, `/health`, `/docs`, CI, first deployment. *Gate: live HTTPS health check.*
2. **Auth, eval hooks, orders:** JWT, roles, actors, idempotency, state machine. *Gate: transition and idempotency tests.*
3. **Payments:** webhook and mock provider. *Gate: forged and replay tests.*
4. **Locations and dispatch:** GEO, offers, accept, expiry, sweeper, audit. *Gate: all race tests.*
5. **Tracking:** SSE, replay, ETA. *Gate: a scripted order shows moving rider events.*
6. **AI support:** tools, classifier, verifier, fallback. *Gate: works with and without a key.*
7. **Proof:** simulator, contract script, timeline endpoint, README. *Gate: 300-order run with zero violations on the live URL.*
8. **Bonuses:** rate limit, batching, surge, ops map. *Gate: phase 7 still passes.*

If time runs short, drop the ops map, then surge, then batching.

### Deployment

Run Compose on one always-on VM: Caddy, one API, two workers, Postgres and Redis with persistence and `maxmemory-policy noeviction`. Turn off proxy buffering for SSE. Add a restart policy and an uptime check.

Avoid free Render for the judged URL. Its [free web services sleep after 15 idle minutes, free Postgres expires after 30 days, and free Key Value keeps nothing on restart](https://render.com/docs/free).

**README must include:** live URL, `/docs` link, a 5-minute curl walkthrough, SSE event format, architecture, concurrency guarantees, assumptions, simulator results and known limits.

### Walkthrough answers

**How do you prevent double assignment?** The order row lock serialises work on one order. Partial unique indexes allow one pending and one accepted offer. A conditional update reserves rider capacity, backed by a CHECK constraint. Queue duplicates are therefore harmless.

**What if a rider accepts after the timeout?** The update requires PENDING status and an unexpired time on the database clock. The rider gets 409, even if the expiry job is late. The slot is released once.

**How do location writes scale?** Pings go to Redis only, as constant small writes plus a GEO update that grows logarithmically. There is no database row per ping. Split keys by city and shard when needed.

**What fails if Redis restarts?** Positions return with the next pings, and the sweeper rebuilds dispatch jobs from Postgres. Live events pause briefly, and clients reconnect for a fresh snapshot.

### Starting prompt for the coding agent

```text
Read the problem statement and the implementation plan in full before writing code.
Create AGENTS.md from the codebase standards. Build one phase at a time in the
stated order. For each phase: list the files, write tests, implement, run lint,
type check and tests, show the results, commit. Never weaken a database
constraint or a test to make a run pass. If the contract is ambiguous, record
the assumption in docs/decisions/ and tell me.
```

Give the agent this doc exported as Markdown, plus the original problem statement.
