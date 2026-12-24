# Deployment Guide — Tomato Live

This guide deploys Tomato Live as a live, always-on service (staying up through Jan 31 without manual intervention) using the repository's existing multi-stage [Dockerfile](../Dockerfile), which compiles both the Fastify backend (`dist/`) and the React + MapLibre frontend (`web/dist`) into a single production image.

> **Why single-origin Docker deployment is recommended:** The frontend in `web/src/api/client.ts` calls relative paths (`/health`, `/api/...`). Serving `web/dist` directly from Fastify (`src/platform/static.ts`) avoids CORS configuration and extra reverse-proxy glue.

---

## Option A (Recommended): Deploy on Railway

Railway can host PostgreSQL, Redis, the `api` service, and the `worker` service in one project from your GitHub repo.

### 1. Push your latest code to GitHub
```bash
git status
git add .
git commit -m "docs: add ARCHITECTURE.md, deployment guide, and README updates"
git push origin main
```

### 2. Provision Databases in Railway
1. Create a new Railway project → **Deploy from GitHub repo** → select your repo.
2. Add **PostgreSQL** (`+ New` → `Database` → `Add PostgreSQL`).
3. Add **Redis** (`+ New` → `Database` → `Add Redis`).

### 3. Configure the `api` Service
On the service created from your repo (rename it to `api`):
- **Builder:** `Dockerfile` (auto-detected from root `Dockerfile`)
- **Start Command:** `sh -c "node dist/platform/migrate.js && node dist/main.js"`
- **Healthcheck Path:** `/health`
- **Variables:**
  ```env
  ROLE=api
  HOST=0.0.0.0
  PORT=3000
  DATABASE_URL=${{Postgres.DATABASE_URL}}
  REDIS_URL=${{Redis.REDIS_URL}}
  JWT_SECRET=<generate-a-32+-char-random-string>
  PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test
  EVAL_HOOKS_ENABLED=true
  OFFER_TTL_S=30
  RIDER_STALE_S=60
  DISPATCH_RADIUS_M=3000
  BATCHING_ENABLED=true
  SURGE_ENABLED=true
  RATE_LIMIT_ENABLED=true
  GEMINI_API_KEY=<optional-gemini-key>
  GEMINI_MODEL=gemini-3.8-flash
  ```
- Under **Settings → Networking**, click **Generate Domain** to get your public HTTPS URL (e.g. `https://tomato-api.up.railway.app`).

### 4. Configure the `worker` Service
Add a second service from the **same GitHub repo** (rename it to `worker`):
- **Builder:** `Dockerfile`
- **Start Command:** `node dist/main.js`
- **Public Networking:** Disabled (worker has no HTTP port)
- **Variables:** Same `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `OFFER_TTL_S`, `RIDER_STALE_S`, `DISPATCH_RADIUS_M`, `BATCHING_ENABLED`, `SURGE_ENABLED`, and set:
  ```env
  ROLE=worker
  ```
*(Optional: set Replicas to `2` in Railway settings to run multi-worker dispatch in production.)*

---

## Option B: Deploy on Render

1. Create a **Render PostgreSQL** instance and a **Render Key Value (Redis)** instance.
2. Create a **Web Service** from your GitHub repo:
   - **Runtime:** `Docker`
   - **Docker Command:** `sh -c "node dist/platform/migrate.js && node dist/main.js"`
   - **Health Check Path:** `/health`
   - Add the same environment variables as Option A (`ROLE=api`, `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, etc.).
3. Create a **Background Worker** from the same GitHub repo:
   - **Runtime:** `Docker`
   - **Docker Command:** `node dist/main.js`
   - Add the same environment variables with `ROLE=worker`.

> **Note:** Render free web services spin down after 15 minutes of inactivity and free Postgres expires after 30 days. Make sure the chosen tier stays active through **Jan 31**.

---

## Option C: Split Frontend on Vercel (Optional)

If you want your submitted live link to be a `*.vercel.app` URL while the backend runs on Railway/Render:
1. Keep `api` + `worker` + Postgres + Redis running on Railway or Render (say `https://tomato-api.up.railway.app`).
2. Add `web/vercel.json`:
   ```json
   {
     "rewrites": [
       { "source": "/api/:path*", "destination": "https://tomato-api.up.railway.app/api/:path*" },
       { "source": "/health", "destination": "https://tomato-api.up.railway.app/health" },
       { "source": "/docs/:path*", "destination": "https://tomato-api.up.railway.app/docs/:path*" },
       { "source": "/(.*)", "destination": "/index.html" }
     ]
   }
   ```
3. In Vercel, import your repo with **Root Directory:** `web`, **Framework Preset:** `Vite`, **Build Command:** `npm run build`, **Output Directory:** `dist`.
4. Note that SSE streaming (`/api/orders/:id/track`) works most reliably directly against Railway/Render without an extra proxy layer buffering responses.

---

## Option D: Self-Hosted VPS with Docker Compose

On any Ubuntu VM with Docker & Docker Compose:
```bash
git clone <your-repo-url>
cd Tomato_Backend_Project
cp .env.example .env
# Edit .env with a strong JWT_SECRET and optional GEMINI_API_KEY
docker compose up -d --build
```
To enable automatic HTTPS with Caddy, replace `:80` in [Caddyfile](../Caddyfile) with your domain name (keeping `flush_interval -1` for SSE).

---

## Post-Deployment Verification

Replace `<LIVE_URL>` with your deployed URL:

```bash
# 1. Verify API, Postgres, and Redis health
curl -sS https://<LIVE_URL>/health

# 2. Check OpenAPI docs in a browser
# https://<LIVE_URL>/docs

# 3. Check Prometheus metrics
curl -sS https://<LIVE_URL>/metrics

# 4. Run contract smoke check against the live URL (from your laptop)
BASE_URL=https://<LIVE_URL> npm run verify:contract
```

Finally, open `https://<LIVE_URL>` in a browser, click **Seed Fleet**, create an order with **New Order**, and confirm live rider updates and ETAs appear on the map.
