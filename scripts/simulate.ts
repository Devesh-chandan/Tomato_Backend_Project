import { createHmac } from 'node:crypto';

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost:3000';
const WEBHOOK_SECRET =
  process.env['PAYMENT_WEBHOOK_SECRET'] ?? 'whsec_aiopen_r2_test';

function parseArg(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? Number(found.slice(prefix.length)) : fallback;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.floor((p / 100) * sorted.length)
  );
  return sorted[idx]!;
}

interface LatLng {
  lat: number;
  lng: number;
}

interface RouteLeg {
  waypoints: LatLng[];
  segIndex: number;
  onArrive: () => void;
}

interface RiderTrackState {
  lat: number;
  lng: number;
  silent: boolean;
  queue: RouteLeg[];
  lastPingAt: number;
}

const osrmCache = new Map<string, LatLng[]>();

async function fetchStreetRoute(from: LatLng, to: LatLng): Promise<LatLng[]> {
  const key = `${from.lat.toFixed(4)},${from.lng.toFixed(4)}->${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
  const cached = osrmCache.get(key);
  if (cached) return cached;

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const data = (await res.json()) as {
        routes?: Array<{
          geometry?: { coordinates?: Array<[number, number]> };
        }>;
      };
      const coords = data.routes?.[0]?.geometry?.coordinates;
      if (coords && coords.length >= 2) {
        const pts = coords.map(([lng, lat]) => ({ lat, lng }));
        osrmCache.set(key, pts);
        return pts;
      }
    }
  } catch {
    // Fall back to direct line if OSRM is unreachable or rate-limited
  }

  return [
    { lat: from.lat, lng: from.lng },
    { lat: to.lat, lng: to.lng },
  ];
}

function advanceAlongLeg(state: RiderTrackState, leg: RouteLeg, maxStepDeg: number): boolean {
  let remaining = maxStepDeg;

  while (remaining > 0 && leg.segIndex < leg.waypoints.length) {
    const nextPt = leg.waypoints[leg.segIndex]!;
    const dLat = nextPt.lat - state.lat;
    const dLng = nextPt.lng - state.lng;
    const dist = Math.hypot(dLat, dLng);

    if (dist <= remaining) {
      state.lat = nextPt.lat;
      state.lng = nextPt.lng;
      remaining -= dist;
      leg.segIndex++;
    } else {
      state.lat += (dLat / dist) * remaining;
      state.lng += (dLng / dist) * remaining;
      remaining = 0;
    }
  }

  return leg.segIndex >= leg.waypoints.length;
}

function enqueueLeg(state: RiderTrackState, waypoints: LatLng[]): Promise<void> {
  return new Promise((resolve) => {
    state.queue.push({
      waypoints,
      segIndex: 0,
      onArrive: resolve,
    });
  });
}

async function main(): Promise<void> {
  const riderCount = parseArg('riders', 100);
  const orderCount = parseArg('orders', 200);
  const durationSec = parseArg('duration', 60);

  console.log(
    `Starting simulator: ${riderCount} riders, ${orderCount} orders over ${durationSec}s against ${BASE_URL}`
  );

  const evalRes = await fetch(`${BASE_URL}/api/eval/actors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      riders: riderCount,
      restaurants: 10,
      customers: 20,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 2,
    }),
  });
  if (!evalRes.ok) {
    throw new Error(`Failed to seed actors: ${evalRes.status}`);
  }
  const actors = (await evalRes.json()) as {
    riders: Array<{ id: string; token: string; capacity: number }>;
    restaurants: Array<{ id: string; token: string }>;
    customers: Array<{ id: string; token: string }>;
  };

  const CENTER_LAT = 12.9716;
  const CENTER_LNG = 77.5946;
  const PICKUP_LOC: LatLng = { lat: CENTER_LAT, lng: CENTER_LNG };
  const HALF_SPREAD = 0.0075;
  const TICK_MS = 1000;
  const STEP_DEG = 0.0004; // ~44m per second along the street route
  const IDLE_HEARTBEAT_MS = 5000;

  const riderState = new Map<string, RiderTrackState>();
  for (let i = 0; i < actors.riders.length; i++) {
    const r = actors.riders[i]!;
    riderState.set(r.id, {
      lat: CENTER_LAT + (Math.random() - 0.5) * HALF_SPREAD * 2,
      lng: CENTER_LNG + (Math.random() - 0.5) * HALF_SPREAD * 2,
      silent: i % 20 === 0,
      queue: [],
      lastPingAt: 0,
    });
  }

  const sendLocation = (r: { id: string; token: string }, s: RiderTrackState) => {
    s.lastPingAt = Date.now();
    return fetch(`${BASE_URL}/api/riders/${r.id}/location`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${r.token}`,
      },
      body: JSON.stringify({ lat: s.lat, lng: s.lng }),
    }).catch(() => {});
  };

  // Seed initial positions so riders start spread across the map
  for (let i = 0; i < actors.riders.length; i++) {
    if (i % 20 === 0) continue;
    const r = actors.riders[i]!;
    const s = riderState.get(r.id)!;
    void sendLocation(r, s);
  }

  let running = true;
  const pingLoop = setInterval(() => {
    if (!running) return;
    const now = Date.now();
    for (let i = 0; i < actors.riders.length; i++) {
      // 5% of riders go silent to exercise offline detection
      if (i % 20 === 0) continue;
      const r = actors.riders[i]!;
      const s = riderState.get(r.id)!;

      const leg = s.queue[0];
      if (leg) {
        const arrived = advanceAlongLeg(s, leg, STEP_DEG);
        void sendLocation(r, s);
        if (arrived) {
          s.queue.shift();
          leg.onArrive();
        }
      } else if (now - s.lastPingAt >= IDLE_HEARTBEAT_MS) {
        // Idle riders stay parked where they are and send a heartbeat so they stay online
        void sendLocation(r, s);
      }
    }
  }, TICK_MS);

  const latenciesMs: number[] = [];
  let deliveredCount = 0;
  const intervalMs = Math.max(20, Math.floor((durationSec * 1000) / orderCount));

  const tasks: Array<Promise<void>> = [];

  for (let i = 0; i < orderCount; i++) {
    const cust = actors.customers[i % actors.customers.length]!;
    const rest = actors.restaurants[i % actors.restaurants.length]!;

    const task = (async () => {
      await new Promise((res) => setTimeout(res, i * intervalMs));

      const deliveryLoc = {
        lat: CENTER_LAT + (Math.random() - 0.5) * HALF_SPREAD * 2,
        lng: CENTER_LNG + (Math.random() - 0.5) * HALF_SPREAD * 2,
      };

      const orderRes = await fetch(`${BASE_URL}/api/orders`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${cust.token}`,
          'idempotency-key': `sim-${Date.now()}-${i}`,
        },
        body: JSON.stringify({
          restaurant_id: rest.id,
          items: [{ name: 'Combo', qty: 1, price: 250 }],
          delivery: deliveryLoc,
        }),
      });
      if (!orderRes.ok) return;
      const order = (await orderRes.json()) as { id: string; total: number };

      const payBody = JSON.stringify({
        id: `evt_sim_${order.id}`,
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: order.total },
      });
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac('sha256', WEBHOOK_SECRET)
        .update(`${t}.${payBody}`)
        .digest('hex');

      await fetch(`${BASE_URL}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': `t=${t},v1=${v1}`,
        },
        body: payBody,
      });

      await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${rest.token}`,
        },
        body: JSON.stringify({ status: 'ACCEPTED' }),
      });

      const readyAt = Date.now();
      await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${rest.token}`,
        },
        body: JSON.stringify({ status: 'READY' }),
      });

      // Poll rider offers until assigned
      for (let poll = 0; poll < 60; poll++) {
        for (const r of actors.riders) {
          const offRes = await fetch(`${BASE_URL}/api/riders/${r.id}/offers`, {
            headers: { authorization: `Bearer ${r.token}` },
          });
          if (!offRes.ok) continue;
          const offData = (await offRes.json()) as {
            offers: Array<{ offer_id: string; order_id: string }>;
          };
          const match = offData.offers.find((o) => o.order_id === order.id);
          if (match) {
            latenciesMs.push(Date.now() - readyAt);
            const acc = await fetch(
              `${BASE_URL}/api/riders/${r.id}/offers/${match.offer_id}/accept`,
              {
                method: 'POST',
                headers: { authorization: `Bearer ${r.token}` },
              }
            );
            if (acc.ok) {
              const rs = riderState.get(r.id);
              if (rs && !rs.silent) {
                // Leg 1: ride along OSRM street route to the restaurant pickup
                const toPickup = await fetchStreetRoute(
                  { lat: rs.lat, lng: rs.lng },
                  PICKUP_LOC
                );
                await enqueueLeg(rs, toPickup);
              }
              await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${r.token}`,
                },
                body: JSON.stringify({ status: 'PICKED_UP' }),
              });
              if (rs && !rs.silent) {
                // Leg 2: ride along OSRM street route from pickup to customer dropoff
                const toDropoff = await fetchStreetRoute(PICKUP_LOC, deliveryLoc);
                await enqueueLeg(rs, toDropoff);
              }
              await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${r.token}`,
                },
                body: JSON.stringify({ status: 'DELIVERED' }),
              });
              deliveredCount++;
              return;
            }
          }
        }
        await new Promise((res) => setTimeout(res, 250));
      }
    })();

    tasks.push(task);
  }

  await Promise.all(tasks);
  running = false;
  clearInterval(pingLoop);

  latenciesMs.sort((a, b) => a - b);
  console.log('--- Simulation Report ---');
  console.log(`Orders created: ${orderCount}`);
  console.log(`Orders delivered: ${deliveredCount}`);
  console.log(`Offers matched: ${latenciesMs.length}`);
  console.log(`p50 READY->offer: ${percentile(latenciesMs, 50)} ms`);
  console.log(`p95 READY->offer: ${percentile(latenciesMs, 95)} ms`);
  console.log(`p99 READY->offer: ${percentile(latenciesMs, 99)} ms`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
