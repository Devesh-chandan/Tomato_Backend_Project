# 001 — Contract Assumptions

This document records assumptions made where the problem statement leaves request/response details open.

1. **`POST /api/orders` body**:
   - `{ restaurant_id: uuid, items: [{ name: string, qty: int > 0, price: int >= 0 }], delivery?: { lat: number, lng: number } }`
   - Server computes `total` as an integer (`sum(qty * price)`). Webhook `data.amount` uses the same integer unit.
   - `delivery` is optional; if omitted, defaults to a fallback or null (ETA uses restaurant/default coordinates when absent).

2. **`POST /api/orders/:id/status` body**:
   - `{ status: "ACCEPTED" | "READY" | "PICKED_UP" | "DELIVERED" | "CANCELLED" }`.

3. **`POST /api/eval/actors` behaviour**:
   - Enabled only when `EVAL_HOOKS_ENABLED=true` (returns `404` otherwise).
   - Seeds `riders` at random points within 500 m of `near` in Redis GEO and `riders:seen` (so they are immediately online and expire after `RIDER_STALE_S` = 60 s without a ping).
   - Seeds `restaurants` at `near` (`lat`, `lng`).
   - Returns normal JWT tokens valid for 24 hours.

4. **`POST /api/payments/webhook` replay handling**:
   - Stale timestamps (`|now - t| > 300s`) return `400`.
   - Invalid/missing HMAC-SHA256 signature returns `401`.
   - Amount mismatch returns `422`.
   - Duplicate `event_id` (already in `webhook_events`) is processed idempotently: returns `200 { "duplicate": true }` with no state mutation. (If a strict 409 error is required for replays instead of idempotent 200, this can be toggled.)
