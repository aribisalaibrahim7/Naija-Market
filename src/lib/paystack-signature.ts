import crypto from 'node:crypto';

export const PAYSTACK_WEBHOOK_IPS = [
  '52.31.139.75',
  '52.49.173.169',
  '52.214.14.220',
] as const;

export const MAX_WEBHOOK_SKEW_SECONDS = 300;

export interface SignatureVerifyResult {
  valid: boolean;
  scheme: 'paystack-signature' | 'x-paystack-signature' | 'none';
  reason?: string;
  timestamp?: number;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(normA) || !/^[0-9a-f]+$/.test(normB)) return false;
  if (normA.length !== normB.length) return false;
  const bufA = Buffer.from(normA, 'hex');
  const bufB = Buffer.from(normB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs a raw payload string using Paystack's modern `Paystack-Signature` format:
 *   t=<unix_seconds>,v1=<key_id>:<hmac_sha512_hex(t + "." + rawBody, whsec)>
 */
export function signPaystackWebhook(
  rawBody: string,
  webhookSecret: string,
  options?: { timestampSeconds?: number; keyId?: string }
): string {
  const t = options?.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const keyId = options?.keyId ?? 'whk_test_primary';
  const digest = crypto
    .createHmac('sha512', webhookSecret)
    .update(`${t}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${t},v1=${keyId}:${digest}`;
}

/**
 * Signs a raw payload using Paystack's legacy `X-Paystack-Signature` header.
 */
export function signLegacyPaystackWebhook(rawBody: string, secretKey: string): string {
  return crypto.createHmac('sha512', secretKey).update(rawBody, 'utf8').digest('hex');
}

/**
 * Verifies an incoming Paystack webhook using the RAW unparsed body string.
 *
 * 1. Prefers `Paystack-Signature` (`t=<unix>,v1=<keyId>:<sig>`):
 *    - Rejects timestamps > 300s from `nowSeconds` (anti-replay window)
 *    - Accepts comma-separated rotating `whsec_` secrets
 *    - Compares every `v1` signature with `crypto.timingSafeEqual`
 * 2. Falls back to legacy `X-Paystack-Signature` (HMAC-SHA512 over rawBody with secret key)
 *    only when `Paystack-Signature` is absent.
 */
export function verifyPaystackSignature(params: {
  rawBody: string;
  paystackSignatureHeader?: string | null;
  legacySignatureHeader?: string | null;
  webhookSecrets?: string[];
  legacySecretKey?: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): SignatureVerifyResult {
  const {
    rawBody,
    paystackSignatureHeader,
    legacySignatureHeader,
    webhookSecrets = [],
    legacySecretKey,
    nowSeconds = Math.floor(Date.now() / 1000),
    maxSkewSeconds = MAX_WEBHOOK_SKEW_SECONDS,
  } = params;

  const activeSecrets = webhookSecrets.map((s) => s.trim()).filter(Boolean);

  if (paystackSignatureHeader && paystackSignatureHeader.trim().length > 0) {
    const parts = paystackSignatureHeader.split(',').map((p) => p.trim());
    let timestamp: number | null = null;
    const v1Signatures: string[] = [];

    for (const part of parts) {
      if (part.startsWith('t=')) {
        const parsed = Number(part.slice(2));
        if (Number.isInteger(parsed) && parsed > 0) {
          timestamp = parsed;
        }
      } else if (part.startsWith('v1=')) {
        const value = part.slice(3);
        const colonIdx = value.indexOf(':');
        const hex = colonIdx >= 0 ? value.slice(colonIdx + 1) : value;
        if (hex) v1Signatures.push(hex);
      }
    }

    if (timestamp === null) {
      return { valid: false, scheme: 'paystack-signature', reason: 'MISSING_OR_INVALID_TIMESTAMP' };
    }
    if (Math.abs(nowSeconds - timestamp) > maxSkewSeconds) {
      return {
        valid: false,
        scheme: 'paystack-signature',
        reason: 'STALE_TIMESTAMP',
        timestamp,
      };
    }
    if (v1Signatures.length === 0) {
      return { valid: false, scheme: 'paystack-signature', reason: 'MISSING_V1_SIGNATURE', timestamp };
    }
    if (activeSecrets.length === 0) {
      return { valid: false, scheme: 'paystack-signature', reason: 'NO_WEBHOOK_SECRET_CONFIGURED', timestamp };
    }

    const signedPayload = `${timestamp}.${rawBody}`;
    for (const secret of activeSecrets) {
      const expected = crypto.createHmac('sha512', secret).update(signedPayload, 'utf8').digest('hex');
      for (const candidate of v1Signatures) {
        if (timingSafeHexEqual(expected, candidate)) {
          return { valid: true, scheme: 'paystack-signature', timestamp };
        }
      }
    }

    return { valid: false, scheme: 'paystack-signature', reason: 'SIGNATURE_MISMATCH', timestamp };
  }

  if (legacySignatureHeader && legacySignatureHeader.trim().length > 0) {
    if (!legacySecretKey) {
      return { valid: false, scheme: 'x-paystack-signature', reason: 'NO_LEGACY_SECRET_CONFIGURED' };
    }
    const expected = crypto.createHmac('sha512', legacySecretKey).update(rawBody, 'utf8').digest('hex');
    if (timingSafeHexEqual(expected, legacySignatureHeader)) {
      return { valid: true, scheme: 'x-paystack-signature' };
    }
    return { valid: false, scheme: 'x-paystack-signature', reason: 'LEGACY_SIGNATURE_MISMATCH' };
  }

  return { valid: false, scheme: 'none', reason: 'MISSING_SIGNATURE_HEADER' };
}

export function computeWebhookDedupeKey(rawBody: string, eventType?: string, dataId?: string | number): string {
  if (eventType && dataId !== undefined && dataId !== null && String(dataId).length > 0) {
    const cleanEvent = eventType.replace(/[^a-zA-Z0-9_-]/g, '_');
    const cleanId = String(dataId).replace(/[^a-zA-Z0-9_-]/g, '_');
    return `${cleanEvent}_${cleanId}`.slice(0, 120);
  }
  const hash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex').slice(0, 32);
  return `raw_${hash}`;
}
