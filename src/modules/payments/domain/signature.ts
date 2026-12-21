import { createHmac, timingSafeEqual } from 'node:crypto';

export function computeWebhookSignature(
  secret: string,
  timestampSec: number,
  rawBody: string | Buffer
): string {
  const payload = `${timestampSec}.${typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')}`;
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export type SignatureCheckResult =
  | { valid: true; timestampSec: number }
  | { valid: false; statusCode: 400 | 401; code: string; message: string };

export function verifyWebhookSignature(
  header: string | undefined,
  rawBody: string | Buffer,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): SignatureCheckResult {
  if (!header) {
    return {
      valid: false,
      statusCode: 401,
      code: 'INVALID_SIGNATURE',
      message: 'Missing or malformed X-Signature header',
    };
  }

  const parts = header.split(',').map((p) => p.trim());
  let tStr: string | undefined;
  let v1Str: string | undefined;
  for (const part of parts) {
    if (part.startsWith('t=')) tStr = part.slice(2);
    if (part.startsWith('v1=')) v1Str = part.slice(3);
  }

  if (!tStr || !v1Str || !/^\d+$/.test(tStr) || !/^[0-9a-fA-F]+$/.test(v1Str)) {
    return {
      valid: false,
      statusCode: 401,
      code: 'INVALID_SIGNATURE',
      message: 'Missing or malformed X-Signature header',
    };
  }

  const timestampSec = Number(tStr);
  if (Math.abs(nowSec - timestampSec) > 300) {
    return {
      valid: false,
      statusCode: 400,
      code: 'STALE_WEBHOOK',
      message: 'Webhook timestamp is outside the 300-second tolerance window',
    };
  }

  const expectedHex = computeWebhookSignature(secret, timestampSec, rawBody);
  const actualBuf = Buffer.from(v1Str.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');

  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return {
      valid: false,
      statusCode: 401,
      code: 'INVALID_SIGNATURE',
      message: 'Webhook signature verification failed',
    };
  }

  return { valid: true, timestampSec };
}
