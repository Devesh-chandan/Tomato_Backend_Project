import { describe, it, expect } from 'vitest';
import {
  computeWebhookSignature,
  verifyWebhookSignature,
} from '../../src/modules/payments/domain/signature.js';

describe('Payment webhook signature verification', () => {
  const secret = 'whsec_aiopen_r2_test';
  const rawBody = JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    data: { order_id: '00000000-0000-0000-0000-000000000001', amount: 500 },
  });

  it('accepts a valid signature within 300s window', () => {
    const nowSec = 1700000000;
    const sig = computeWebhookSignature(secret, nowSec, rawBody);
    const header = `t=${nowSec},v1=${sig}`;

    const res = verifyWebhookSignature(header, rawBody, secret, nowSec + 10);
    expect(res.valid).toBe(true);
  });

  it('rejects missing or malformed X-Signature header', () => {
    expect(verifyWebhookSignature(undefined, rawBody, secret, 1700000000)).toEqual({
      valid: false,
      statusCode: 401,
      code: 'INVALID_SIGNATURE',
      message: 'Missing or malformed X-Signature header',
    });

    expect(verifyWebhookSignature('t=abc,v1=123', rawBody, secret, 1700000000)).toEqual({
      valid: false,
      statusCode: 401,
      code: 'INVALID_SIGNATURE',
      message: 'Missing or malformed X-Signature header',
    });
  });

  it('rejects forged signature', () => {
    const nowSec = 1700000000;
    const forgedSig = '0'.repeat(64);
    const res = verifyWebhookSignature(
      `t=${nowSec},v1=${forgedSig}`,
      rawBody,
      secret,
      nowSec
    );
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.statusCode).toBe(401);
      expect(res.code).toBe('INVALID_SIGNATURE');
    }
  });

  it('rejects tampered raw body', () => {
    const nowSec = 1700000000;
    const sig = computeWebhookSignature(secret, nowSec, rawBody);
    const tampered = rawBody.replace('500', '1');
    const res = verifyWebhookSignature(`t=${nowSec},v1=${sig}`, tampered, secret, nowSec);
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.statusCode).toBe(401);
    }
  });

  it('rejects stale timestamps older than 300 seconds', () => {
    const t = 1700000000;
    const sig = computeWebhookSignature(secret, t, rawBody);
    const res = verifyWebhookSignature(`t=${t},v1=${sig}`, rawBody, secret, t + 301);
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.statusCode).toBe(400);
      expect(res.code).toBe('STALE_WEBHOOK');
    }
  });
});
