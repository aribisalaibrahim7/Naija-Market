import type { OrderStatus, PaymentStatus, ReservationStatus } from './types.ts';

/**
 * Pure transactional state & invariant engine mirroring the README PostgreSQL & Firestore semantics.
 * Used by both automated Vitest acceptance tests and the interactive Admin Payment Safety Lab
 * to exercise concurrency, webhook replay, late-payment recovery, duplicate refunds,
 * CHECK constraints, and mid-transaction rollback atomicity.
 */

export interface SimInventoryRow {
  variantId: string;
  priceKobo: number;
  quantityAvailable: number;
  quantityReserved: number;
}

export interface SimReservationRow {
  key: string; // `${orderId}:${variantId}`
  orderId: string;
  variantId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAtMs: number;
}

export interface SimOrderRow {
  id: string;
  customerId: string;
  idempotencyKey: string;
  status: OrderStatus;
  totalKobo: number;
  items: Array<{ variantId: string; quantity: number; unitPriceKobo: number }>;
}

export interface SimPaymentRow {
  reference: string;
  orderId: string;
  status: PaymentStatus;
  amountKobo: number;
  currency: 'NGN';
  flagReason?: string;
}

export interface SimRefundRow {
  idempotencyKey: string;
  paymentReference: string;
  orderId: string;
  amountKobo: number;
  reason: string;
  status: 'PENDING' | 'PROCESSED';
}

export interface SimWebhookRow {
  dedupeKey: string;
  eventType: string;
  status: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED';
  attempts: number;
}

export class ConstraintError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface VerifiedProviderPayload {
  status: 'success' | 'failed';
  reference: string;
  amount: number;
  currency: string;
  id: string;
}

export class TransactionalSafetyStore {
  inventory = new Map<string, SimInventoryRow>();
  reservations = new Map<string, SimReservationRow>();
  orders = new Map<string, SimOrderRow>();
  orderIdempotency = new Map<string, string>(); // `${customerId}:${key}` -> orderId
  payments = new Map<string, SimPaymentRow>();
  openPaymentByOrder = new Map<string, string>(); // partial unique index WHERE status = 'INITIATED'
  refunds = new Map<string, SimRefundRow>();
  webhooks = new Map<string, SimWebhookRow>();
  notifications: Array<{ orderId: string; event: string }> = [];
  stockCommitCount = 0;

  private txQueue: Promise<unknown> = Promise.resolve();

  seedVariant(variantId: string, quantityAvailable: number, priceKobo = 2500000): void {
    this.assertNonNeg(quantityAvailable, 0);
    this.inventory.set(variantId, {
      variantId,
      priceKobo,
      quantityAvailable,
      quantityReserved: 0,
    });
  }

  private assertNonNeg(available: number, reserved: number): void {
    if (!Number.isInteger(available) || available < 0) {
      throw new ConstraintError('CHECK_VIOLATION', 'inventory_available_nonneg CHECK constraint violated');
    }
    if (!Number.isInteger(reserved) || reserved < 0) {
      throw new ConstraintError('CHECK_VIOLATION', 'inventory_reserved_nonneg CHECK constraint violated');
    }
  }

  /**
   * Direct low-level stock mutation (used to verify CHECK constraint rejects negative stock).
   */
  directUpdateStock(variantId: string, quantityAvailable: number, quantityReserved: number): void {
    this.assertNonNeg(quantityAvailable, quantityReserved);
    const row = this.inventory.get(variantId);
    if (!row) throw new ConstraintError('NOT_FOUND', `Variant ${variantId} not found`);
    row.quantityAvailable = quantityAvailable;
    row.quantityReserved = quantityReserved;
  }

  /**
   * Serialized ACID transaction with full snapshot-and-rollback on any error or simulated crash.
   */
  runTransaction<T>(fn: () => T): Promise<T> {
    const run = async (): Promise<T> => {
      const snapInv = new Map([...this.inventory.entries()].map(([k, v]) => [k, { ...v }]));
      const snapRes = new Map([...this.reservations.entries()].map(([k, v]) => [k, { ...v }]));
      const snapOrd = new Map(
        [...this.orders.entries()].map(([k, v]) => [k, { ...v, items: v.items.map((i) => ({ ...i })) }])
      );
      const snapIdem = new Map(this.orderIdempotency);
      const snapPay = new Map([...this.payments.entries()].map(([k, v]) => [k, { ...v }]));
      const snapOpen = new Map(this.openPaymentByOrder);
      const snapRef = new Map([...this.refunds.entries()].map(([k, v]) => [k, { ...v }]));
      const snapNotif = [...this.notifications];
      const snapCommits = this.stockCommitCount;

      try {
        return fn();
      } catch (err) {
        this.inventory = snapInv;
        this.reservations = snapRes;
        this.orders = snapOrd;
        this.orderIdempotency = snapIdem;
        this.payments = snapPay;
        this.openPaymentByOrder = snapOpen;
        this.refunds = snapRef;
        this.notifications = snapNotif;
        this.stockCommitCount = snapCommits;
        throw err;
      }
    };

    const next = this.txQueue.then(run, run);
    this.txQueue = next.catch(() => {});
    return next;
  }

  async createOrderWithReservation(params: {
    orderId: string;
    customerId: string;
    idempotencyKey: string;
    items: Array<{ variantId: string; quantity: number }>;
    ttlMs?: number;
    nowMs?: number;
  }): Promise<{ order: SimOrderRow; replayed: boolean }> {
    const nowMs = params.nowMs ?? Date.now();
    const ttlMs = params.ttlMs ?? 30 * 60 * 1000;
    const idemKey = `${params.customerId}:${params.idempotencyKey}`;

    return this.runTransaction(() => {
      const existingId = this.orderIdempotency.get(idemKey);
      if (existingId) {
        return { order: this.orders.get(existingId)!, replayed: true };
      }

      // Lazy release of expired holds for touched variants
      const touched = new Set(params.items.map((i) => i.variantId));
      for (const res of this.reservations.values()) {
        if (touched.has(res.variantId) && res.status === 'ACTIVE' && res.expiresAtMs <= nowMs) {
          const inv = this.inventory.get(res.variantId)!;
          this.assertNonNeg(inv.quantityAvailable + res.quantity, inv.quantityReserved - res.quantity);
          inv.quantityReserved -= res.quantity;
          inv.quantityAvailable += res.quantity;
          res.status = 'EXPIRED';
          const ord = this.orders.get(res.orderId);
          if (ord && ord.status === 'PENDING_PAYMENT') ord.status = 'EXPIRED';
        }
      }

      // Deadlock-safe sorted variantId order
      const sorted = [...params.items].sort((a, b) => a.variantId.localeCompare(b.variantId));
      let totalKobo = 0;
      const snapshotItems: SimOrderRow['items'] = [];

      for (const line of sorted) {
        const inv = this.inventory.get(line.variantId);
        if (!inv || inv.quantityAvailable < line.quantity) {
          throw new ConstraintError('OUT_OF_STOCK', `Insufficient stock for ${line.variantId}`);
        }
        const nextAvail = inv.quantityAvailable - line.quantity;
        const nextRes = inv.quantityReserved + line.quantity;
        this.assertNonNeg(nextAvail, nextRes);
        inv.quantityAvailable = nextAvail;
        inv.quantityReserved = nextRes;

        const rKey = `${params.orderId}:${line.variantId}`;
        if (this.reservations.has(rKey)) {
          throw new ConstraintError('UNIQUE_VIOLATION', 'Duplicate reservation for (orderId, variantId)');
        }
        this.reservations.set(rKey, {
          key: rKey,
          orderId: params.orderId,
          variantId: line.variantId,
          quantity: line.quantity,
          status: 'ACTIVE',
          expiresAtMs: nowMs + ttlMs,
        });

        totalKobo += inv.priceKobo * line.quantity;
        snapshotItems.push({
          variantId: line.variantId,
          quantity: line.quantity,
          unitPriceKobo: inv.priceKobo,
        });
      }

      const order: SimOrderRow = {
        id: params.orderId,
        customerId: params.customerId,
        idempotencyKey: params.idempotencyKey,
        status: 'PENDING_PAYMENT',
        totalKobo,
        items: snapshotItems,
      };
      this.orders.set(order.id, order);
      this.orderIdempotency.set(idemKey, order.id);
      return { order, replayed: false };
    });
  }

  async initializePayment(orderId: string, reference: string, allowExtraAttempt = false): Promise<SimPaymentRow> {
    return this.runTransaction(() => {
      const order = this.orders.get(orderId);
      if (!order) throw new ConstraintError('NOT_FOUND', 'Order not found');

      if (!allowExtraAttempt) {
        const existingOpenRef = this.openPaymentByOrder.get(orderId);
        if (existingOpenRef) {
          return this.payments.get(existingOpenRef)!;
        }
      }

      if (this.payments.has(reference)) {
        return this.payments.get(reference)!;
      }

      const payment: SimPaymentRow = {
        reference,
        orderId,
        status: 'INITIATED',
        amountKobo: order.totalKobo,
        currency: 'NGN',
      };
      this.payments.set(reference, payment);
      if (!this.openPaymentByOrder.has(orderId)) {
        this.openPaymentByOrder.set(orderId, reference);
      }
      return payment;
    });
  }

  async releaseExpiredHolds(nowMs: number): Promise<number> {
    return this.runTransaction(() => {
      let released = 0;
      for (const res of this.reservations.values()) {
        if (res.status === 'ACTIVE' && res.expiresAtMs <= nowMs) {
          const inv = this.inventory.get(res.variantId)!;
          this.assertNonNeg(inv.quantityAvailable + res.quantity, inv.quantityReserved - res.quantity);
          inv.quantityReserved -= res.quantity;
          inv.quantityAvailable += res.quantity;
          res.status = 'EXPIRED';
          released++;
          const ord = this.orders.get(res.orderId);
          if (ord && ord.status === 'PENDING_PAYMENT') {
            ord.status = 'EXPIRED';
          }
        }
      }
      return released;
    });
  }

  /**
   * Single idempotent settlement function shared by webhook, browser callback, and reconciliation.
   * Paystack verification executes OUTSIDE the database transaction.
   */
  async settlePayment(
    reference: string,
    verifyFn: (ref: string) => Promise<VerifiedProviderPayload>,
    options?: { simulateCrashBeforeCommit?: boolean }
  ): Promise<{
    outcome:
      | 'unknown_reference'
      | 'already_processed'
      | 'failed'
      | 'flagged_mismatch'
      | 'paid'
      | 'late_paid_rereserved'
      | 'refund_pending_out_of_stock'
      | 'refund_pending_cancelled'
      | 'duplicate_payment_refunded';
  }> {
    const existing = this.payments.get(reference);
    if (!existing) return { outcome: 'unknown_reference' };
    if (existing.status !== 'INITIATED') return { outcome: 'already_processed' };

    // External network call intentionally OUTSIDE database transaction
    const verified = await verifyFn(reference);

    return this.runTransaction(() => {
      const payment = this.payments.get(reference);
      if (!payment || payment.status !== 'INITIATED') {
        return { outcome: 'already_processed' as const };
      }

      if (verified.status !== 'success') {
        payment.status = 'FAILED';
        if (this.openPaymentByOrder.get(payment.orderId) === reference) {
          this.openPaymentByOrder.delete(payment.orderId);
        }
        return { outcome: 'failed' as const };
      }

      if (verified.amount !== payment.amountKobo || verified.currency !== payment.currency) {
        payment.status = 'FLAGGED';
        payment.flagReason = `AMOUNT_OR_CURRENCY_MISMATCH: expected ${payment.amountKobo} ${payment.currency}, got ${verified.amount} ${verified.currency}`;
        if (this.openPaymentByOrder.get(payment.orderId) === reference) {
          this.openPaymentByOrder.delete(payment.orderId);
        }
        return { outcome: 'flagged_mismatch' as const };
      }

      // Compare-and-set claim
      payment.status = 'SUCCESS';
      if (this.openPaymentByOrder.get(payment.orderId) === reference) {
        this.openPaymentByOrder.delete(payment.orderId);
      }

      if (options?.simulateCrashBeforeCommit) {
        throw new Error('SIMULATED_PROCESS_CRASH_MID_SETTLEMENT');
      }

      const order = this.orders.get(payment.orderId)!;

      // Decision table from README
      if (order.status === 'PENDING_PAYMENT') {
        for (const item of order.items) {
          const rKey = `${order.id}:${item.variantId}`;
          const res = this.reservations.get(rKey);
          if (res && res.status === 'ACTIVE') {
            const inv = this.inventory.get(item.variantId)!;
            this.assertNonNeg(inv.quantityAvailable, inv.quantityReserved - res.quantity);
            inv.quantityReserved -= res.quantity;
            res.status = 'CONSUMED';
            this.stockCommitCount++;
          }
        }
        order.status = 'PAID';
        this.notifications.push({ orderId: order.id, event: 'ORDER_PAID' });
        return { outcome: 'paid' as const };
      }

      if (order.status === 'EXPIRED') {
        // Attempt to re-reserve and immediately commit available stock
        const sorted = [...order.items].sort((a, b) => a.variantId.localeCompare(b.variantId));
        const allAvailable = sorted.every((item) => {
          const inv = this.inventory.get(item.variantId);
          return inv && inv.quantityAvailable >= item.quantity;
        });

        if (allAvailable) {
          for (const item of sorted) {
            const inv = this.inventory.get(item.variantId)!;
            this.assertNonNeg(inv.quantityAvailable - item.quantity, inv.quantityReserved);
            inv.quantityAvailable -= item.quantity;
            const res = this.reservations.get(`${order.id}:${item.variantId}`);
            if (res) res.status = 'CONSUMED';
            this.stockCommitCount++;
          }
          order.status = 'PAID';
          this.notifications.push({ orderId: order.id, event: 'ORDER_LATE_PAID' });
          return { outcome: 'late_paid_rereserved' as const };
        }

        order.status = 'REFUND_PENDING';
        const refundKey = `ref_late_${reference}`;
        if (!this.refunds.has(refundKey)) {
          this.refunds.set(refundKey, {
            idempotencyKey: refundKey,
            paymentReference: reference,
            orderId: order.id,
            amountKobo: payment.amountKobo,
            reason: 'Late payment after stock hold expired and stock depleted',
            status: 'PENDING',
          });
        }
        this.notifications.push({ orderId: order.id, event: 'REFUND_QUEUED_OOS' });
        return { outcome: 'refund_pending_out_of_stock' as const };
      }

      if (order.status === 'CANCELLED') {
        order.status = 'REFUND_PENDING';
        const refundKey = `ref_cancel_${reference}`;
        if (!this.refunds.has(refundKey)) {
          this.refunds.set(refundKey, {
            idempotencyKey: refundKey,
            paymentReference: reference,
            orderId: order.id,
            amountKobo: payment.amountKobo,
            reason: 'Payment arrived after order cancellation',
            status: 'PENDING',
          });
        }
        return { outcome: 'refund_pending_cancelled' as const };
      }

      // Already PAID / PROCESSING / COMPLETED -> second successful payment -> automatic refund once!
      const dupKey = `ref_dup_${reference}`;
      if (!this.refunds.has(dupKey)) {
        this.refunds.set(dupKey, {
          idempotencyKey: dupKey,
          paymentReference: reference,
          orderId: order.id,
          amountKobo: payment.amountKobo,
          reason: 'Duplicate successful payment on already-paid order',
          status: 'PENDING',
        });
        this.notifications.push({ orderId: order.id, event: 'DUPLICATE_PAYMENT_REFUNDED' });
      }
      return { outcome: 'duplicate_payment_refunded' as const };
    });
  }

  async receiveWebhook(
    dedupeKey: string,
    eventType: string,
    reference: string,
    verifyFn: (ref: string) => Promise<VerifiedProviderPayload>
  ): Promise<{ deduplicated: boolean; outcome: string }> {
    const existing = this.webhooks.get(dedupeKey);
    if (existing) {
      existing.attempts += 1;
      if (existing.status === 'PROCESSED') {
        return { deduplicated: true, outcome: 'already_processed' };
      }
    } else {
      this.webhooks.set(dedupeKey, {
        dedupeKey,
        eventType,
        status: 'RECEIVED',
        attempts: 1,
      });
    }

    if (eventType !== 'charge.success') {
      this.webhooks.get(dedupeKey)!.status = 'IGNORED';
      return { deduplicated: false, outcome: 'ignored' };
    }

    const res = await this.settlePayment(reference, verifyFn);
    this.webhooks.get(dedupeKey)!.status = 'PROCESSED';
    return { deduplicated: res.outcome === 'already_processed', outcome: res.outcome };
  }
}
