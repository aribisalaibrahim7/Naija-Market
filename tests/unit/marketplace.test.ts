import { describe, expect, it } from 'vitest';
import {
  buildPaystackDynamicSplit,
  computeOrderSplit,
  computeVendorSplit,
  formatNaira,
  nairaToKobo,
} from '../../src/lib/money.ts';
import {
  canTransitionOrder,
  canTransitionVendorOrder,
  deriveParentOrderStatus,
} from '../../src/lib/state-machines.ts';
import {
  NIGERIAN_STATES,
  isValidNigerianPhone,
  normalizeNigerianPhone,
} from '../../src/lib/nigerian-states.ts';
import {
  PAYSTACK_WEBHOOK_IPS,
  computeWebhookDedupeKey,
  signLegacyPaystackWebhook,
  signPaystackWebhook,
  verifyPaystackSignature,
} from '../../src/lib/paystack-signature.ts';
import { ConstraintError, TransactionalSafetyStore } from '../../src/lib/safety-engine.ts';

describe('Integer kobo money & dynamic flat split', () => {
  it('reconciles multi-vendor splits with zero rounding drift across odd kobo amounts', () => {
    const summary = computeOrderSplit([
      {
        vendorId: 'v1',
        vendorName: 'Adire Loom',
        subaccountCode: 'ACCT_adire01',
        subtotalKobo: 333333,
        deliveryKobo: 250000,
        commissionBps: 1000, // 10%
      },
      {
        vendorId: 'v2',
        vendorName: 'Zobo Kitchen',
        subaccountCode: 'ACCT_zobo02',
        subtotalKobo: 777777,
        deliveryKobo: 350000,
        commissionBps: 1250, // 12.5%
      },
      {
        vendorId: 'v3',
        vendorName: 'Kano Leather',
        subaccountCode: 'ACCT_kano03',
        subtotalKobo: 199999,
        deliveryKobo: 400000,
        commissionBps: 875, // 8.75%
      },
    ]);

    expect(summary.totalVendorSharesKobo + summary.platformCommissionKobo).toBe(summary.totalKobo);
    expect(summary.totalKobo).toBe(summary.subtotalKobo + summary.deliveryKobo);

    const dynamicSplit = buildPaystackDynamicSplit('NM-2026-0001', summary);
    expect(dynamicSplit).not.toBeNull();
    expect(dynamicSplit?.type).toBe('flat');
    expect(dynamicSplit?.currency).toBe('NGN');
    expect(dynamicSplit?.bearer_type).toBe('account');
    expect(dynamicSplit?.subaccounts).toHaveLength(3);
    const shareSum = dynamicSplit!.subaccounts.reduce((acc, s) => acc + s.share, 0);
    expect(shareSum).toBe(summary.totalVendorSharesKobo);
    expect(shareSum + summary.platformCommissionKobo).toBe(summary.totalKobo);
  });

  it('rejects floating point kobo inputs', () => {
    expect(() =>
      computeVendorSplit({
        vendorId: 'v1',
        vendorName: 'Test',
        subtotalKobo: 125.5,
        deliveryKobo: 0,
        commissionBps: 1000,
      })
    ).toThrow();
    expect(nairaToKobo(45250.75)).toBe(4525075);
    expect(formatNaira(4500000)).toBe('₦45,000');
  });
});

describe('Nigerian localization & state machines', () => {
  it('covers all 36 Nigerian states plus FCT', () => {
    expect(NIGERIAN_STATES).toHaveLength(37);
    expect(NIGERIAN_STATES).toContain('Lagos');
    expect(NIGERIAN_STATES).toContain('FCT (Abuja)');
  });

  it('normalizes and validates Nigerian +234 phone numbers', () => {
    expect(normalizeNigerianPhone('0801 234 5678')).toBe('+2348012345678');
    expect(isValidNigerianPhone(normalizeNigerianPhone('08012345678'))).toBe(true);
    expect(isValidNigerianPhone('+2348012345678')).toBe(true);
    expect(isValidNigerianPhone('+14155551212')).toBe(false);
  });

  it('enforces order and vendor fulfilment transitions', () => {
    expect(canTransitionOrder('PENDING_PAYMENT', 'PAID')).toBe(true);
    expect(canTransitionOrder('COMPLETED', 'CANCELLED')).toBe(false);
    expect(canTransitionVendorOrder('PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransitionVendorOrder('PENDING', 'DELIVERED')).toBe(false);
    expect(canTransitionVendorOrder('SHIPPED', 'CANCELLED')).toBe(false);

    expect(deriveParentOrderStatus('PAID', ['CONFIRMED', 'PENDING'])).toBe('PROCESSING');
    expect(deriveParentOrderStatus('PROCESSING', ['DELIVERED', 'DELIVERED'])).toBe('COMPLETED');
    expect(deriveParentOrderStatus('PAID', ['CANCELLED', 'CANCELLED'])).toBe('REFUND_PENDING');
  });
});

describe('Paystack raw-body webhook signature verification', () => {
  const rawBody = JSON.stringify({ event: 'charge.success', data: { id: 987654, reference: 'nm_ref_1', amount: 2500000, currency: 'NGN' } });
  const nowSec = 1_750_000_000;

  it('accepts valid modern Paystack-Signature within ±300s and rotating whsec_ secrets', () => {
    const sig = signPaystackWebhook(rawBody, 'whsec_old_secret', { timestampSeconds: nowSec - 60, keyId: 'k_old' });
    const res = verifyPaystackSignature({
      rawBody,
      paystackSignatureHeader: sig,
      webhookSecrets: ['whsec_new_secret', 'whsec_old_secret'],
      nowSeconds: nowSec,
    });
    expect(res.valid).toBe(true);
    expect(res.scheme).toBe('paystack-signature');
  });

  it('rejects bad signature, stale timestamp (>300s), and tampered raw body', () => {
    const validSig = signPaystackWebhook(rawBody, 'whsec_live', { timestampSeconds: nowSec });

    expect(
      verifyPaystackSignature({
        rawBody,
        paystackSignatureHeader: `t=${nowSec},v1=k:deadbeef`,
        webhookSecrets: ['whsec_live'],
        nowSeconds: nowSec,
      }).valid
    ).toBe(false);

    const staleSig = signPaystackWebhook(rawBody, 'whsec_live', { timestampSeconds: nowSec - 301 });
    const staleRes = verifyPaystackSignature({
      rawBody,
      paystackSignatureHeader: staleSig,
      webhookSecrets: ['whsec_live'],
      nowSeconds: nowSec,
    });
    expect(staleRes.valid).toBe(false);
    expect(staleRes.reason).toBe('STALE_TIMESTAMP');

    const tamperedBody = rawBody.replace('2500000', '100');
    expect(
      verifyPaystackSignature({
        rawBody: tamperedBody,
        paystackSignatureHeader: validSig,
        webhookSecrets: ['whsec_live'],
        nowSeconds: nowSec,
      }).valid
    ).toBe(false);
  });

  it('supports legacy X-Paystack-Signature fallback when Paystack-Signature is absent', () => {
    const legacy = signLegacyPaystackWebhook(rawBody, 'sk_test_123');
    const ok = verifyPaystackSignature({
      rawBody,
      legacySignatureHeader: legacy,
      legacySecretKey: 'sk_test_123',
    });
    expect(ok.valid).toBe(true);
    expect(ok.scheme).toBe('x-paystack-signature');
    expect(PAYSTACK_WEBHOOK_IPS).toEqual(['52.31.139.75', '52.49.173.169', '52.214.14.220']);
    expect(computeWebhookDedupeKey(rawBody, 'charge.success', 987654)).toBe('charge_success_987654');
  });
});

describe('Payment safety, concurrency & stock invariants (README acceptance suite)', () => {
  it('50 parallel checkouts for 5 units create exactly 5 orders and 45 OUT_OF_STOCK errors', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('var_indigo', 5, 4500000);

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        store.createOrderWithReservation({
          orderId: `ord_${i}`,
          customerId: `cust_${i}`,
          idempotencyKey: `idem_${i}`,
          items: [{ variantId: 'var_indigo', quantity: 1 }],
        })
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(5);
    expect(rejected).toHaveLength(45);

    const inv = store.inventory.get('var_indigo')!;
    expect(inv.quantityAvailable).toBe(0);
    expect(inv.quantityReserved).toBe(5);
  });

  it('returns the same order on checkout double-click with identical Idempotency-Key', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('var_zobo', 10, 500000);

    const first = await store.createOrderWithReservation({
      orderId: 'ord_first',
      customerId: 'u_1',
      idempotencyKey: 'same-uuid-key',
      items: [{ variantId: 'var_zobo', quantity: 3 }],
    });
    const second = await store.createOrderWithReservation({
      orderId: 'ord_second',
      customerId: 'u_1',
      idempotencyKey: 'same-uuid-key',
      items: [{ variantId: 'var_zobo', quantity: 3 }],
    });

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.order.id).toBe('ord_first');
    expect(store.inventory.get('var_zobo')?.quantityAvailable).toBe(7);
    expect(store.inventory.get('var_zobo')?.quantityReserved).toBe(3);

    // Also verify single open payment attempt reuse
    const p1 = await store.initializePayment('ord_first', 'ref_a');
    const p2 = await store.initializePayment('ord_first', 'ref_b');
    expect(p2.reference).toBe(p1.reference);
  });

  it('handles 10x duplicate charge.success webhook burst (parallel + sequential) with 1 commit and 1 notification', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('var_shea', 12, 950000);
    await store.createOrderWithReservation({
      orderId: 'ord_wh',
      customerId: 'u_wh',
      idempotencyKey: 'k_wh',
      items: [{ variantId: 'var_shea', quantity: 2 }],
    });
    await store.initializePayment('ord_wh', 'ref_wh');

    const verify = async () => ({
      status: 'success' as const,
      reference: 'ref_wh',
      amount: 1900000,
      currency: 'NGN',
      id: 'ps_tx_99',
    });

    await Promise.all(
      Array.from({ length: 10 }, () =>
        store.receiveWebhook('charge_success_ps_tx_99', 'charge.success', 'ref_wh', verify)
      )
    );
    const seq = await store.receiveWebhook('charge_success_ps_tx_99', 'charge.success', 'ref_wh', verify);
    expect(seq.deduplicated).toBe(true);
    expect(store.stockCommitCount).toBe(1);
    expect(store.notifications).toHaveLength(1);
    expect(store.inventory.get('var_shea')?.quantityAvailable).toBe(10);
    expect(store.inventory.get('var_shea')?.quantityReserved).toBe(0);
  });

  it('handles simultaneous webhook and browser callback race with a single stock commit', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('var_pot', 6, 3000000);
    await store.createOrderWithReservation({
      orderId: 'ord_race',
      customerId: 'u_r',
      idempotencyKey: 'k_r',
      items: [{ variantId: 'var_pot', quantity: 1 }],
    });
    await store.initializePayment('ord_race', 'ref_race');

    const verify = async () => ({
      status: 'success' as const,
      reference: 'ref_race',
      amount: 3000000,
      currency: 'NGN',
      id: 'ps_tx_race',
    });

    const [wh, cb] = await Promise.all([
      store.receiveWebhook('charge_success_ps_tx_race', 'charge.success', 'ref_race', verify),
      store.settlePayment('ref_race', verify),
    ]);

    expect([wh.outcome, cb.outcome].sort()).toEqual(['already_processed', 'paid']);
    expect(store.stockCommitCount).toBe(1);
    expect(store.orders.get('ord_race')?.status).toBe('PAID');
  });

  it('quarantines tampered amount and wrong currency as FLAGGED without marking order PAID', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('var_ear', 5, 5000000);
    await store.createOrderWithReservation({
      orderId: 'ord_f1',
      customerId: 'u1',
      idempotencyKey: 'k1',
      items: [{ variantId: 'var_ear', quantity: 1 }],
    });
    await store.initializePayment('ord_f1', 'ref_f1');

    const badAmt = await store.settlePayment('ref_f1', async () => ({
      status: 'success',
      reference: 'ref_f1',
      amount: 4999900,
      currency: 'NGN',
      id: 'tx_bad_amt',
    }));
    expect(badAmt.outcome).toBe('flagged_mismatch');
    expect(store.payments.get('ref_f1')?.status).toBe('FLAGGED');
    expect(store.orders.get('ord_f1')?.status).toBe('PENDING_PAYMENT');

    await store.createOrderWithReservation({
      orderId: 'ord_f2',
      customerId: 'u2',
      idempotencyKey: 'k2',
      items: [{ variantId: 'var_ear', quantity: 1 }],
    });
    await store.initializePayment('ord_f2', 'ref_f2');
    const badCur = await store.settlePayment('ref_f2', async () => ({
      status: 'success',
      reference: 'ref_f2',
      amount: 5000000,
      currency: 'USD',
      id: 'tx_bad_cur',
    }));
    expect(badCur.outcome).toBe('flagged_mismatch');
  });

  it('handles late payments after hold expiry: re-reserves when in stock, auto-refunds when sold out', async () => {
    const t0 = 1_700_000_000_000;

    // In-stock re-reserve path
    const s1 = new TransactionalSafetyStore();
    s1.seedVariant('v_late', 4, 1000000);
    await s1.createOrderWithReservation({
      orderId: 'o1',
      customerId: 'u1',
      idempotencyKey: 'k1',
      items: [{ variantId: 'v_late', quantity: 2 }],
      ttlMs: 1000,
      nowMs: t0,
    });
    await s1.initializePayment('o1', 'r1');
    expect(await s1.releaseExpiredHolds(t0 + 2000)).toBe(1);
    expect(s1.orders.get('o1')?.status).toBe('EXPIRED');
    expect(s1.inventory.get('v_late')?.quantityAvailable).toBe(4);

    const lateOk = await s1.settlePayment('r1', async () => ({
      status: 'success',
      reference: 'r1',
      amount: 2000000,
      currency: 'NGN',
      id: 'tx_l1',
    }));
    expect(lateOk.outcome).toBe('late_paid_rereserved');
    expect(s1.orders.get('o1')?.status).toBe('PAID');
    expect(s1.inventory.get('v_late')?.quantityAvailable).toBe(2);

    // Sold-out auto-refund path
    const s2 = new TransactionalSafetyStore();
    s2.seedVariant('v_oos', 2, 1000000);
    await s2.createOrderWithReservation({
      orderId: 'o1',
      customerId: 'u1',
      idempotencyKey: 'k1',
      items: [{ variantId: 'v_oos', quantity: 2 }],
      ttlMs: 1000,
      nowMs: t0,
    });
    await s2.initializePayment('o1', 'r1');
    await s2.releaseExpiredHolds(t0 + 2000);
    await s2.createOrderWithReservation({
      orderId: 'o2',
      customerId: 'u2',
      idempotencyKey: 'k2',
      items: [{ variantId: 'v_oos', quantity: 2 }],
      ttlMs: 60_000,
      nowMs: t0 + 2500,
    });

    const lateOos = await s2.settlePayment('r1', async () => ({
      status: 'success',
      reference: 'r1',
      amount: 2000000,
      currency: 'NGN',
      id: 'tx_l2',
    }));
    expect(lateOos.outcome).toBe('refund_pending_out_of_stock');
    expect(s2.orders.get('o1')?.status).toBe('REFUND_PENDING');
    expect(s2.refunds.size).toBe(1);
  });

  it('auto-refunds a duplicate successful payment on an already-paid order without touching stock', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('v_dup', 5, 1500000);
    await store.createOrderWithReservation({
      orderId: 'od',
      customerId: 'u1',
      idempotencyKey: 'kd',
      items: [{ variantId: 'v_dup', quantity: 1 }],
    });
    await store.initializePayment('od', 'ref_1');
    await store.settlePayment('ref_1', async () => ({
      status: 'success',
      reference: 'ref_1',
      amount: 1500000,
      currency: 'NGN',
      id: 'tx_1',
    }));

    await store.initializePayment('od', 'ref_2', true);
    const dup = await store.settlePayment('ref_2', async () => ({
      status: 'success',
      reference: 'ref_2',
      amount: 1500000,
      currency: 'NGN',
      id: 'tx_2',
    }));
    expect(dup.outcome).toBe('duplicate_payment_refunded');
    expect(store.refunds.size).toBe(1);
    expect(store.stockCommitCount).toBe(1);
    expect(store.inventory.get('v_dup')?.quantityAvailable).toBe(4);
  });

  it('rolls back cleanly on mid-settlement crash and rejects negative stock via CHECK constraint', async () => {
    const store = new TransactionalSafetyStore();
    store.seedVariant('v_crash', 5, 2000000);
    await store.createOrderWithReservation({
      orderId: 'oc',
      customerId: 'u1',
      idempotencyKey: 'kc',
      items: [{ variantId: 'v_crash', quantity: 1 }],
    });
    await store.initializePayment('oc', 'ref_c');

    await expect(
      store.settlePayment(
        'ref_c',
        async () => ({
          status: 'success',
          reference: 'ref_c',
          amount: 2000000,
          currency: 'NGN',
          id: 'tx_c',
        }),
        { simulateCrashBeforeCommit: true }
      )
    ).rejects.toThrow('SIMULATED_PROCESS_CRASH_MID_SETTLEMENT');

    expect(store.payments.get('ref_c')?.status).toBe('INITIATED');
    expect(store.orders.get('oc')?.status).toBe('PENDING_PAYMENT');
    expect(store.inventory.get('v_crash')?.quantityReserved).toBe(1);
    expect(store.stockCommitCount).toBe(0);

    expect(() => store.directUpdateStock('v_crash', -1, 0)).toThrow(ConstraintError);
    expect(() => store.directUpdateStock('v_crash', 4, -2)).toThrow(ConstraintError);
  });
});
