/**
 * All currency amounts in Naija Market are strictly integer kobo (1 NGN = 100 kobo).
 * Never perform floating-point accumulation for totals, splits, or commissions.
 */

export function assertIntegerKobo(value: number, label = 'amount'): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid integer kobo for ${label}: ${value}`);
  }
}

export function nairaToKobo(naira: number): number {
  if (!Number.isFinite(naira) || naira < 0) {
    throw new Error(`Invalid Naira amount: ${naira}`);
  }
  return Math.round(naira * 100);
}

export function koboToNaira(kobo: number): number {
  return kobo / 100;
}

export function formatNaira(kobo: number, options?: { showKobo?: boolean }): string {
  const safe = Number.isFinite(kobo) ? kobo : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const naira = abs / 100;
  const hasRemainder = abs % 100 !== 0;
  const showDecimals = options?.showKobo ?? hasRemainder;
  const formatted = naira.toLocaleString('en-NG', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  });
  return `${negative ? '-' : ''}₦${formatted}`;
}

export interface VendorSplitInput {
  vendorId: string;
  vendorName: string;
  subaccountCode?: string;
  subtotalKobo: number;
  deliveryKobo: number;
  commissionBps: number; // e.g. 1000 = 10.00%
}

export interface VendorSplitResult {
  vendorId: string;
  vendorName: string;
  subaccountCode?: string;
  subtotalKobo: number;
  deliveryKobo: number;
  grossKobo: number;
  commissionBps: number;
  commissionKobo: number;
  vendorShareKobo: number;
}

/**
 * Computes exact integer kobo split for a single vendor order.
 * Commission applies to item subtotal (basis points, rounded down to nearest kobo so
 * customer total === vendorShareKobo + commissionKobo always holds strictly).
 */
export function computeVendorSplit(input: VendorSplitInput): VendorSplitResult {
  assertIntegerKobo(input.subtotalKobo, 'subtotalKobo');
  assertIntegerKobo(input.deliveryKobo, 'deliveryKobo');
  if (!Number.isInteger(input.commissionBps) || input.commissionBps < 0 || input.commissionBps > 5000) {
    throw new Error(`Invalid commissionBps: ${input.commissionBps}`);
  }

  const grossKobo = input.subtotalKobo + input.deliveryKobo;
  const commissionKobo = Math.floor((input.subtotalKobo * input.commissionBps) / 10_000);
  const vendorShareKobo = grossKobo - commissionKobo;

  return {
    vendorId: input.vendorId,
    vendorName: input.vendorName,
    subaccountCode: input.subaccountCode,
    subtotalKobo: input.subtotalKobo,
    deliveryKobo: input.deliveryKobo,
    grossKobo,
    commissionBps: input.commissionBps,
    commissionKobo,
    vendorShareKobo,
  };
}

export interface OrderSplitSummary {
  subtotalKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  platformCommissionKobo: number;
  totalVendorSharesKobo: number;
  vendors: VendorSplitResult[];
}

export function computeOrderSplit(inputs: VendorSplitInput[]): OrderSplitSummary {
  const vendors = inputs.map(computeVendorSplit);
  const subtotalKobo = vendors.reduce((acc, v) => acc + v.subtotalKobo, 0);
  const deliveryKobo = vendors.reduce((acc, v) => acc + v.deliveryKobo, 0);
  const totalKobo = subtotalKobo + deliveryKobo;
  const platformCommissionKobo = vendors.reduce((acc, v) => acc + v.commissionKobo, 0);
  const totalVendorSharesKobo = vendors.reduce((acc, v) => acc + v.vendorShareKobo, 0);

  if (totalVendorSharesKobo + platformCommissionKobo !== totalKobo) {
    throw new Error('Split reconciliation invariant violated');
  }

  return {
    subtotalKobo,
    deliveryKobo,
    totalKobo,
    platformCommissionKobo,
    totalVendorSharesKobo,
    vendors,
  };
}

export interface PaystackDynamicSplitPayload {
  name: string;
  type: 'flat';
  currency: 'NGN';
  subaccounts: Array<{ subaccount: string; share: number }>;
  bearer_type: 'account';
}

/**
 * Builds Paystack's official dynamic flat split payload in integer kobo.
 * Platform bears Paystack fees from its commission share (bearer_type: 'account').
 */
export function buildPaystackDynamicSplit(
  orderNumber: string,
  summary: OrderSplitSummary
): PaystackDynamicSplitPayload | null {
  const eligible = summary.vendors.filter(
    (v) => v.subaccountCode && v.subaccountCode.startsWith('ACCT_') && v.vendorShareKobo > 0
  );
  if (eligible.length === 0) return null;

  const sharesSum = eligible.reduce((acc, v) => acc + v.vendorShareKobo, 0);
  if (sharesSum > summary.totalKobo) {
    throw new Error('Paystack dynamic split shares exceed total order amount');
  }

  return {
    name: `Naija Market ${orderNumber}`,
    type: 'flat',
    currency: 'NGN',
    subaccounts: eligible.map((v) => ({
      subaccount: v.subaccountCode!,
      share: v.vendorShareKobo,
    })),
    bearer_type: 'account',
  };
}

export function formatLagosDateTime(input: number | Date | string | { toMillis?: () => number } | null | undefined): string {
  if (!input) return '—';
  let ms: number;
  if (typeof input === 'number') {
    ms = input;
  } else if (typeof input === 'string') {
    ms = Date.parse(input);
  } else if (input instanceof Date) {
    ms = input.getTime();
  } else if (typeof input === 'object' && typeof input.toMillis === 'function') {
    ms = input.toMillis();
  } else {
    return '—';
  }
  if (!Number.isFinite(ms)) return '—';

  return new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function formatCommissionRate(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
