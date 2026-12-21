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

  let running = true;
  const pingLoop = setInterval(() => {
    if (!running) return;
    for (let i = 0; i < actors.riders.length; i++) {
      // 5% of riders go silent to exercise offline detection
      if (i % 20 === 0) continue;
      const r = actors.riders[i]!;
      const lat = 12.9716 + (Math.random() - 0.5) * 0.015;
      const lng = 77.5946 + (Math.random() - 0.5) * 0.015;
      void fetch(`${BASE_URL}/api/riders/${r.id}/location`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${r.token}`,
        },
        body: JSON.stringify({ lat, lng }),
      }).catch(() => {});
    }
  }, 5000);

  const latenciesMs: number[] = [];
  let deliveredCount = 0;
  const intervalMs = Math.max(20, Math.floor((durationSec * 1000) / orderCount));

  const tasks: Array<Promise<void>> = [];

  for (let i = 0; i < orderCount; i++) {
    const cust = actors.customers[i % actors.customers.length]!;
    const rest = actors.restaurants[i % actors.restaurants.length]!;

    const task = (async () => {
      await new Promise((res) => setTimeout(res, i * intervalMs));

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
          delivery: {
            lat: 12.9716 + (Math.random() - 0.5) * 0.015,
            lng: 77.5946 + (Math.random() - 0.5) * 0.015,
          },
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
              await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${r.token}`,
                },
                body: JSON.stringify({ status: 'PICKED_UP' }),
              });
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
