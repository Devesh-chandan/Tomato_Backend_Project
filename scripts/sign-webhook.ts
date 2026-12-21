import { createHmac } from 'node:crypto';

const secret = process.env['PAYMENT_WEBHOOK_SECRET'] ?? 'whsec_aiopen_r2_test';
const rawBody = process.argv[2];

if (!rawBody) {
  console.error('Usage: tsx scripts/sign-webhook.ts <raw-json-body>');
  process.exit(1);
}

const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', secret)
  .update(`${t}.${rawBody}`)
  .digest('hex');

console.log(`t=${t},v1=${v1}`);
