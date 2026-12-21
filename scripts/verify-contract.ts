import { createHmac } from 'node:crypto';

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost:3000';
const WEBHOOK_SECRET =
  process.env['PAYMENT_WEBHOOK_SECRET'] ?? 'whsec_aiopen_r2_test';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Contract assertion failed: ${msg}`);
  }
}

async function main(): Promise<void> {
  console.log(`Verifying contract against ${BASE_URL}...`);

  const health = await fetch(`${BASE_URL}/health`);
  assert(health.status === 200, `GET /health returned ${health.status}`);

  const docs = await fetch(`${BASE_URL}/docs/json`);
  assert(docs.status === 200, `GET /docs/json returned ${docs.status}`);

  const evalRes = await fetch(`${BASE_URL}/api/eval/actors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      riders: 2,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 2,
    }),
  });
  assert(evalRes.status === 200, `POST /api/eval/actors returned ${evalRes.status}`);
  const actors = (await evalRes.json()) as {
    riders: Array<{ id: string; token: string; capacity: number }>;
    restaurants: Array<{ id: string; token: string }>;
    customers: Array<{ id: string; token: string }>;
  };

  const customer = actors.customers[0]!;
  const restaurant = actors.restaurants[0]!;

  const orderRes = await fetch(`${BASE_URL}/api/orders`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${customer.token}`,
      'idempotency-key': `contract-${Date.now()}`,
    },
    body: JSON.stringify({
      restaurant_id: restaurant.id,
      items: [{ name: 'Paneer Tikka', qty: 1, price: 320 }],
      delivery: { lat: 12.98, lng: 77.6 },
    }),
  });
  assert(orderRes.status === 201, `POST /api/orders returned ${orderRes.status}`);
  const order = (await orderRes.json()) as {
    id: string;
    status: string;
    total: number;
  };
  assert(order.status === 'PLACED', 'Order should be PLACED');
  assert(order.total === 320, 'Order total should be 320');

  const webhookBody = JSON.stringify({
    id: `evt_contract_${Date.now()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${t}.${webhookBody}`)
    .digest('hex');

  const payRes = await fetch(`${BASE_URL}/api/payments/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature': `t=${t},v1=${v1}`,
    },
    body: webhookBody,
  });
  assert(payRes.status === 200, `POST /api/payments/webhook returned ${payRes.status}`);

  for (const status of ['ACCEPTED', 'READY'] as const) {
    const stRes = await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${restaurant.token}`,
      },
      body: JSON.stringify({ status }),
    });
    assert(stRes.status === 200, `Transition to ${status} returned ${stRes.status}`);
  }

  let matchedRider: { id: string; token: string } | undefined;
  let matchedOfferId: string | undefined;
  for (let attempt = 0; attempt < 20 && !matchedOfferId; attempt++) {
    for (const r of actors.riders) {
      const offRes = await fetch(`${BASE_URL}/api/riders/${r.id}/offers`, {
        headers: { authorization: `Bearer ${r.token}` },
      });
      const data = (await offRes.json()) as {
        offers: Array<{ offer_id: string; order_id: string }>;
      };
      const found = data.offers.find((o) => o.order_id === order.id);
      if (found) {
        matchedRider = r;
        matchedOfferId = found.offer_id;
        break;
      }
    }
    if (!matchedOfferId) {
      await new Promise((res) => setTimeout(res, 250));
    }
  }
  assert(matchedRider && matchedOfferId, 'Offer was not dispatched within 5s');

  const accRes = await fetch(
    `${BASE_URL}/api/riders/${matchedRider.id}/offers/${matchedOfferId}/accept`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${matchedRider.token}` },
    }
  );
  assert(accRes.status === 200, `Accept offer returned ${accRes.status}`);

  const supRes = await fetch(`${BASE_URL}/api/support/ask`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${customer.token}`,
    },
    body: JSON.stringify({
      order_id: order.id,
      question: 'Where is my order?',
    }),
  });
  assert(supRes.status === 200, `POST /api/support/ask returned ${supRes.status}`);

  console.log('All contract checks passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
