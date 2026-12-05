import { auth } from '../lib/firebase.ts';
import type { ServerConfigInfo } from '../lib/types.ts';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const user = auth.currentUser;
  if (user) {
    const token = await user.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export class ApiError extends Error {
  code: string;
  status: number;
  details: unknown[];

  constructor(status: number, code: string, message: string, details: unknown[] = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await getAuthHeaders();
  const resp = await fetch(path, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {}),
    },
  });
  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(resp.status, 'INVALID_RESPONSE', 'Unexpected server response.');
  }
  if (!resp.ok) {
    const errObj = (json.error || {}) as { code?: string; message?: string; details?: unknown[] };
    throw new ApiError(
      resp.status,
      errObj.code || 'API_ERROR',
      errObj.message || `Request failed (${resp.status})`,
      errObj.details || []
    );
  }
  return json as T;
}

export const apiClient = {
  getConfig: () => apiFetch<ServerConfigInfo>('/api/v1/payments/config'),

  getBanks: () => apiFetch<{ banks: Array<{ code: string; name: string }> }>('/api/v1/payments/banks'),

  resolveBankAccount: (body: { bankCode: string; bankName: string; accountNumber: string; accountName?: string }) =>
    apiFetch<{ verified: boolean; accountName: string; bankCode: string; bankName: string; accountLast4: string }>(
      '/api/v1/payments/resolve-account',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  createSubaccount: (body: {
    businessName: string;
    bankCode: string;
    bankName: string;
    accountNumber: string;
    accountName?: string;
    commissionBps: number;
  }) =>
    apiFetch<{
      subaccountCode: string;
      accountName: string;
      bankCode: string;
      bankName: string;
      accountLast4: string;
      verified: boolean;
    }>('/api/v1/payments/subaccount', { method: 'POST', body: JSON.stringify(body) }),

  initializePayment: (body: {
    orderId: string;
    orderNumber: string;
    reference: string;
    email: string;
    amountKobo: number;
    currency: 'NGN';
    payoutMode: 'split' | 'ledger';
    callbackUrl?: string;
    splits: Array<{
      vendorId: string;
      vendorName: string;
      subaccountCode?: string;
      subtotalKobo: number;
      deliveryKobo: number;
      commissionBps: number;
      vendorShareKobo: number;
      commissionKobo: number;
    }>;
  }) =>
    apiFetch<{
      mode: 'live_api' | 'test_simulator';
      reference: string;
      authorizationUrl: string;
      accessCode: string;
      splitPayload: unknown;
      platformCommissionKobo: number;
    }>('/api/v1/payments/initialize', { method: 'POST', body: JSON.stringify(body) }),

  verifyPayment: (reference: string) =>
    apiFetch<{
      mode: 'live_api' | 'test_simulator';
      id: string;
      reference: string;
      status: string;
      amount: number;
      currency: string;
      channel: string;
      paidAt: string | null;
    }>(`/api/v1/payments/verify?reference=${encodeURIComponent(reference)}`),

  completeSimulatedPayment: (body: {
    reference: string;
    channel: 'card' | 'bank_transfer' | 'ussd';
    scenario:
      | 'normal'
      | 'amount_mismatch'
      | 'currency_mismatch'
      | 'failed'
      | 'bad_signature'
      | 'stale_timestamp'
      | 'tampered_body';
    amountOverrideKobo?: number;
    currencyOverride?: string;
  }) =>
    apiFetch<{
      webhookHttpStatus: number;
      signatureValid: boolean;
      signatureReason?: string;
      signatureScheme: string;
      deduplicated?: boolean;
      dedupeKey: string;
      eventType: string;
      payload: Record<string, unknown>;
      verified: {
        id: string;
        reference: string;
        status: string;
        amount: number;
        currency: string;
        channel: string;
        paidAt: string;
      };
    }>('/api/v1/payments/simulator/complete', { method: 'POST', body: JSON.stringify(body) }),

  probeWebhookSignature: (mode: 'valid' | 'bad_signature' | 'stale_timestamp' | 'tampered_body', payload?: Record<string, unknown>) =>
    apiFetch<{ httpStatus: number; valid: boolean; scheme: string; reason: string }>(
      '/api/v1/payments/simulator/verify-signature',
      { method: 'POST', body: JSON.stringify({ mode, payload }) }
    ),

  requestRefund: (body: {
    paymentReference: string;
    amountKobo: number;
    reason: string;
    idempotencyKey: string;
  }) =>
    apiFetch<{ idempotentReplay: boolean; id: string; status: string; amountKobo: number; reference: string }>(
      '/api/v1/payments/refund',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  signCloudinaryUpload: (folder = 'naija-market/products') =>
    apiFetch<{
      configured: boolean;
      message?: string;
      cloudName?: string;
      apiKey?: string;
      folder?: string;
      timestamp?: number;
      signature?: string;
      maxFileSizeBytes?: number;
    }>('/api/v1/uploads/sign', { method: 'POST', body: JSON.stringify({ folder }) }),

  dispatchEmail: (body: { to: string; subject: string; body: string }) =>
    apiFetch<{ delivered: boolean; provider: string; messageId: string }>(
      '/api/v1/notifications/dispatch-email',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  pingJob: (job: 'release-expired' | 'reconcile-payments' | 'dispatch-outbox') =>
    apiFetch<{ job: string; status: string; executedAt: string }>(`/api/v1/internal/jobs/${job}`),
};
