<!-- PROJECT HERO BANNER -->
<div align="center">
  <a href="https://api-production-5c400761.up.railway.app" target="_blank">
    <img src="docs/images/tomato-hero-banner.png" alt="Tomato Live Hero Banner" width="100%">
  </a>
  <br />
  <br />
  <a href="https://api-production-5c400761.up.railway.app" target="_blank">
    <img src="docs/images/app-logo.svg" alt="Tomato Live Logo" width="64" height="64" />
  </a>

  <h1 align="center">Tomato Live</h1>

  <p>
    <strong>Real-Time Order Dispatch, Live Tracking &amp; Concurrency Engine</strong>
    <br />
    Production-style food delivery dispatch backend with PostgreSQL-enforced safety invariants,
    Redis GEO matching, BullMQ workers, SSE live tracking with ETAs, HMAC-verified webhooks,
    grounded AI support, and a MapLibre dispatch command center.
    <br />
    <br />
    <a href="https://api-production-5c400761.up.railway.app" target="_blank"><strong>🌐 Live Demo</strong></a>
    ·
    <a href="#-platform-walkthrough"><strong>Screenshots</strong></a>
    ·
    <a href="https://api-production-5c400761.up.railway.app/docs" target="_blank"><strong>API Docs (Swagger)</strong></a>
    ·
    <a href="ARCHITECTURE.md"><strong>Architecture</strong></a>
    ·
    <a href="https://api-production-5c400761.up.railway.app/health" target="_blank"><strong>Health</strong></a>
    ·
    <a href="docs/DEPLOYMENT.md"><strong>Deployment</strong></a>
  </p>
</div>

<p align="center">
  <a href="https://api-production-5c400761.up.railway.app" target="_blank"><img src="https://img.shields.io/badge/Live_Demo-Railway-0B0D0E?style=flat-square&logo=railway&logoColor=white" alt="Live Demo"></a>
  <a href="https://api-production-5c400761.up.railway.app/docs" target="_blank"><img src="https://img.shields.io/badge/OpenAPI-Swagger_UI-85EA2D?style=flat-square&logo=swagger&logoColor=black" alt="Swagger Docs"></a>
  <a href="ARCHITECTURE.md"><img src="https://img.shields.io/badge/Architecture-Flight_Recorder-E53935?style=flat-square" alt="Architecture"></a>
  <a href="docs/decisions/001-contract-assumptions.md"><img src="https://img.shields.io/badge/Contract-Documented-10B981?style=flat-square" alt="Contract Assumptions"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-5.7_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Node.js-22_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22">
  <img src="https://img.shields.io/badge/Fastify-5.2-000000?style=flat-square&logo=fastify&logoColor=white" alt="Fastify 5">
  <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19">
  <img src="https://img.shields.io/badge/MapLibre_GL-5.x-396CB2?style=flat-square" alt="MapLibre">
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/Redis-7_GEO-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Redis 7">
  <img src="https://img.shields.io/badge/BullMQ-5-E53935?style=flat-square" alt="BullMQ">
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker">
</p>

---

## 📍 Table of Contents

<details open>
<summary><strong>Navigation Menu</strong></summary>
<br />

| Section | Focus Area | Anchor Link |
| :--- | :--- | :--- |
| **1. Overview & Live Links** | Pitch, Live Console, Swagger & Health | [Top](#tomato-live) |
| **2. Problem, Matrix & Scope** | Concurrency Challenges & Evaluation Rubric | [Problem & Matrix](#-problem-evaluation-matrix--scope) |
| **3. Platform Walkthrough** | Live UI Screenshots (Map, Orders, Riders, AI, Docs) | [Platform Walkthrough](#-platform-walkthrough) |
| **4. Architecture & Walkthrough** | System Diagram + 3 Core Engineering Deep Dives | [Architecture & Deep Dives](#️-architecture--walkthrough-deep-dives) |
| **5. Quickstart** | Local Setup, Docker Compose & Simulator | [Quickstart](#-quickstart) |
| **6. Live Endpoints & Deployment** | Production URLs & Railway Multi-Service Topology | [Live Endpoints & Deployment](#-live-endpoints--deployment) |
| **7. API Reference** | All 19 REST & SSE Routes, Roles & Rate Limits | [API Reference](#-api-reference) |
| **8. Database & Redis** | Schema, Partial Unique Indexes & Geospatial Keys | [Database & Redis](#️-database--redis) |
| **9. Testing & Benchmarks** | Unit, Integration, Race Tests & Load Simulator | [Testing & Benchmarks](#-testing--benchmarks) |
| **10. Environment & Tree** | Config Variables, Bonus Features & Repo Layout | [Config & Repository](#-environment-variables--repository-structure) |

</details>

---

## 💡 Problem, Evaluation Matrix & Scope

### Problem Context

Real-time delivery systems break under concurrency in four predictable ways:

1. **Double Assignment:** Parallel workers offer or assign the same order to two riders simultaneously.
2. **Capacity Leaks & Races:** Two orders claim a rider's last slot at once, or a rider accepts an offer right as the 30-second TTL expires.
3. **Duplicate Orders & Replayed Webhooks:** Retried client requests or forged/replayed payment webhooks corrupt ledger state.
4. **Slow Location Writes & Hallucinated Support:** Writing every GPS ping to Postgres overwhelms the DB, while ungrounded LLMs invent fake delivery statuses.

**Tomato Live** solves all four around a **"flight recorder"** architecture: PostgreSQL owns source-of-truth state and safety invariants, every mutation appends to `order_events` in the same transaction, and Redis owns fast rebuildable geospatial and pub/sub state.

---

### Evaluation Matrix

| Area | Points | How Tomato Live Delivers |
| :--- | :---: | :--- |
| **API Design & Auth** | 10 | Fastify 5 + Zod validation, JWT RBAC (`customer`, `restaurant`, `rider`, `admin`), unified error envelope, auto-generated OpenAPI `/docs` |
| **State Machine & Idempotency** | 15 | Pure transition validator (`src/modules/orders/domain/state-machine.ts`); `Idempotency-Key` + SHA-256 `request_hash` in `idempotency_keys` |
| **Location Store** | 10 | Zero Postgres writes per ping; single pipelined Redis write (`GEOADD`, `ZADD`, `HSET`, `PUBLISH`); `ZMSCORE` freshness & 5s stale eviction |
| **Dispatch Under Concurrency** | 20 | `FOR UPDATE` locking, global lock order `orders → offers/riders`, atomic `WHERE load < capacity`, partial unique indexes `one_pending_offer` & `one_accepted_offer` |
| **Realtime Tracking & ETA** | 15 | SSE (`/api/orders/:id/track`) with `Last-Event-ID` replay, Postgres outbox relay, 1/sec throttling, EMA speed & deterministic ETA |
| **Payment Webhook** | 10 | Raw-body HMAC-SHA256 verification (`timingSafeEqual`), `±300s` replay window, integer amount check, `webhook_events` deduplication |
| **AI Support** | 10 | Read-only grounded context from `order_events` + Redis ETA behind `LlmProvider`, pure response verifier, deterministic template fallback |
| **Engineering** | 10 | Strict TS (`noUncheckedIndexedAccess`, no `any`), ESLint, Vitest unit/integration/race suites, Docker, Caddy, `/health`, `/metrics`, live Railway deploy |
| **Bonus Features** | +30 | Same-restaurant order batching, surge-aware radius expansion (3 km → 5 km), Redis fixed-window rate limiting, MapLibre + OSRM live dispatch UI |

---

### System Scope

- **Live URL:** `https://api-production-5c400761.up.railway.app` (single-origin `ROLE=api` serving both API & `web/dist`, paired with `ROLE=worker` + Postgres 16 + Redis 7).
- **Best for:** End-to-end dispatch simulation, concurrency safety audits, real-time tracking, and automated evaluation harnesses (`EVAL_HOOKS_ENABLED=true`).
- **Docs for AI Walkthrough:** See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/decisions/001-contract-assumptions.md](docs/decisions/001-contract-assumptions.md).

---

## 🎬 Platform Walkthrough

> All screenshots below were captured directly from the live production deployment at [`api-production-5c400761.up.railway.app`](https://api-production-5c400761.up.railway.app).

<details open>
<summary><strong>Live Dispatch Map &amp; Order Console</strong></summary>
<br />

Full-bleed **MapLibre GL JS + OpenStreetMap + OSRM** dispatch command center with live order queue, clickable `Pickup Spot` and `Drop` route pins, real-time ETA panel, and invariant counters.

<p align="center">
  <img src="docs/images/01-dispatch-map.png" alt="Tomato Live Dispatch Map Command Center" width="880">
</p>

</details>

<details open>
<summary><strong>Orders Ledger &amp; Rider Fleet</strong></summary>
<br />

Real-time order state machine view with payment badges (`PAID`, `PENDING`, `REFUND_REQUIRED`) alongside live rider capacity, online freshness, and ping health.

| Orders Ledger | Live Rider Fleet |
| :---: | :---: |
| <img src="docs/images/02-orders-page.png" alt="Orders Ledger Page" width="430"> | <img src="docs/images/03-riders-page.png" alt="Rider Fleet Page" width="430"> |

</details>

<details open>
<summary><strong>Payments, Grounded AI Support &amp; Ops Analytics</strong></summary>
<br />

Inspect HMAC-verified webhook activity, query grounded AI support tied strictly to `order_events`, and monitor live fleet & invariant metrics.

| Payments &amp; Webhooks | AI Support (Grounded) | Ops Analytics &amp; Invariants |
| :---: | :---: | :---: |
| <img src="docs/images/04-payments-page.png" alt="Payments and Webhooks Page" width="285"> | <img src="docs/images/05-support-page.png" alt="AI Support Page" width="285"> | <img src="docs/images/06-analytics-page.png" alt="Analytics Page" width="285"> |

<p align="center">
  <img src="docs/images/08-settings-page.png" alt="Runtime Settings & Configuration Page" width="760">
</p>

</details>

<details open>
<summary><strong>Interactive OpenAPI / Swagger Documentation</strong></summary>
<br />

Auto-generated from Zod schemas via `fastify-type-provider-zod` at [`/docs`](https://api-production-5c400761.up.railway.app/docs), with Bearer JWT authorization built in.

<p align="center">
  <img src="docs/images/07-swagger-docs.png" alt="Swagger OpenAPI Documentation" width="820">
</p>

</details>

---

## 🏗️ Architecture & Walkthrough Deep Dives

```mermaid
flowchart LR
  Client["Web UI (MapLibre + OSRM) / API Clients"] -->|HTTP + SSE| API["Fastify API (ROLE=api :3000)"]
  API -->|ACID Tx + Outbox| PG[("PostgreSQL 16<br/>Source of Truth")]
  API -->|GEO / PubSub / Rate Limit| Redis[("Redis 7<br/>Fast Rebuildable State")]
  API -->|Enqueue Jobs| Bull["BullMQ Queues"]
  Bull --> Worker["Dispatch & Expiry Worker<br/>(ROLE=worker)"]
  Worker -->|GEOSEARCH| Redis
  Worker -->|FOR UPDATE + Constraints| PG
  Worker -->|Outbox Relay: order:id| Redis
  API -->|Grounded Context| Gemini["Gemini LLM<br/>(Template Fallback)"]
```

### The 3 Walkthrough Questions (Quick Answers)

| Question | Exact Mechanism in Tomato Live |
| :--- | :--- |
| **1. How do you prevent double assignment?** | Defense in depth: global lock order **`orders` → `offers`/`riders`** (`SELECT ... FOR UPDATE`), zero network/Redis I/O inside transactions, atomic slot claim `UPDATE riders SET load = load + 1 WHERE id = $1 AND load < capacity`, and PostgreSQL partial unique indexes `one_pending_offer` & `one_accepted_offer`. |
| **2. What happens when a rider accepts after timeout?** | Both `acceptOffer` and `expireOffer` lock the `orders` row first and compare against **`clock_timestamp()`** (so lock wait time never freezes the clock). A late accept updates zero rows and returns **`409 OFFER_EXPIRED`**; the expiry job (or 5s sweeper) marks the offer `EXPIRED`, decrements `riders.load`, and re-queues dispatch for the next rider. |
| **3. How do location writes scale?** | Zero PostgreSQL writes per GPS ping. `LocationsService.recordPing` executes a single **pipelined Redis round trip** (`GEOADD riders:geo`, `ZADD riders:seen`, `HSET rider:{id}`, `PUBLISH order:{id}`). Reads filter stale riders via `ZMSCORE`, SSE throttles to 1/sec, and production scales horizontally by sharding `riders:geo:{city_id}`. |

> Full sequence diagrams, failure-mode matrix, and code citations are in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

---

## ⚡ Quickstart

### Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose (for local PostgreSQL, Redis, and Testcontainers)

### Run Locally With Docker Compose
```bash
git clone https://github.com/Devesh-chandan/Tomato_Backend_Project.git
cd Tomato_Backend_Project
cp .env.example .env
docker compose up -d --build
```
Services started: `postgres`, `redis`, `migrate`, `api` (`:3000`), `worker` (`replicas: 2`), and `caddy` (`:80`, with `flush_interval -1` for SSE).

### Run the Concurrency & Load Simulator
```bash
npm install
npm run simulate -- --orders=200 --riders=100
```

---

## 🌐 Live Endpoints & Deployment

| Service / Endpoint | Live URL | Purpose |
| :--- | :--- | :--- |
| **Web Dispatch Console** | [`https://api-production-5c400761.up.railway.app`](https://api-production-5c400761.up.railway.app) | MapLibre live map, Orders, Riders, Payments, AI Support, Analytics |
| **Swagger / OpenAPI** | [`/docs`](https://api-production-5c400761.up.railway.app/docs) | Interactive API explorer for all 19 routes |
| **Health Check** | [`/health`](https://api-production-5c400761.up.railway.app/health) | Live Postgres & Redis connectivity (`200 ok` / `503 degraded`) |
| **Prometheus Metrics** | [`/metrics`](https://api-production-5c400761.up.railway.app/metrics) | Active orders, delivered count, online riders, invariant violations |

**Production Topology (Railway):** `Postgres 16` + `Redis 7` + `api` (`ROLE=api`, runs `migrate.js && main.js`, serves `web/dist`) + `worker` (`ROLE=worker`, runs BullMQ consumers + 5s sweeper). See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for full Railway, Render, Vercel-proxy, and VPS steps.

---

## 📡 API Reference

All errors follow one consistent envelope:
```json
{ "error": { "code": "STRING", "message": "Human readable", "details": {}, "request_id": "uuid" } }
```

| Group | Method &amp; Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| **System** | `GET /health` | Public | Live Postgres & Redis check |
| **System** | `GET /metrics` | Public | Prometheus-format operational gauges |
| **Auth** | `POST /api/auth/register` | Public | Register `customer`, `restaurant`, or `rider` (24h JWT) |
| **Auth** | `POST /api/auth/login` | Public | Login and obtain JWT |
| **Eval** | `POST /api/eval/actors` | `EVAL_HOOKS_ENABLED` | Seed riders (online within 500 m), restaurants, customers |
| **Eval** | `POST /api/eval/admin-token` | `EVAL_HOOKS_ENABLED` | Issue admin JWT for local/ops inspection |
| **Orders** | `POST /api/orders` | `customer` | Create order idempotently (`Idempotency-Key` required) |
| **Orders** | `GET /api/orders/:id` | Participant / `admin` | Fetch order details |
| **Orders** | `POST /api/orders/:id/status` | Role-checked | State transition (`READY` enqueues BullMQ dispatch) |
| **Payments** | `POST /api/payments/webhook` | HMAC `X-Signature` | Raw-body verified webhook (`±300s` guard, deduped) |
| **Payments** | `POST /api/payments/mock/pay` | `customer` | Mock payment trigger for testing |
| **Locations** | `POST /api/riders/:id/location` | `rider` (120/min) | Pipelined Redis GPS ping + Pub/Sub fan-out |
| **Dispatch** | `GET /api/riders/:id/offers` | `rider` | List non-expired `PENDING` offers for rider |
| **Dispatch** | `POST /api/riders/:id/offers/:offerId/accept` | `rider` | Atomic accept with `clock_timestamp()` expiry guard |
| **Tracking** | `GET /api/orders/:id/track` | JWT / `?token=` | SSE stream (`snapshot`, `status`, `rider_assigned`, `rider_location`, `eta`) |
| **Support** | `POST /api/support/ask` | `customer`/`admin` (60/min) | Grounded AI answer with verifier & template fallback |
| **Ops** | `GET /api/ops/invariants` | `admin` | Live SQL audit for safety invariant violations |
| **Ops** | `GET /api/ops/orders/:id/timeline` | `admin` | Full `order_events` flight-recorder timeline |
| **Ops** | `GET /api/ops/delays` | `admin` | Active orders with classified delay reasons |
| **Ops** | `GET /api/ops/overview` | `admin` | Live snapshot powering the dispatch console |

---

## 🗄️ Database & Redis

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

- **PostgreSQL 16 (Source of Truth):** `migrations/001_initial.sql` enforces `one_pending_offer`, `one_accepted_offer`, `CHECK (load >= 0 AND load <= capacity)`, `idempotency_keys(customer_id, key)`, `webhook_events(event_id)`, and the transactional `order_events` outbox.
- **Redis 7 (Fast Rebuildable State):** `riders:geo` (GEO index), `riders:seen` (heartbeat timestamps), `rider:{id}` (cached position + EMA speed), `rider:{id}:orders` (active order set), `order:{id}` (Pub/Sub), rate-limit buckets, and BullMQ queues.

---

## 🧪 Testing & Benchmarks

```bash
npm run lint               # Strict ESLint (no-any, no-floating-promises)
npm run typecheck          # tsc --noEmit (strict + noUncheckedIndexedAccess)
npm run test:unit          # Pure domain logic, signature, verifier, env, rate limiter
npm run test:integration   # Real Postgres + Redis via Testcontainers
npm run test:race          # Concurrent dispatch, late-accept vs expiry, capacity contention
npm run verify:contract    # End-to-end API contract smoke test
```

---

## ⚙️ Environment Variables & Repository Structure

Validated fail-fast at startup by [src/config/env.ts](src/config/env.ts):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ROLE` | `api` | Process role: `api` or `worker` |
| `DATABASE_URL` | **Required** | PostgreSQL connection string |
| `REDIS_URL` | **Required** | Redis connection string |
| `JWT_SECRET` | **Required** | JWT signing secret (min 16 chars) |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | HMAC-SHA256 webhook secret |
| `EVAL_HOOKS_ENABLED` | `false` | Enables `/api/eval/*` seeding endpoints |
| `OFFER_TTL_S` / `RIDER_STALE_S` | `30` / `60` | Offer TTL & offline rider cutoff (seconds) |
| `DISPATCH_RADIUS_M` | `3000` | Base search radius (expands to 5000 m in surge) |
| `BATCHING_ENABLED` / `SURGE_ENABLED` | `true` / `true` | Bonus dispatch optimizations |
| `RATE_LIMIT_ENABLED` / `MAX` / `WINDOW_S` | `true` / `300` / `60` | Global Redis fixed-window limiter |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | `""` / `gemini-3.8-flash` | Optional AI provider (empty uses template fallback) |

```text
Tomato_Backend_Project/
├── ARCHITECTURE.md          # Full architecture & 3 walkthrough deep dives
├── docs/
│   ├── DEPLOYMENT.md        # Railway, Render, Vercel-proxy & VPS guide
│   ├── decisions/           # Contract assumptions (001-contract-assumptions.md)
│   └── images/              # Hero banner, logo & live UI screenshots
├── migrations/              # 001_initial.sql (constraints & partial unique indexes)
├── scripts/                 # simulate.ts, verify-contract.ts, sign-webhook.ts
├── src/
│   ├── config/env.ts        # Zod-validated fail-fast env config
│   ├── modules/             # auth, dispatch, eval, locations, ops, orders, payments, support, tracking
│   ├── platform/            # db, redis, queue, auth, rate-limit, errors, logger, static
│   ├── workers/             # dispatch-worker.ts (BullMQ + 5s sweeper)
│   ├── app.ts               # Fastify wiring, Swagger, /health, /metrics
│   └── main.ts              # ROLE=api | ROLE=worker entrypoint
├── tests/                   # unit/, integration/, race/
├── web/                     # React 19 + Vite + MapLibre GL JS Dispatch Console
├── Caddyfile                # Reverse proxy with SSE flush_interval -1
├── docker-compose.yml       # Local multi-container stack (2 worker replicas)
└── Dockerfile               # Multi-stage build (API + Worker + Web UI)
```

---

<p align="center">
  Built by <strong>Devesh Chandan</strong> · <a href="https://api-production-5c400761.up.railway.app">Live App</a> · <a href="https://api-production-5c400761.up.railway.app/docs">Swagger Docs</a> · <a href="ARCHITECTURE.md">ARCHITECTURE.md</a>
</p>
