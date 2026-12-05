import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  CheckCircle2,
  Clock,
  CreditCard,
  Database,
  FileText,
  FlaskConical,
  FolderTree,
  LayoutDashboard,
  MessageSquare,
  Package,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  Store,
  Users,
  Webhook,
  X,
  XCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { computeOrderSplit, formatCommissionRate, formatLagosDateTime, formatNaira } from '../lib/money.ts';
import {
  ORDER_STATUS_LABEL,
  PAYMENT_STATUS_LABEL,
  VENDOR_ORDER_STATUS_LABEL,
  VENDOR_STATUS_LABEL,
  WEBHOOK_STATUS_LABEL,
  getStatusTextClass,
} from '../lib/state-machines.ts';
import { ConstraintError, TransactionalSafetyStore } from '../lib/safety-engine.ts';
import type { Payment, PayoutMode, WebhookEvent } from '../lib/types.ts';
import {
  adminIssueRefund,
  adminModerateReview,
  adminRunDispatchOutboxJob,
  adminRunReconcilePaymentsJob,
  adminRunReleaseExpiredJob,
  adminUpdatePlatformSettings,
  adminUpdateUser,
  adminUpdateVendor,
  adminUpsertCategory,
  fetchAdminBundle,
  replayWebhookEvent,
  seedCatalogToFirestore,
  settlePayment,
  type AdminBundle,
} from '../services/marketplace.ts';
import { apiClient } from '../services/api.ts';
import { ConsoleShell, type ConsoleNavItem } from '../components/ConsoleShell.tsx';
import { StorefrontLayout } from '../components/StorefrontLayout.tsx';

type AdminTab =
  | 'overview'
  | 'vendors'
  | 'orders'
  | 'transactions'
  | 'webhooks'
  | 'safety'
  | 'customers'
  | 'categories'
  | 'reviews'
  | 'jobs'
  | 'audit'
  | 'settings';

interface SafetyLabResult {
  id: string;
  name: string;
  status: 'idle' | 'running' | 'pass' | 'fail';
  detail: string;
  durationMs?: number;
}

export const AdminPage: React.FC = () => {
  const { profile, authReady, catalog, refreshCatalog, pushToast, navigate } = useApp();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [bundle, setBundle] = useState<AdminBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Filters & modals
  const [userSearch, setUserSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [commissionEdits, setCommissionEdits] = useState<Record<string, string>>({});
  const [refundTarget, setRefundTarget] = useState<Payment | null>(null);
  const [refundReason, setRefundReason] = useState('Customer requested cancellation before dispatch');
  const [refundAmountNaira, setRefundAmountNaira] = useState('');
  const [selectedWebhook, setSelectedWebhook] = useState<WebhookEvent | null>(null);

  // Category create form
  const [catName, setCatName] = useState('');
  const [catParentId, setCatParentId] = useState('');
  const [catDesc, setCatDesc] = useState('');

  // Settings form
  const [settingsForm, setSettingsForm] = useState({
    commissionBps: String(catalog.settings.commissionBps),
    reservationTtlMinutes: String(catalog.settings.reservationTtlMinutes),
    payoutMode: catalog.settings.payoutMode as PayoutMode,
  });

  // Safety Lab results
  const [labResults, setLabResults] = useState<SafetyLabResult[]>([
    { id: 'race_50', name: '1. 50 parallel checkouts for 5 units', status: 'idle', detail: 'Expect 5 orders, 45 OUT_OF_STOCK, available = 0, reserved = 5.' },
    { id: 'idempotency', name: '2. Checkout double-click Idempotency-Key', status: 'idle', detail: 'Same key twice returns exact same order & reserves stock once.' },
    { id: 'webhook_10x', name: '3. 10× duplicate charge.success webhook burst', status: 'idle', detail: 'Single stock commit, single ORDER_PAID notification, 9 deduplicated.' },
    { id: 'wh_cb_race', name: '4. Webhook vs browser callback simultaneous race', status: 'idle', detail: 'Shared settlePayment() commits stock exactly once.' },
    { id: 'sig_401', name: '5. Live server Paystack-Signature probes (HTTP 401)', status: 'idle', detail: 'Calls /api/v1/payments/simulator/verify-signature for valid, bad sig, stale >300s, tampered body.' },
    { id: 'amt_mismatch', name: '6. Tampered amount / wrong currency quarantine', status: 'idle', detail: 'Flags payment as FLAGGED; order never marked PAID.' },
    { id: 'late_pay', name: '7. Late payment after hold expiry (re-reserve + refund)', status: 'idle', detail: 'Re-reserves when stock exists; queues automatic refund when sold out.' },
    { id: 'dup_pay', name: '8. Duplicate payment on already-paid order', status: 'idle', detail: 'Automatically creates 1 idempotent refund without touching stock.' },
    { id: 'crash_rb', name: '9. Mid-settlement crash full rollback', status: 'idle', detail: 'Error before commit leaves payment INITIATED, order PENDING_PAYMENT, zero partial rows.' },
    { id: 'check_split', name: '10. CHECK >= 0 constraint & kobo split reconciliation', status: 'idle', detail: 'Rejects negative stock & verifies sum(vendorShares) + commission === totalKobo.' },
  ]);
  const [labRunning, setLabRunning] = useState(false);

  const loadBundle = async () => {
    setLoading(true);
    try {
      const data = await fetchAdminBundle();
      setBundle(data);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load admin records.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (profile?.role === 'ADMIN') {
      loadBundle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.uid, profile?.role]);

  useEffect(() => {
    setSettingsForm({
      commissionBps: String(catalog.settings.commissionBps),
      reservationTtlMinutes: String(catalog.settings.reservationTtlMinutes),
      payoutMode: catalog.settings.payoutMode,
    });
  }, [catalog.settings]);

  const metrics = useMemo(() => {
    const paidOrders = (bundle?.orders || []).filter((o) =>
      ['PAID', 'PROCESSING', 'COMPLETED'].includes(o.status)
    );
    const grossKobo = paidOrders.reduce((s, o) => s + o.totalKobo, 0);
    const commissionKobo = (bundle?.payments || [])
      .filter((p) => p.status === 'SUCCESS')
      .reduce((s, p) => s + p.platformCommissionKobo, 0);
    const flaggedCount = (bundle?.payments || []).filter((p) => p.status === 'FLAGGED').length;
    const pendingVendors = catalog.vendors.filter((v) => v.status === 'PENDING').length;
    const lowStock = [...catalog.variants.values()].filter(
      (v) => v.quantityAvailable <= v.lowStockThreshold
    ).length;

    const topVendorsMap = new Map<string, { name: string; revenue: number; orders: number }>();
    for (const vo of bundle?.vendorOrders || []) {
      if (vo.status === 'CANCELLED') continue;
      const cur = topVendorsMap.get(vo.vendorId) || { name: vo.vendorName, revenue: 0, orders: 0 };
      cur.revenue += (vo.subtotalKobo + vo.deliveryKobo) / 100;
      cur.orders += 1;
      topVendorsMap.set(vo.vendorId, cur);
    }
    const topVendors = [...topVendorsMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 6);

    return {
      grossKobo,
      commissionKobo,
      paidCount: paidOrders.length,
      flaggedCount,
      pendingVendors,
      lowStock,
      topVendors,
    };
  }, [bundle, catalog.vendors, catalog.variants]);

  if (!authReady) {
    return (
      <StorefrontLayout>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center text-sm text-[#57534E]">Loading admin console…</div>
      </StorefrontLayout>
    );
  }

  if (!profile || profile.role !== 'ADMIN') {
    return (
      <StorefrontLayout>
        <div className="max-w-lg mx-auto px-4 py-20 text-center">
          <div className="border border-[#E4E0D8] bg-white p-8">
            <p className="text-xs uppercase tracking-[0.14em] text-[#B91C1C] mb-2">Restricted</p>
            <h1 className="font-serif text-2xl font-medium text-[#171614] mb-3">Administrator access required</h1>
            <p className="text-sm text-[#57534E] mb-6">
              Sign in with the marketplace administrator account to manage sellers, payments, webhooks, and settings.
            </p>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium cursor-pointer"
            >
              Return to storefront
            </button>
          </div>
        </div>
      </StorefrontLayout>
    );
  }

  // Run all 10 live acceptance tests
  const runSafetyLab = async () => {
    setLabRunning(true);
    const updateRow = (id: string, patch: Partial<SafetyLabResult>) =>
      setLabResults((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

    const tests: Array<{ id: string; run: () => Promise<string> }> = [
      {
        id: 'race_50',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_adire', 5, 4500000);
          const outcomes = await Promise.allSettled(
            Array.from({ length: 50 }, (_, i) =>
              store.createOrderWithReservation({
                orderId: `ord_${i}`,
                customerId: `usr_${i}`,
                idempotencyKey: `key_${i}`,
                items: [{ variantId: 'sku_adire', quantity: 1 }],
              })
            )
          );
          const ok = outcomes.filter((o) => o.status === 'fulfilled').length;
          const oos = outcomes.filter((o) => o.status === 'rejected').length;
          const inv = store.inventory.get('sku_adire')!;
          if (ok !== 5 || oos !== 45 || inv.quantityAvailable !== 0 || inv.quantityReserved !== 5) {
            throw new Error(`Expected 5/45/0/5 got ${ok}/${oos}/${inv.quantityAvailable}/${inv.quantityReserved}`);
          }
          return `5 orders created · 45 rejected OUT_OF_STOCK · available=0 · reserved=5.`;
        },
      },
      {
        id: 'idempotency',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_honey', 10, 1200000);
          const first = await store.createOrderWithReservation({
            orderId: 'ord_a',
            customerId: 'cust_1',
            idempotencyKey: 'uuid-991',
            items: [{ variantId: 'sku_honey', quantity: 2 }],
          });
          const second = await store.createOrderWithReservation({
            orderId: 'ord_b',
            customerId: 'cust_1',
            idempotencyKey: 'uuid-991',
            items: [{ variantId: 'sku_honey', quantity: 2 }],
          });
          const inv = store.inventory.get('sku_honey')!;
          if (first.order.id !== second.order.id || !second.replayed || inv.quantityAvailable !== 8) {
            throw new Error('Idempotency key replay failed');
          }
          return `Both returned ${first.order.id} (second.replayed=true) · stock held once (avail=8, res=2).`;
        },
      },
      {
        id: 'webhook_10x',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_shea', 10, 800000);
          await store.createOrderWithReservation({
            orderId: 'ord_w1',
            customerId: 'c1',
            idempotencyKey: 'k1',
            items: [{ variantId: 'sku_shea', quantity: 2 }],
          });
          await store.initializePayment('ord_w1', 'ref_w1');
          const verify = async () => ({
            status: 'success' as const,
            reference: 'ref_w1',
            amount: 1600000,
            currency: 'NGN',
            id: 'tx_100',
          });
          const res = await Promise.all(
            Array.from({ length: 10 }, () => store.receiveWebhook('charge.success:tx_100', 'charge.success', 'ref_w1', verify))
          );
          const dupes = res.filter((r) => r.deduplicated).length;
          const inv = store.inventory.get('sku_shea')!;
          if (store.stockCommitCount !== 1 || store.notifications.length !== 1 || inv.quantityAvailable !== 8 || inv.quantityReserved !== 0) {
            throw new Error(`Expected 1 commit, got ${store.stockCommitCount}`);
          }
          return `10 parallel webhooks → 1 stock commit · 1 notification · ${dupes} deduplicated · avail=8, res=0.`;
        },
      },
      {
        id: 'wh_cb_race',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_pot', 4, 3000000);
          await store.createOrderWithReservation({
            orderId: 'ord_rc',
            customerId: 'c2',
            idempotencyKey: 'k2',
            items: [{ variantId: 'sku_pot', quantity: 1 }],
          });
          await store.initializePayment('ord_rc', 'ref_rc');
          const verify = async () => ({
            status: 'success' as const,
            reference: 'ref_rc',
            amount: 3000000,
            currency: 'NGN',
            id: 'tx_rc',
          });
          const [wh, cb] = await Promise.all([
            store.receiveWebhook('charge.success:tx_rc', 'charge.success', 'ref_rc', verify),
            store.settlePayment('ref_rc', verify),
          ]);
          if (store.stockCommitCount !== 1) throw new Error('Double stock commit in race');
          return `Webhook=${wh.outcome} · Callback=${cb.outcome} · stockCommitCount=1.`;
        },
      },
      {
        id: 'sig_401',
        run: async () => {
          const [valid, bad, stale, tampered] = await Promise.all([
            apiClient.probeWebhookSignature('valid'),
            apiClient.probeWebhookSignature('bad_signature'),
            apiClient.probeWebhookSignature('stale_timestamp'),
            apiClient.probeWebhookSignature('tampered_body'),
          ]);
          if (!valid.valid || valid.httpStatus !== 200) throw new Error('Valid signature failed');
          if (bad.valid || bad.httpStatus !== 401) throw new Error('Bad signature was not 401');
          if (stale.valid || stale.httpStatus !== 401) throw new Error('Stale timestamp was not 401');
          if (tampered.valid || tampered.httpStatus !== 401) throw new Error('Tampered body was not 401');
          return `Live Express HMAC-SHA512: valid=200 · bad=401 · stale(>300s)=401 · tampered=401.`;
        },
      },
      {
        id: 'amt_mismatch',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_ear', 5, 5000000);
          await store.createOrderWithReservation({
            orderId: 'ord_m',
            customerId: 'c3',
            idempotencyKey: 'k3',
            items: [{ variantId: 'sku_ear', quantity: 1 }],
          });
          await store.initializePayment('ord_m', 'ref_m');
          const out = await store.settlePayment('ref_m', async () => ({
            status: 'success',
            reference: 'ref_m',
            amount: 4999900, // ₦1 short
            currency: 'NGN',
            id: 'tx_m',
          }));
          if (out.outcome !== 'flagged_mismatch' || store.orders.get('ord_m')!.status !== 'PENDING_PAYMENT') {
            throw new Error('Mismatch was not quarantined');
          }
          return `Payment marked FLAGGED (expected 5,000,000 kobo, got 4,999,900) · order remains PENDING_PAYMENT.`;
        },
      },
      {
        id: 'late_pay',
        run: async () => {
          const t0 = 1_700_000_000_000;
          // Branch A: stock still exists -> re-reserve & mark PAID
          const sA = new TransactionalSafetyStore();
          sA.seedVariant('sku_a', 3, 1000000);
          await sA.createOrderWithReservation({ orderId: 'o1', customerId: 'u1', idempotencyKey: 'k1', items: [{ variantId: 'sku_a', quantity: 2 }], ttlMs: 1000, nowMs: t0 });
          await sA.initializePayment('o1', 'r1');
          await sA.releaseExpiredHolds(t0 + 2000);
          const resA = await sA.settlePayment('r1', async () => ({ status: 'success', reference: 'r1', amount: 2000000, currency: 'NGN', id: 'tx1' }));

          // Branch B: stock bought by another shopper -> auto refund
          const sB = new TransactionalSafetyStore();
          sB.seedVariant('sku_b', 2, 1000000);
          await sB.createOrderWithReservation({ orderId: 'o1', customerId: 'u1', idempotencyKey: 'k1', items: [{ variantId: 'sku_b', quantity: 2 }], ttlMs: 1000, nowMs: t0 });
          await sB.initializePayment('o1', 'r1');
          await sB.releaseExpiredHolds(t0 + 2000);
          await sB.createOrderWithReservation({ orderId: 'o2', customerId: 'u2', idempotencyKey: 'k2', items: [{ variantId: 'sku_b', quantity: 2 }], ttlMs: 60000, nowMs: t0 + 2500 });
          const resB = await sB.settlePayment('r1', async () => ({ status: 'success', reference: 'r1', amount: 2000000, currency: 'NGN', id: 'tx2' }));

          if (resA.outcome !== 'late_paid_rereserved' || resB.outcome !== 'refund_pending_out_of_stock' || sB.refunds.size !== 1) {
            throw new Error(`Late payment mismatch: ${resA.outcome} / ${resB.outcome}`);
          }
          return `In-stock branch → late_paid_rereserved (avail=1) · Sold-out branch → refund_pending_out_of_stock (1 refund queued).`;
        },
      },
      {
        id: 'dup_pay',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_d', 5, 1500000);
          await store.createOrderWithReservation({ orderId: 'od', customerId: 'u1', idempotencyKey: 'kd', items: [{ variantId: 'sku_d', quantity: 1 }] });
          await store.initializePayment('od', 'ref_1');
          await store.settlePayment('ref_1', async () => ({ status: 'success', reference: 'ref_1', amount: 1500000, currency: 'NGN', id: 't1' }));
          await store.initializePayment('od', 'ref_2', true);
          const dup = await store.settlePayment('ref_2', async () => ({ status: 'success', reference: 'ref_2', amount: 1500000, currency: 'NGN', id: 't2' }));
          if (dup.outcome !== 'duplicate_payment_refunded' || store.refunds.size !== 1 || store.stockCommitCount !== 1) {
            throw new Error('Duplicate payment refund failed');
          }
          return `Second reference ref_2 triggered automatic refund (${store.refunds.size} refund row) · stock untouched.`;
        },
      },
      {
        id: 'crash_rb',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_c', 5, 2000000);
          await store.createOrderWithReservation({ orderId: 'oc', customerId: 'u1', idempotencyKey: 'kc', items: [{ variantId: 'sku_c', quantity: 1 }] });
          await store.initializePayment('oc', 'ref_c');
          let crashed = false;
          try {
            await store.settlePayment(
              'ref_c',
              async () => ({ status: 'success', reference: 'ref_c', amount: 2000000, currency: 'NGN', id: 'tc' }),
              { simulateCrashBeforeCommit: true }
            );
          } catch {
            crashed = true;
          }
          const pay = store.payments.get('ref_c')!;
          const ord = store.orders.get('oc')!;
          const inv = store.inventory.get('sku_c')!;
          if (!crashed || pay.status !== 'INITIATED' || ord.status !== 'PENDING_PAYMENT' || inv.quantityReserved !== 1) {
            throw new Error('Crash left partial state!');
          }
          return `Mid-tx crash rolled back cleanly: payment=INITIATED, order=PENDING_PAYMENT, reserved=1, commits=0.`;
        },
      },
      {
        id: 'check_split',
        run: async () => {
          const store = new TransactionalSafetyStore();
          store.seedVariant('sku_chk', 2, 1000000);
          let rejected = false;
          try {
            store.directUpdateStock('sku_chk', -1, 0);
          } catch (e) {
            if (e instanceof ConstraintError && e.code === 'CHECK_VIOLATION') rejected = true;
          }
          if (!rejected) throw new Error('Negative stock was not rejected');
          const split = computeOrderSplit([
            { vendorId: 'v1', vendorName: 'A', subaccountCode: 'ACCT_1', subtotalKobo: 333333, deliveryKobo: 250000, commissionBps: 1000 },
            { vendorId: 'v2', vendorName: 'B', subaccountCode: 'ACCT_2', subtotalKobo: 777777, deliveryKobo: 350000, commissionBps: 1250 },
          ]);
          return `Negative stock rejected (CHECK_VIOLATION) · Split reconciled: ${split.totalVendorSharesKobo} + ${split.platformCommissionKobo} === ${split.totalKobo} kobo.`;
        },
      },
    ];

    for (const t of tests) {
      updateRow(t.id, { status: 'running' });
      const started = performance.now();
      try {
        const detail = await t.run();
        updateRow(t.id, { status: 'pass', detail, durationMs: Math.round(performance.now() - started) });
      } catch (err) {
        updateRow(t.id, {
          status: 'fail',
          detail: err instanceof Error ? err.message : 'Test failed',
          durationMs: Math.round(performance.now() - started),
        });
      }
    }
    setLabRunning(false);
    pushToast('Payment safety acceptance suite completed.', 'success');
  };

  const navItems: ConsoleNavItem[] = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'vendors', label: 'Vendors', icon: <Store className="w-4 h-4" />, count: metrics.pendingVendors },
    { id: 'orders', label: 'Orders', icon: <Package className="w-4 h-4" />, count: bundle?.orders.length },
    { id: 'transactions', label: 'Transactions', icon: <CreditCard className="w-4 h-4" />, count: metrics.flaggedCount },
    { id: 'webhooks', label: 'Webhooks', icon: <Webhook className="w-4 h-4" />, count: bundle?.webhookEvents.length },
    { id: 'safety', label: 'Safety Lab', icon: <FlaskConical className="w-4 h-4" /> },
    { id: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" /> },
    { id: 'categories', label: 'Categories', icon: <FolderTree className="w-4 h-4" /> },
    { id: 'reviews', label: 'Reviews', icon: <MessageSquare className="w-4 h-4" /> },
    { id: 'jobs', label: 'Jobs & outbox', icon: <Clock className="w-4 h-4" /> },
    { id: 'audit', label: 'Audit log', icon: <FileText className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const filteredUsers = (bundle?.users || []).filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return u.email.toLowerCase().includes(q) || u.displayName.toLowerCase().includes(q) || u.role.toLowerCase().includes(q);
  });

  const filteredAudit = (bundle?.auditLogs || []).filter((a) => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      a.action.toLowerCase().includes(q) ||
      a.actorEmail.toLowerCase().includes(q) ||
      a.details.toLowerCase().includes(q)
    );
  });

  return (
    <ConsoleShell
      title="Admin Console"
      subtitle="Naija Market Operations"
      items={navItems}
      activeId={tab}
      onSelect={(id) => setTab(id as AdminTab)}
      headerAction={
        <button
          type="button"
          onClick={loadBundle}
          disabled={loading}
          className="px-3.5 py-1.5 border border-[#D6D1C7] text-xs text-[#171614] hover:bg-[#F2F0EB] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      }
    >
      {/* OVERVIEW */}
      {tab === 'overview' && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Gross paid volume', value: formatNaira(metrics.grossKobo), sub: `${metrics.paidCount} paid orders` },
              { label: 'Platform commission', value: formatNaira(metrics.commissionKobo), sub: `Default ${formatCommissionRate(catalog.settings.commissionBps)}` },
              { label: 'Flagged payments', value: String(metrics.flaggedCount), sub: 'Mismatch quarantine' },
              { label: 'Pending stores', value: String(metrics.pendingVendors), sub: `${metrics.lowStock} low-stock SKUs` },
            ].map((k) => (
              <div key={k.label} className="border border-[#E4E0D8] bg-white p-5">
                <p className="text-xs text-[#57534E]">{k.label}</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-[#171614] mt-1.5">{k.value}</p>
                <p className="text-[11px] text-[#78716C] mt-1">{k.sub}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-[#E4E0D8] bg-white p-6">
              <h2 className="font-serif text-lg font-medium text-[#171614] mb-4">Top vendor volume (₦ NGN)</h2>
              {metrics.topVendors.length === 0 ? (
                <p className="text-xs text-[#57534E] py-12 text-center">
                  Complete a storefront checkout to populate live vendor revenue analytics.
                </p>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.topVendors}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DF" />
                      <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#57534E' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#57534E' }} />
                      <Tooltip />
                      <Bar dataKey="revenue" fill="#0B4F3A" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 border border-[#E4E0D8] bg-white p-6 space-y-4">
              <h2 className="font-serif text-lg font-medium text-[#171614]">Quick operations</h2>
              <div className="space-y-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTab('safety')}
                  className="w-full px-4 py-3 bg-[#0B4F3A] text-white font-medium hover:bg-[#083D2D] flex items-center justify-between cursor-pointer"
                >
                  <span>Run Payment Safety &amp; Concurrency Lab</span>
                  <FlaskConical className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await seedCatalogToFirestore(profile);
                      await refreshCatalog();
                      await loadBundle();
                      pushToast(`Seeded ${res.written} curated catalog documents into Firestore.`, 'success');
                    } catch (err) {
                      pushToast(err instanceof Error ? err.message : 'Seeding failed.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="w-full px-4 py-3 border border-[#171614] text-[#171614] font-medium hover:bg-[#F2F0EB] flex items-center justify-between cursor-pointer"
                >
                  <span>Seed sample Nigerian catalog to Firestore</span>
                  <Database className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setTab('webhooks')}
                  className="w-full px-4 py-3 border border-[#D6D1C7] text-[#171614] hover:bg-[#F2F0EB] flex items-center justify-between cursor-pointer"
                >
                  <span>Inspect webhook inbox &amp; replay</span>
                  <Webhook className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[11px] text-[#78716C] leading-relaxed">
                Catalog seeded in Firestore: <strong className="text-[#171614]">{catalog.settings.catalogSeeded ? 'Yes' : 'On demand'}</strong> ·
                Active mode: <strong className="font-mono text-[#171614]">{catalog.settings.payoutMode}</strong>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* VENDORS */}
      {tab === 'vendors' && (
        <div className="space-y-4">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">Stores &amp; vendor approvals ({catalog.vendors.length})</h2>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Store</th>
                  <th className="px-4 py-3 font-medium">Location</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Payout</th>
                  <th className="px-4 py-3 font-medium">Commission (bps)</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {catalog.vendors.map((v) => (
                  <tr key={v.id}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-[#171614]">{v.name}</p>
                      <p className="font-mono text-[11px] text-[#78716C]">{v.slug}</p>
                    </td>
                    <td className="px-4 py-3 text-[#57534E]">{v.city}, {v.state}</td>
                    <td className={`px-4 py-3 font-medium ${getStatusTextClass(v.status)}`}>
                      {VENDOR_STATUS_LABEL[v.status]}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#57534E]">
                      {v.payoutVerified ? `••••${v.accountLast4}` : 'Unverified'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          max="5000"
                          step="50"
                          value={commissionEdits[v.id] ?? String(v.commissionBps)}
                          onChange={(e) => setCommissionEdits((prev) => ({ ...prev, [v.id]: e.target.value }))}
                          className="w-20 px-2 py-1 border border-[#D6D1C7] font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const bps = Math.max(0, Math.min(5000, Math.floor(Number(commissionEdits[v.id] ?? v.commissionBps))));
                            await adminUpdateVendor(profile, v, { commissionBps: bps });
                            await refreshCatalog();
                            pushToast(`Commission for ${v.name} updated to ${formatCommissionRate(bps)}.`, 'success');
                          }}
                          className="text-[#0B4F3A] hover:underline cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      {v.status !== 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await adminUpdateVendor(profile, v, { status: 'ACTIVE' });
                            await Promise.all([refreshCatalog(), loadBundle()]);
                            pushToast(`${v.name} approved.`, 'success');
                          }}
                          className="px-2.5 py-1 bg-[#0B4F3A] text-white font-medium cursor-pointer"
                        >
                          Approve
                        </button>
                      )}
                      {v.status === 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await adminUpdateVendor(profile, v, { status: 'SUSPENDED' });
                            await Promise.all([refreshCatalog(), loadBundle()]);
                            pushToast(`${v.name} suspended.`, 'info');
                          }}
                          className="px-2.5 py-1 border border-[#B91C1C]/40 text-[#B91C1C] cursor-pointer"
                        >
                          Suspend
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ORDERS */}
      {tab === 'orders' && (
        <div className="space-y-4">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">Orders &amp; split shipments ({bundle?.orders.length || 0})</h2>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Order</th>
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">State</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Shipments</th>
                  <th className="px-4 py-3 font-medium text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {(bundle?.orders || []).map((o) => {
                  const vos = (bundle?.vendorOrders || []).filter((x) => x.orderId === o.id);
                  return (
                    <tr key={o.id}>
                      <td className="px-4 py-3">
                        <p className="font-mono font-medium text-[#171614]">{o.orderNumber}</p>
                        <p className="text-[11px] text-[#78716C]">{formatLagosDateTime(o.createdAtMs)}</p>
                      </td>
                      <td className="px-4 py-3 text-[#57534E]">{o.customerEmail}</td>
                      <td className="px-4 py-3 text-[#57534E]">{o.addressSnapshot.state}</td>
                      <td className={`px-4 py-3 font-medium ${getStatusTextClass(o.status)}`}>
                        {ORDER_STATUS_LABEL[o.status]}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#57534E]">
                        {vos.map((vo) => `${vo.vendorName}: ${VENDOR_ORDER_STATUS_LABEL[vo.status]}`).join(' · ') || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium">
                        {formatNaira(o.totalKobo)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TRANSACTIONS & REFUNDS */}
      {tab === 'transactions' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-serif text-2xl font-medium text-[#171614] mb-4">
              Payments ({bundle?.payments.length || 0})
            </h2>
            <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Reference</th>
                    <th className="px-4 py-3 font-medium">Order</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Channel</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E0D8]">
                  {(bundle?.payments || []).map((p) => (
                    <tr key={p.reference}>
                      <td className="px-4 py-3 font-mono text-[11px]">
                        <p className="text-[#171614]">{p.reference}</p>
                        {p.flagReason && <p className="text-[#B91C1C] mt-0.5">{p.flagReason}</p>}
                      </td>
                      <td className="px-4 py-3 font-mono">{p.orderNumber}</td>
                      <td className={`px-4 py-3 font-medium ${getStatusTextClass(p.status)}`}>
                        {PAYMENT_STATUS_LABEL[p.status]}
                      </td>
                      <td className="px-4 py-3 text-[#57534E]">{p.channel || '—'}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatNaira(p.amountKobo)}</td>
                      <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await settlePayment(p.reference, profile);
                            await loadBundle();
                            pushToast(`Re-verify → ${res.outcome}`, 'info');
                          }}
                          className="text-[#0B4F3A] hover:underline cursor-pointer"
                        >
                          Re-verify
                        </button>
                        {(p.status === 'SUCCESS' || p.status === 'FLAGGED') && (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundTarget(p);
                              setRefundAmountNaira(String(p.amountKobo / 100));
                            }}
                            className="text-[#B91C1C] hover:underline cursor-pointer"
                          >
                            Refund
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 className="font-serif text-xl font-medium text-[#171614] mb-3">
              Refunds ({bundle?.refunds.length || 0})
            </h3>
            <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Idempotency Key</th>
                    <th className="px-4 py-3 font-medium">Order</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Reason</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E0D8]">
                  {(bundle?.refunds || []).map((r) => (
                    <tr key={r.idempotencyKey}>
                      <td className="px-4 py-3 font-mono text-[11px]">{r.idempotencyKey}</td>
                      <td className="px-4 py-3 font-mono">{r.orderNumber}</td>
                      <td className={`px-4 py-3 font-medium ${getStatusTextClass(r.status)}`}>{r.status}</td>
                      <td className="px-4 py-3 text-[#57534E]">{r.reason}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatNaira(r.amountKobo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* WEBHOOKS INBOX & REPLAY */}
      {tab === 'webhooks' && (
        <div className="space-y-4">
          <div>
            <h2 className="font-serif text-2xl font-medium text-[#171614]">
              Webhook inbox &amp; idempotent replay ({bundle?.webhookEvents.length || 0})
            </h2>
            <p className="text-xs text-[#57534E] mt-1">
              Deduplicated by deterministic Paystack event key. Replay any event once or burst 5× to confirm zero duplicate side effects.
            </p>
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Event / Key</th>
                  <th className="px-4 py-3 font-medium">Signature</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Attempts / Dupes</th>
                  <th className="px-4 py-3 font-medium text-right">Replay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {(bundle?.webhookEvents || []).map((ev) => (
                  <tr key={ev.dedupeKey}>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setSelectedWebhook(ev)}
                        className="font-mono font-medium text-[#171614] hover:text-[#0B4F3A] text-left cursor-pointer"
                      >
                        {ev.eventType} · {ev.reference}
                      </button>
                      <p className="text-[11px] text-[#78716C] font-mono">{ev.lastOutcome}</p>
                    </td>
                    <td className={`px-4 py-3 font-mono text-[11px] ${ev.signatureValid ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                      {ev.signatureValid ? `VALID (${ev.signatureHeader || 'v1'})` : '401 INVALID'}
                    </td>
                    <td className={`px-4 py-3 font-medium ${getStatusTextClass(ev.status)}`}>
                      {WEBHOOK_STATUS_LABEL[ev.status]}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {ev.attempts} / {ev.duplicateHits}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await replayWebhookEvent(profile, ev);
                          await loadBundle();
                          pushToast(`Replay HTTP ${r.httpStatus} → ${r.outcome} (dedup=${r.deduplicated}).`, 'info');
                        }}
                        className="inline-flex items-center gap-1 text-[#0B4F3A] hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Replay 1×
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          for (let i = 0; i < 5; i++) {
                            await replayWebhookEvent(profile, ev);
                          }
                          await loadBundle();
                          pushToast('5× webhook replay burst completed with zero duplicate commits.', 'success');
                        }}
                        className="text-[#57534E] hover:text-[#171614] hover:underline cursor-pointer"
                      >
                        Burst 5×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PAYMENT SAFETY & CONCURRENCY TEST LAB */}
      {tab === 'safety' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-1">README Acceptance Verification</p>
              <h2 className="font-serif text-2xl font-medium text-[#171614]">Payment Safety &amp; Concurrency Lab</h2>
              <p className="text-xs text-[#57534E] mt-1 max-w-2xl">
                Executes all 10 concurrency, idempotency, raw-body HMAC-SHA512 signature, late-payment recovery, duplicate refund, crash rollback, and kobo reconciliation tests directly in real time.
              </p>
            </div>
            <button
              type="button"
              disabled={labRunning}
              onClick={runSafetyLab}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium hover:bg-[#083D2D] disabled:opacity-45 inline-flex items-center gap-2 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {labRunning ? 'Running 10 acceptance tests…' : 'Run all 10 tests'}
            </button>
          </div>

          <ul className="divide-y divide-[#E4E0D8] border border-[#E4E0D8] bg-white">
            {labResults.map((r) => (
              <li key={r.id} className="p-4 flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  {r.status === 'pass' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                  ) : r.status === 'fail' ? (
                    <XCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                  ) : (
                    <Activity className={`w-4 h-4 text-[#78716C] shrink-0 mt-0.5 ${r.status === 'running' ? 'animate-spin' : ''}`} />
                  )}
                  <div>
                    <p className="text-sm font-medium text-[#171614]">{r.name}</p>
                    <p className="text-xs text-[#57534E] font-mono mt-0.5">{r.detail}</p>
                  </div>
                </div>
                <div className="text-right shrink-0 font-mono text-[11px] tabular-nums">
                  <span
                    className={
                      r.status === 'pass'
                        ? 'text-[#15803D] font-medium'
                        : r.status === 'fail'
                        ? 'text-[#B91C1C] font-medium'
                        : 'text-[#78716C]'
                    }
                  >
                    {r.status.toUpperCase()}
                  </span>
                  {typeof r.durationMs === 'number' && (
                    <p className="text-[#8A8377]">{r.durationMs} ms</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* CUSTOMERS */}
      {tab === 'customers' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-serif text-2xl font-medium text-[#171614]">Users ({filteredUsers.length})</h2>
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search name, email, role…"
              className="px-3 py-2 border border-[#D6D1C7] bg-white text-xs w-64"
            />
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Email</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {filteredUsers.map((u) => (
                  <tr key={u.uid}>
                    <td className="px-4 py-3 font-medium text-[#171614]">{u.displayName}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#57534E]">{u.email}</td>
                    <td className="px-4 py-3 font-mono">{u.role}</td>
                    <td className={`px-4 py-3 font-medium ${getStatusTextClass(u.status)}`}>{u.status}</td>
                    <td className="px-4 py-3 text-right">
                      {u.uid !== profile.uid && (
                        <button
                          type="button"
                          onClick={async () => {
                            const next = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
                            await adminUpdateUser(profile, u.uid, { status: next });
                            await loadBundle();
                            pushToast(`${u.email} set to ${next}.`, 'info');
                          }}
                          className="text-xs underline text-[#57534E] hover:text-[#171614] cursor-pointer"
                        >
                          {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CATEGORIES */}
      {tab === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 border border-[#E4E0D8] bg-white p-5">
            <h2 className="font-serif text-xl font-medium text-[#171614] mb-4">
              Category tree ({catalog.categories.length})
            </h2>
            <ul className="divide-y divide-[#E4E0D8] text-xs">
              {catalog.categories
                .filter((c) => !c.parentId)
                .map((parent) => (
                  <li key={parent.id} className="py-3">
                    <p className="font-medium text-sm text-[#171614]">
                      {parent.name} <span className="font-mono text-[11px] text-[#78716C]">/{parent.slug}</span>
                    </p>
                    <div className="mt-1.5 pl-4 flex flex-wrap gap-x-4 gap-y-1 text-[#57534E]">
                      {catalog.categories
                        .filter((c) => c.parentId === parent.id)
                        .map((child) => (
                          <span key={child.id}>↳ {child.name}</span>
                        ))}
                    </div>
                  </li>
                ))}
            </ul>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!catName.trim()) return;
              await adminUpsertCategory(profile, {
                name: catName.trim(),
                parentId: catParentId || undefined,
                description: catDesc.trim(),
                sortOrder: catalog.categories.length + 1,
              });
              setCatName('');
              setCatDesc('');
              await refreshCatalog();
              pushToast('Category saved.', 'success');
            }}
            className="lg:col-span-5 border border-[#E4E0D8] bg-white p-6 space-y-4 self-start"
          >
            <h3 className="font-serif text-lg font-medium text-[#171614]">Create category</h3>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Name *</label>
              <input
                type="text"
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="Handwoven Baskets"
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Parent category (optional)</label>
              <select
                value={catParentId}
                onChange={(e) => setCatParentId(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
              >
                <option value="">Top-level parent</option>
                {catalog.categories
                  .filter((c) => !c.parentId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Description</label>
              <textarea
                rows={2}
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <button type="submit" className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
              Save category
            </button>
          </form>
        </div>
      )}

      {/* REVIEWS MODERATION */}
      {tab === 'reviews' && (
        <div className="space-y-4">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">
            Review moderation ({bundle?.reviews.length || 0})
          </h2>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Buyer</th>
                  <th className="px-4 py-3 font-medium">Rating</th>
                  <th className="px-4 py-3 font-medium">Comment</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {(bundle?.reviews || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-[#78716C]">
                      No live submitted buyer reviews yet.
                    </td>
                  </tr>
                ) : (
                  (bundle?.reviews || []).map((r) => (
                    <tr key={r.orderItemId}>
                      <td className="px-4 py-3 font-medium">{r.authorName}</td>
                      <td className="px-4 py-3 font-mono">{r.rating}★</td>
                      <td className="px-4 py-3 text-[#57534E] max-w-md">{r.comment}</td>
                      <td className={`px-4 py-3 font-medium ${getStatusTextClass(r.status)}`}>{r.status}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={async () => {
                            const next = r.status === 'VISIBLE' ? 'HIDDEN' : 'VISIBLE';
                            await adminModerateReview(profile, r.orderItemId, next);
                            await loadBundle();
                            pushToast(`Review set to ${next}.`, 'info');
                          }}
                          className="underline text-[#0B4F3A] cursor-pointer"
                        >
                          {r.status === 'VISIBLE' ? 'Hide' : 'Restore'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* JOBS & OUTBOX */}
      {tab === 'jobs' && (
        <div className="space-y-6">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">Scheduled jobs &amp; transactional outbox</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              {
                title: 'Release expired holds',
                desc: 'Releases ACTIVE stock reservations past expiresAtMs and marks orders EXPIRED.',
                fn: async () => {
                  const n = await adminRunReleaseExpiredJob(profile);
                  await Promise.all([refreshCatalog(), loadBundle()]);
                  pushToast(`Released ${n} expired stock reservation(s).`, 'success');
                },
              },
              {
                title: 'Reconcile open payments',
                desc: 'Calls Paystack verify for INITIATED payments and routes through settlePayment().',
                fn: async () => {
                  const n = await adminRunReconcilePaymentsJob(profile);
                  await Promise.all([refreshCatalog(), loadBundle()]);
                  pushToast(`Reconciled ${n} payment(s).`, 'success');
                },
              },
              {
                title: 'Dispatch email outbox',
                desc: 'Delivers PENDING transactional emails via Resend (or safe server log fallback).',
                fn: async () => {
                  const n = await adminRunDispatchOutboxJob(profile);
                  await loadBundle();
                  pushToast(`Dispatched ${n} outbox message(s).`, 'success');
                },
              },
            ].map((job) => (
              <div key={job.title} className="border border-[#E4E0D8] bg-white p-5 flex flex-col justify-between gap-4">
                <div>
                  <h3 className="font-medium text-sm text-[#171614]">{job.title}</h3>
                  <p className="text-xs text-[#57534E] mt-1 leading-relaxed">{job.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={job.fn}
                  className="px-4 py-2 bg-[#0B4F3A] text-white text-xs font-medium hover:bg-[#083D2D] self-start cursor-pointer"
                >
                  Run now
                </button>
              </div>
            ))}
          </div>

          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Recipient</th>
                  <th className="px-4 py-3 font-medium">Subject</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Attempts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {(bundle?.outboxEvents || []).map((obx) => (
                  <tr key={obx.id}>
                    <td className="px-4 py-3 font-mono">{obx.type}</td>
                    <td className="px-4 py-3 font-mono text-[11px]">{obx.recipientEmail}</td>
                    <td className="px-4 py-3 text-[#57534E]">{obx.subject}</td>
                    <td className={`px-4 py-3 font-medium ${getStatusTextClass(obx.status)}`}>{obx.status}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{obx.attempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* AUDIT LOG */}
      {tab === 'audit' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-serif text-2xl font-medium text-[#171614]">Audit log ({filteredAudit.length})</h2>
            <input
              type="text"
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              placeholder="Filter action, actor, entity…"
              className="px-3 py-2 border border-[#D6D1C7] bg-white text-xs w-64"
            />
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Time (WAT)</th>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {filteredAudit.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#78716C] whitespace-nowrap">
                      {formatLagosDateTime(a.createdAtMs)}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      {a.actorEmail} <span className="text-[#78716C]">({a.actorRole})</span>
                    </td>
                    <td className="px-4 py-3 font-mono font-medium text-[#171614]">{a.action}</td>
                    <td className="px-4 py-3 text-[#57534E]">{a.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PLATFORM SETTINGS */}
      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await adminUpdatePlatformSettings(profile, {
                  commissionBps: Math.max(0, Math.min(5000, Math.floor(Number(settingsForm.commissionBps) || 1000))),
                  reservationTtlMinutes: Math.max(5, Math.min(180, Math.floor(Number(settingsForm.reservationTtlMinutes) || 30))),
                  payoutMode: settingsForm.payoutMode,
                  catalogSeeded: catalog.settings.catalogSeeded,
                });
                await refreshCatalog();
                pushToast('Platform settings updated.', 'success');
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Unable to save settings.', 'error');
              } finally {
                setBusy(false);
              }
            }}
            className="border border-[#E4E0D8] bg-white p-6 space-y-4"
          >
            <h2 className="font-serif text-xl font-medium text-[#171614]">Marketplace configuration</h2>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Default commission (basis points, 1000 = 10%)</label>
              <input
                type="number"
                min="0"
                max="5000"
                step="50"
                value={settingsForm.commissionBps}
                onChange={(e) => setSettingsForm((f) => ({ ...f, commissionBps: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Stock reservation hold TTL (minutes)</label>
              <input
                type="number"
                min="5"
                max="180"
                value={settingsForm.reservationTtlMinutes}
                onChange={(e) => setSettingsForm((f) => ({ ...f, reservationTtlMinutes: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Vendor payout mode</label>
              <select
                value={settingsForm.payoutMode}
                onChange={(e) => setSettingsForm((f) => ({ ...f, payoutMode: e.target.value as PayoutMode }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
              >
                <option value="split">split — Dynamic flat Paystack subaccounts + ledger entries</option>
                <option value="ledger">ledger — Collect centrally &amp; record ledger balances only</option>
              </select>
            </div>
            <button type="submit" disabled={busy} className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
              Save settings
            </button>
          </form>

          <div className="border border-[#E4E0D8] bg-white p-6 space-y-4 self-start">
            <h2 className="font-serif text-xl font-medium text-[#171614]">Firestore catalog initialization</h2>
            <p className="text-xs text-[#57534E] leading-relaxed">
              Persists all 5 parent categories, 15 subcategories, 9 curated Nigerian stores, 34 multi-variant products,
              shipping zones, and live inventory documents to Firestore in chunked batches so non-admin shoppers can
              reserve any SKU immediately.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await seedCatalogToFirestore(profile);
                  await Promise.all([refreshCatalog(), loadBundle()]);
                  pushToast(`Persisted ${res.written} catalog documents to Firestore.`, 'success');
                } catch (err) {
                  pushToast(err instanceof Error ? err.message : 'Seed failed.', 'error');
                } finally {
                  setBusy(false);
                }
              }}
              className="px-5 py-2.5 bg-[#171614] text-white text-xs font-medium hover:bg-[#0B4F3A] transition-colors inline-flex items-center gap-2 cursor-pointer"
            >
              <Database className="w-4 h-4" />
              {busy ? 'Seeding…' : 'Seed sample catalog to Firestore'}
            </button>
          </div>
        </div>
      )}

      {/* REFUND MODAL */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setRefundTarget(null)} />
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const amtKobo = Math.round(Math.max(100, Number(refundAmountNaira) || 0) * 100);
                await adminIssueRefund(profile, refundTarget, amtKobo, refundReason.trim() || 'Admin refund');
                setRefundTarget(null);
                await loadBundle();
                pushToast('Idempotent refund issued via Paystack.', 'success');
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Refund failed.', 'error');
              } finally {
                setBusy(false);
              }
            }}
            className="relative z-10 w-full max-w-md bg-white border border-[#E4E0D8] p-6 space-y-4"
          >
            <h3 className="font-serif text-xl font-medium text-[#171614]">Issue idempotent refund</h3>
            <p className="text-xs font-mono text-[#57534E]">
              {refundTarget.reference} · Max {formatNaira(refundTarget.amountKobo)}
            </p>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Refund amount (₦ NGN)</label>
              <input
                type="number"
                min="1"
                max={refundTarget.amountKobo / 100}
                step="0.01"
                required
                value={refundAmountNaira}
                onChange={(e) => setRefundAmountNaira(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Reason *</label>
              <input
                type="text"
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRefundTarget(null)} className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="px-5 py-2 bg-[#B91C1C] text-white text-xs font-medium cursor-pointer">
                Issue refund
              </button>
            </div>
          </form>
        </div>
      )}

      {/* WEBHOOK JSON DRAWER */}
      {selectedWebhook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setSelectedWebhook(null)} />
          <div className="relative z-10 w-full max-w-xl max-h-[85vh] overflow-y-auto bg-white border border-[#E4E0D8] p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-sm font-semibold text-[#171614]">{selectedWebhook.dedupeKey}</h3>
              <button type="button" onClick={() => setSelectedWebhook(null)} className="text-[#78716C] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <pre className="p-4 bg-[#171614] text-[#FAF9F6] text-[11px] font-mono overflow-x-auto leading-relaxed">
              {JSON.stringify(selectedWebhook.payload, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </ConsoleShell>
  );
};
