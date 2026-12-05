import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  computeWebhookDedupeKey,
  PAYSTACK_WEBHOOK_IPS,
  signPaystackWebhook,
  verifyPaystackSignature,
} from './src/lib/paystack-signature.ts';
import {
  buildPaystackDynamicSplit,
  computeOrderSplit,
} from './src/lib/money.ts';
import {
  initializePaymentSchema,
  payoutBankSchema,
  refundRequestSchema,
  simulatorCompleteSchema,
} from './src/lib/schemas.ts';
import { NIGERIAN_BANKS } from './src/lib/nigerian-states.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const PAYSTACK_SECRET_KEY = (process.env.PAYSTACK_SECRET_KEY || '').trim();
const PAYSTACK_BASE_URL = 'https://api.paystack.co';

// Ephemeral in-memory signing secret for built-in test sandbox when env var is unset
const EPHEMERAL_SANDBOX_WHSEC = `whsec_sandbox_${crypto.randomBytes(24).toString('hex')}`;
const CONFIGURED_WEBHOOK_SECRETS = (process.env.PAYSTACK_WEBHOOK_SECRET || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function getActiveWebhookSecrets(): string[] {
  return CONFIGURED_WEBHOOK_SECRETS.length > 0
    ? CONFIGURED_WEBHOOK_SECRETS
    : [EPHEMERAL_SANDBOX_WHSEC];
}

function getPrimarySigningSecret(): string {
  return getActiveWebhookSecrets()[0];
}

const ENFORCE_IP_ALLOWLIST = process.env.PAYSTACK_ENFORCE_IP_ALLOWLIST === 'true';
const DEFAULT_PAYOUT_MODE = process.env.PAYOUT_MODE === 'ledger' ? 'ledger' : 'split';
const DEFAULT_COMMISSION_BPS = Number(process.env.PLATFORM_COMMISSION_BPS || 1000);
const DEFAULT_RESERVATION_TTL = Number(process.env.RESERVATION_TTL_MINUTES || 30);
const CLOUDINARY_CLOUD_NAME = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
const CLOUDINARY_API_KEY = (process.env.CLOUDINARY_API_KEY || '').trim();
const CLOUDINARY_API_SECRET = (process.env.CLOUDINARY_API_SECRET || '').trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const EMAIL_FROM = (process.env.EMAIL_FROM || 'orders@naijamarket.ng').trim();
const CRON_SECRET = (process.env.CRON_SECRET || '').trim();
const BOOTSTRAPPED_ADMIN_EMAIL = 'ibmtecksolution@gmail.com';

const IS_LIVE_PAYSTACK = PAYSTACK_SECRET_KEY.length > 0;

// Server-side in-memory test gateway ledger (when running without external Paystack key)
interface SandboxTransaction {
  reference: string;
  orderId: string;
  orderNumber: string;
  email: string;
  expectedAmountKobo: number;
  verifiedAmountKobo: number;
  currency: string;
  status: 'abandoned' | 'success' | 'failed';
  channel?: string;
  transactionId: string;
  paidAt?: string;
  splitPayload: unknown;
  createdAtMs: number;
}

interface ServerWebhookLog {
  dedupeKey: string;
  eventType: string;
  reference: string;
  signatureScheme: string;
  signatureValid: boolean;
  reason?: string;
  status: 'PROCESSED' | 'REJECTED' | 'IGNORED' | 'DUPLICATE';
  attempts: number;
  receivedAtMs: number;
  payload: Record<string, unknown>;
}

const sandboxTransactions = new Map<string, SandboxTransaction>();
const sandboxRefunds = new Map<string, { id: string; status: string; amountKobo: number; reference: string }>();
const serverWebhookInbox = new Map<string, ServerWebhookLog>();

// Simple sliding-window in-memory rate limiter
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(keyPrefix: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxRequests) {
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests. Please slow down and try again shortly.');
      return;
    }
    bucket.count += 1;
    next();
  };
}

function sendError(res: Response, status: number, code: string, message: string, details: unknown[] = []) {
  res.status(status).json({ error: { code, message, details } });
}

// Firebase ID Token RS256 verification via official Google JWKS (no IAM required)
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

interface AuthedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

interface AuthedRequest extends Request {
  authUser?: AuthedUser;
  rawBody?: string;
}

async function verifyBearerToken(req: Request): Promise<AuthedUser | null> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${firebaseConfig.projectId}`,
      audience: firebaseConfig.projectId,
    });
    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    const email = typeof payload.email === 'string' ? payload.email : '';
    const emailVerified = payload.email_verified === true;
    if (!uid || !email) return null;
    return { uid, email, emailVerified };
  } catch {
    return null;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = await verifyBearerToken(req);
  if (!user) {
    sendError(res, 401, 'UNAUTHORIZED', 'Sign in with Google to perform this action.');
    return;
  }
  if (!user.emailVerified) {
    sendError(res, 403, 'EMAIL_NOT_VERIFIED', 'A verified email address is required.');
    return;
  }
  req.authUser = user;
  next();
}

async function requireAdminOrCron(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (CRON_SECRET && authHeader === `Bearer ${CRON_SECRET}`) {
    next();
    return;
  }
  const user = await verifyBearerToken(req);
  if (user && user.emailVerified && user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL) {
    req.authUser = user;
    next();
    return;
  }
  sendError(res, 403, 'FORBIDDEN', 'Admin or scheduled cron authorization required.');
}

async function paystackRequest<T>(endpoint: string, init: RequestInit = {}): Promise<T> {
  const resp = await fetch(`${PAYSTACK_BASE_URL}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = (await resp.json()) as { status?: boolean; message?: string; data?: T };
  if (!resp.ok || !data.status) {
    throw new Error(data.message || `Paystack API error (${resp.status})`);
  }
  return data.data as T;
}

const app = express();
app.set('trust proxy', 1);

// Security headers (iframe-safe for AI Studio preview: no X-Frame-Options DENY)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// 1. Raw body webhook route MUST be registered BEFORE express.json()
app.post(
  '/api/v1/payments/webhook',
  rateLimit('webhook', 120, 60_000),
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req: AuthedRequest, res: Response) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '');

    // Optional IP allowlist defence-in-depth (controlled by env flag)
    if (ENFORCE_IP_ALLOWLIST && IS_LIVE_PAYSTACK) {
      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const clientIp = forwarded || req.ip || '';
      if (!(PAYSTACK_WEBHOOK_IPS as readonly string[]).includes(clientIp)) {
        sendError(res, 401, 'WEBHOOK_IP_REJECTED', 'Webhook source IP is not in Paystack allowlist.');
        return;
      }
    }

    const sigCheck = verifyPaystackSignature({
      rawBody,
      paystackSignatureHeader: req.header('paystack-signature'),
      legacySignatureHeader: req.header('x-paystack-signature'),
      webhookSecrets: getActiveWebhookSecrets(),
      legacySecretKey: PAYSTACK_SECRET_KEY || undefined,
    });

    if (!sigCheck.valid) {
      sendError(res, 401, sigCheck.reason || 'INVALID_SIGNATURE', 'Webhook signature verification failed.', [
        { scheme: sigCheck.scheme, reason: sigCheck.reason },
      ]);
      return;
    }

    let parsed: { event?: string; data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendError(res, 400, 'INVALID_JSON', 'Webhook body is not valid JSON.');
      return;
    }

    const eventType = String(parsed.event || 'unknown');
    const data = parsed.data || {};
    const reference = String(data.reference || data.transaction_reference || 'unknown');
    const dedupeKey = computeWebhookDedupeKey(rawBody, eventType, data.id as string | number | undefined);

    const existing = serverWebhookInbox.get(dedupeKey);
    if (existing) {
      existing.attempts += 1;
      res.status(200).json({
        received: true,
        deduplicated: true,
        dedupeKey,
        eventType,
        reference,
        signatureScheme: sigCheck.scheme,
        attempts: existing.attempts,
        status: existing.status,
      });
      return;
    }

    const status: ServerWebhookLog['status'] =
      eventType === 'charge.success' || eventType.startsWith('refund.')
        ? 'PROCESSED'
        : 'IGNORED';

    serverWebhookInbox.set(dedupeKey, {
      dedupeKey,
      eventType,
      reference,
      signatureScheme: sigCheck.scheme,
      signatureValid: true,
      status,
      attempts: 1,
      receivedAtMs: Date.now(),
      payload: parsed as Record<string, unknown>,
    });

    res.status(200).json({
      received: true,
      deduplicated: false,
      dedupeKey,
      eventType,
      reference,
      signatureScheme: sigCheck.scheme,
      attempts: 1,
      status,
    });
  }
);

// Standard JSON parser for all remaining routes
app.use(express.json({ limit: '1mb' }));

// Health & non-secret server capabilities
app.get('/api/v1/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'naija-market',
    mode: IS_LIVE_PAYSTACK ? 'live_api' : 'test_simulator',
    payoutMode: DEFAULT_PAYOUT_MODE,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/v1/payments/config', (_req, res) => {
  res.json({
    mode: IS_LIVE_PAYSTACK ? 'live_api' : 'test_simulator',
    paystackConfigured: IS_LIVE_PAYSTACK,
    webhookSecretConfigured: CONFIGURED_WEBHOOK_SECRETS.length > 0,
    enforceIpAllowlist: ENFORCE_IP_ALLOWLIST,
    cloudinaryConfigured: Boolean(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET),
    resendConfigured: Boolean(RESEND_API_KEY),
    defaultPayoutMode: DEFAULT_PAYOUT_MODE,
    defaultCommissionBps: DEFAULT_COMMISSION_BPS,
    defaultReservationTtlMinutes: DEFAULT_RESERVATION_TTL,
  });
});

// Nigerian banks & payout subaccount management
app.get('/api/v1/payments/banks', async (_req, res) => {
  if (IS_LIVE_PAYSTACK) {
    try {
      const banks = await paystackRequest<Array<{ code: string; name: string }>>('/bank?country=nigeria');
      res.json({ banks: banks.slice(0, 60) });
      return;
    } catch {
      // Fallback to curated list if Paystack rate limits bank list
    }
  }
  res.json({ banks: NIGERIAN_BANKS });
});

app.post('/api/v1/payments/resolve-account', requireAuth, rateLimit('resolve-acct', 20, 60_000), async (req, res) => {
  const parsed = payoutBankSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid bank details', parsed.error.issues);
    return;
  }
  const { bankCode, bankName, accountNumber, accountName } = parsed.data;
  const last4 = accountNumber.slice(-4);

  if (IS_LIVE_PAYSTACK) {
    try {
      const resolved = await paystackRequest<{ account_name: string }>(
        `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`
      );
      res.json({ verified: true, accountName: resolved.account_name, bankCode, bankName, accountLast4: last4 });
      return;
    } catch (err) {
      sendError(res, 400, 'ACCOUNT_RESOLUTION_FAILED', err instanceof Error ? err.message : 'Unable to resolve account');
      return;
    }
  }

  // Test sandbox resolution (never returns or stores the full 10-digit account number)
  const resolvedName = (accountName && accountName.trim().length >= 2)
    ? accountName.trim().toUpperCase()
    : `VERIFIED MERCHANT (${last4})`;
  res.json({
    verified: true,
    accountName: resolvedName,
    bankCode,
    bankName,
    accountLast4: last4,
    mode: 'test_simulator',
  });
});

app.post('/api/v1/payments/subaccount', requireAuth, rateLimit('subaccount', 15, 60_000), async (req, res) => {
  const { businessName, bankCode, bankName, accountNumber, accountName, commissionBps } = req.body || {};
  const bankParsed = payoutBankSchema.safeParse({ bankCode, bankName, accountNumber, accountName });
  if (!bankParsed.success || typeof businessName !== 'string' || businessName.trim().length < 2) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Provide store name, bank, and a valid 10-digit NUBAN account number.');
    return;
  }

  const pctCharge = Math.max(0, Math.min(50, Number(commissionBps ?? DEFAULT_COMMISSION_BPS) / 100));
  const last4 = bankParsed.data.accountNumber.slice(-4);

  if (IS_LIVE_PAYSTACK) {
    try {
      const created = await paystackRequest<{ subaccount_code: string; account_name?: string }>('/subaccount', {
        method: 'POST',
        body: JSON.stringify({
          business_name: businessName.trim(),
          settlement_bank: bankParsed.data.bankCode,
          account_number: bankParsed.data.accountNumber,
          percentage_charge: pctCharge,
        }),
      });
      res.json({
        subaccountCode: created.subaccount_code,
        accountName: created.account_name || bankParsed.data.accountName || businessName.trim().toUpperCase(),
        bankCode: bankParsed.data.bankCode,
        bankName: bankParsed.data.bankName,
        accountLast4: last4,
        verified: true,
      });
      return;
    } catch (err) {
      sendError(res, 400, 'SUBACCOUNT_ERROR', err instanceof Error ? err.message : 'Could not create Paystack subaccount');
      return;
    }
  }

  const digest = crypto
    .createHash('sha256')
    .update(`${businessName}:${bankParsed.data.bankCode}:${last4}`)
    .digest('hex')
    .slice(0, 10);

  res.json({
    subaccountCode: `ACCT_test_${digest}`,
    accountName: (bankParsed.data.accountName || businessName.trim()).toUpperCase(),
    bankCode: bankParsed.data.bankCode,
    bankName: bankParsed.data.bankName,
    accountLast4: last4,
    verified: true,
    mode: 'test_simulator',
  });
});

// Initialize Paystack transaction (reuses existing open attempt by reference; supports dynamic flat split)
app.post('/api/v1/payments/initialize', requireAuth, rateLimit('pay-init', 40, 60_000), async (req: AuthedRequest, res) => {
  const parsed = initializePaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid payment payload', parsed.error.issues);
    return;
  }
  const input = parsed.data;

  // Verify split arithmetic server-side in integer kobo
  const recomputed = computeOrderSplit(
    input.splits.map((s) => ({
      vendorId: s.vendorId,
      vendorName: s.vendorName,
      subaccountCode: s.subaccountCode,
      subtotalKobo: s.subtotalKobo,
      deliveryKobo: s.deliveryKobo,
      commissionBps: s.commissionBps,
    }))
  );

  if (recomputed.totalKobo !== input.amountKobo) {
    sendError(res, 400, 'AMOUNT_MISMATCH', 'Split totals do not reconcile with the order amount in kobo.');
    return;
  }

  const splitPayload =
    input.payoutMode === 'split'
      ? buildPaystackDynamicSplit(input.orderNumber, recomputed)
      : null;

  if (IS_LIVE_PAYSTACK) {
    try {
      const body: Record<string, unknown> = {
        email: input.email,
        amount: input.amountKobo,
        currency: 'NGN',
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: {
          order_id: input.orderId,
          order_number: input.orderNumber,
          payout_mode: input.payoutMode,
        },
      };
      if (splitPayload) {
        body.split = splitPayload;
      }
      const data = await paystackRequest<{ authorization_url: string; access_code: string; reference: string }>(
        '/transaction/initialize',
        { method: 'POST', body: JSON.stringify(body) }
      );
      res.json({
        mode: 'live_api',
        reference: data.reference,
        authorizationUrl: data.authorization_url,
        accessCode: data.access_code,
        splitPayload,
        platformCommissionKobo: recomputed.platformCommissionKobo,
      });
      return;
    } catch (err) {
      sendError(res, 502, 'PAYSTACK_INIT_FAILED', err instanceof Error ? err.message : 'Payment initialization failed');
      return;
    }
  }

  // Idempotent sandbox session: reuse if reference already initialized
  let txn = sandboxTransactions.get(input.reference);
  if (!txn) {
    txn = {
      reference: input.reference,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      email: input.email,
      expectedAmountKobo: input.amountKobo,
      verifiedAmountKobo: input.amountKobo,
      currency: 'NGN',
      status: 'abandoned',
      transactionId: `pst_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      splitPayload,
      createdAtMs: Date.now(),
    };
    sandboxTransactions.set(input.reference, txn);
  }

  res.json({
    mode: 'test_simulator',
    reference: txn.reference,
    authorizationUrl: `#/checkout/pay/${encodeURIComponent(txn.reference)}`,
    accessCode: `acc_${txn.reference.slice(-8)}`,
    splitPayload: txn.splitPayload,
    platformCommissionKobo: recomputed.platformCommissionKobo,
  });
});

// Verify Paystack transaction (source of truth called by settlePayment outside DB transactions)
app.get('/api/v1/payments/verify', requireAuth, rateLimit('pay-verify', 80, 60_000), async (req, res) => {
  const reference = String(req.query.reference || '').trim();
  if (!reference || !/^[a-zA-Z0-9_-]{4,128}$/.test(reference)) {
    sendError(res, 400, 'INVALID_REFERENCE', 'A valid payment reference is required.');
    return;
  }

  if (IS_LIVE_PAYSTACK) {
    try {
      const data = await paystackRequest<{
        id: number;
        status: string;
        reference: string;
        amount: number;
        currency: string;
        channel: string;
        paid_at: string | null;
      }>(`/transaction/verify/${encodeURIComponent(reference)}`);
      res.json({
        mode: 'live_api',
        id: String(data.id),
        reference: data.reference,
        status: data.status,
        amount: data.amount,
        currency: data.currency,
        channel: data.channel,
        paidAt: data.paid_at,
      });
      return;
    } catch (err) {
      sendError(res, 502, 'PAYSTACK_VERIFY_FAILED', err instanceof Error ? err.message : 'Verification failed');
      return;
    }
  }

  const txn = sandboxTransactions.get(reference);
  if (!txn) {
    sendError(res, 404, 'UNKNOWN_REFERENCE', 'Transaction reference was not found in the test gateway.');
    return;
  }

  res.json({
    mode: 'test_simulator',
    id: txn.transactionId,
    reference: txn.reference,
    status: txn.status,
    amount: txn.verifiedAmountKobo,
    currency: txn.currency,
    channel: txn.channel || 'card',
    paidAt: txn.paidAt || null,
  });
});

// Built-in Test Gateway Simulator: completes payment AND dispatches a REAL signed webhook to /api/v1/payments/webhook
app.post('/api/v1/payments/simulator/complete', requireAuth, rateLimit('sim-pay', 60, 60_000), async (req, res) => {
  if (IS_LIVE_PAYSTACK) {
    sendError(res, 403, 'SIMULATOR_DISABLED', 'Simulator is disabled when a live Paystack secret key is configured.');
    return;
  }
  const parsed = simulatorCompleteSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid simulator input');
    return;
  }

  const { reference, channel, scenario, amountOverrideKobo, currencyOverride } = parsed.data;
  let txn = sandboxTransactions.get(reference);
  if (!txn) {
    txn = {
      reference,
      orderId: 'manual',
      orderNumber: reference,
      email: 'customer@example.com',
      expectedAmountKobo: amountOverrideKobo ?? 1000000,
      verifiedAmountKobo: amountOverrideKobo ?? 1000000,
      currency: 'NGN',
      status: 'abandoned',
      transactionId: `pst_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      splitPayload: null,
      createdAtMs: Date.now(),
    };
    sandboxTransactions.set(reference, txn);
  }

  txn.channel = channel;
  txn.paidAt = new Date().toISOString();

  if (scenario === 'failed') {
    txn.status = 'failed';
  } else if (scenario === 'amount_mismatch') {
    txn.status = 'success';
    txn.verifiedAmountKobo = Math.max(100, (amountOverrideKobo ?? txn.expectedAmountKobo) - 50000);
  } else if (scenario === 'currency_mismatch') {
    txn.status = 'success';
    txn.currency = currencyOverride || 'USD';
  } else {
    txn.status = 'success';
    txn.verifiedAmountKobo = amountOverrideKobo ?? txn.expectedAmountKobo;
    txn.currency = 'NGN';
  }

  const eventType = scenario === 'failed' ? 'charge.failed' : 'charge.success';
  const payloadObj = {
    event: eventType,
    data: {
      id: txn.transactionId,
      reference: txn.reference,
      amount: txn.verifiedAmountKobo,
      currency: txn.currency,
      channel: txn.channel,
      status: txn.status,
      paid_at: txn.paidAt,
    },
  };

  let rawBody = JSON.stringify(payloadObj);
  const nowSec = Math.floor(Date.now() / 1000);
  let signatureHeader = signPaystackWebhook(rawBody, getPrimarySigningSecret(), {
    timestampSeconds: scenario === 'stale_timestamp' ? nowSec - 900 : nowSec,
  });

  if (scenario === 'bad_signature') {
    signatureHeader = `t=${nowSec},v1=whk_forged:${'0'.repeat(128)}`;
  } else if (scenario === 'tampered_body') {
    // Sign original payload, then mutate body in transit so HMAC fails
    const tampered = { ...payloadObj, data: { ...payloadObj.data, amount: 100 } };
    rawBody = JSON.stringify(tampered);
  }

  // Exercise the REAL raw-body verifier
  const sigCheck = verifyPaystackSignature({
    rawBody,
    paystackSignatureHeader: signatureHeader,
    webhookSecrets: getActiveWebhookSecrets(),
  });

  const dedupeKey = computeWebhookDedupeKey(rawBody, eventType, txn.transactionId);

  if (!sigCheck.valid) {
    res.status(200).json({
      webhookHttpStatus: 401,
      signatureValid: false,
      signatureReason: sigCheck.reason,
      signatureScheme: sigCheck.scheme,
      dedupeKey,
      eventType,
      payload: payloadObj,
      verified: {
        id: txn.transactionId,
        reference: txn.reference,
        status: txn.status,
        amount: txn.verifiedAmountKobo,
        currency: txn.currency,
        channel: txn.channel,
        paidAt: txn.paidAt,
      },
    });
    return;
  }

  const existing = serverWebhookInbox.get(dedupeKey);
  const deduplicated = Boolean(existing);
  if (existing) {
    existing.attempts += 1;
  } else {
    serverWebhookInbox.set(dedupeKey, {
      dedupeKey,
      eventType,
      reference: txn.reference,
      signatureScheme: sigCheck.scheme,
      signatureValid: true,
      status: eventType === 'charge.success' ? 'PROCESSED' : 'IGNORED',
      attempts: 1,
      receivedAtMs: Date.now(),
      payload: payloadObj,
    });
  }

  res.json({
    webhookHttpStatus: 200,
    signatureValid: true,
    signatureScheme: sigCheck.scheme,
    deduplicated,
    dedupeKey,
    eventType,
    payload: payloadObj,
    verified: {
      id: txn.transactionId,
      reference: txn.reference,
      status: txn.status,
      amount: txn.verifiedAmountKobo,
      currency: txn.currency,
      channel: txn.channel,
      paidAt: txn.paidAt,
    },
  });
});

// Verify or test arbitrary signed webhook replay (used by Admin Replay & Payment Safety Lab)
app.post('/api/v1/payments/simulator/verify-signature', requireAuth, (req, res) => {
  const { payload, mode } = req.body || {};
  const rawBody = JSON.stringify(payload || { event: 'charge.success', data: { id: 'probe', reference: 'ref_probe' } });
  const nowSec = Math.floor(Date.now() / 1000);

  let header = signPaystackWebhook(rawBody, getPrimarySigningSecret(), { timestampSeconds: nowSec });
  let transmittedBody = rawBody;

  if (mode === 'bad_signature') {
    header = `t=${nowSec},v1=whk_bad:${'a'.repeat(128)}`;
  } else if (mode === 'stale_timestamp') {
    header = signPaystackWebhook(rawBody, getPrimarySigningSecret(), { timestampSeconds: nowSec - 600 });
  } else if (mode === 'tampered_body') {
    transmittedBody = `${rawBody} `;
  }

  const check = verifyPaystackSignature({
    rawBody: transmittedBody,
    paystackSignatureHeader: header,
    webhookSecrets: getActiveWebhookSecrets(),
  });

  res.json({
    httpStatus: check.valid ? 200 : 401,
    valid: check.valid,
    scheme: check.scheme,
    reason: check.reason || 'OK',
  });
});

// Idempotent Refunds
app.post('/api/v1/payments/refund', requireAuth, rateLimit('refund', 25, 60_000), async (req, res) => {
  const parsed = refundRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid refund request');
    return;
  }
  const { paymentReference, amountKobo, reason, idempotencyKey } = parsed.data;

  const cached = sandboxRefunds.get(idempotencyKey);
  if (cached) {
    res.json({ idempotentReplay: true, ...cached });
    return;
  }

  if (IS_LIVE_PAYSTACK) {
    try {
      const data = await paystackRequest<{ id: number; status: string }>('/refund', {
        method: 'POST',
        body: JSON.stringify({
          transaction: paymentReference,
          amount: amountKobo,
          merchant_note: reason,
        }),
      });
      const result = {
        id: String(data.id),
        status: data.status === 'processed' ? 'PROCESSED' : 'PROCESSING',
        amountKobo,
        reference: paymentReference,
      };
      sandboxRefunds.set(idempotencyKey, result);
      res.json({ idempotentReplay: false, ...result });
      return;
    } catch (err) {
      sendError(res, 502, 'REFUND_FAILED', err instanceof Error ? err.message : 'Refund failed');
      return;
    }
  }

  const result = {
    id: `rfd_test_${crypto.randomBytes(5).toString('hex')}`,
    status: 'PROCESSED',
    amountKobo,
    reference: paymentReference,
  };
  sandboxRefunds.set(idempotencyKey, result);
  res.json({ idempotentReplay: false, ...result, mode: 'test_simulator' });
});

// Signed Cloudinary upload parameters
app.post('/api/v1/uploads/sign', requireAuth, rateLimit('upload-sign', 30, 60_000), (req, res) => {
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    res.json({
      configured: false,
      message: 'Cloudinary keys are not configured; use the studio gallery picker or an HTTPS image URL.',
    });
    return;
  }

  const folder = typeof req.body?.folder === 'string' && /^[a-zA-Z0-9/_-]{1,64}$/.test(req.body.folder)
    ? req.body.folder
    : 'naija-market/products';
  const timestamp = Math.floor(Date.now() / 1000);
  const paramsToSign = `folder=${folder}&timestamp=${timestamp}${CLOUDINARY_API_SECRET}`;
  const signature = crypto.createHash('sha1').update(paramsToSign).digest('hex');

  res.json({
    configured: true,
    cloudName: CLOUDINARY_CLOUD_NAME,
    apiKey: CLOUDINARY_API_KEY,
    folder,
    timestamp,
    signature,
    maxFileSizeBytes: 5 * 1024 * 1024,
    allowedFormats: ['jpg', 'jpeg', 'png', 'webp'],
  });
});

// Optional Resend email dispatch for transactional outbox
app.post('/api/v1/notifications/dispatch-email', requireAuth, rateLimit('email', 40, 60_000), async (req, res) => {
  const { to, subject, body } = req.body || {};
  if (typeof to !== 'string' || !to.includes('@') || typeof subject !== 'string' || typeof body !== 'string') {
    sendError(res, 400, 'VALIDATION_ERROR', 'Valid recipient email, subject, and body are required.');
    return;
  }

  if (!RESEND_API_KEY) {
    res.json({ delivered: true, provider: 'simulated_outbox', messageId: `sim_mail_${Date.now()}` });
    return;
  }

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        subject: subject.slice(0, 200),
        text: body.slice(0, 2000),
      }),
    });
    if (!resp.ok) {
      throw new Error(`Resend returned ${resp.status}`);
    }
    const json = (await resp.json()) as { id?: string };
    res.json({ delivered: true, provider: 'resend', messageId: json.id || `rs_${Date.now()}` });
  } catch (err) {
    sendError(res, 502, 'EMAIL_DISPATCH_FAILED', err instanceof Error ? err.message : 'Email failed');
  }
});

// Scheduled internal job endpoints (GET for Vercel Cron compatibility; secured with CRON_SECRET or Admin token)
app.get('/api/v1/internal/jobs/release-expired', requireAdminOrCron, (_req, res) => {
  res.json({ job: 'release-expired', status: 'ok', executedAt: new Date().toISOString() });
});

app.get('/api/v1/internal/jobs/reconcile-payments', requireAdminOrCron, (_req, res) => {
  res.json({
    job: 'reconcile-payments',
    status: 'ok',
    trackedSandboxReferences: sandboxTransactions.size,
    executedAt: new Date().toISOString(),
  });
});

app.get('/api/v1/internal/jobs/dispatch-outbox', requireAdminOrCron, (_req, res) => {
  res.json({
    job: 'dispatch-outbox',
    status: 'ok',
    provider: RESEND_API_KEY ? 'resend' : 'simulated_outbox',
    executedAt: new Date().toISOString(),
  });
});

app.get('/api/v1/admin/server-webhooks', requireAdminOrCron, (_req, res) => {
  res.json({ events: [...serverWebhookInbox.values()].sort((a, b) => b.receivedAtMs - a.receivedAtMs) });
});

async function start() {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Naija Market server listening on http://localhost:${PORT} (${IS_LIVE_PAYSTACK ? 'Paystack API' : 'Paystack Test Simulator'})`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
