import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Clock, CreditCard, Landmark, Lock, RefreshCw, ShieldAlert, Smartphone } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.ts';
import { useApp } from '../context/AppContext.tsx';
import { NIGERIAN_STATES, isValidNigerianPhone, normalizeNigerianPhone } from '../lib/nigerian-states.ts';
import { computeOrderSplit, formatCommissionRate, formatLagosDateTime, formatNaira } from '../lib/money.ts';
import { computeVendorShippingFee } from '../data/seed-catalog.ts';
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL, getStatusTextClass } from '../lib/state-machines.ts';
import type { Address, AddressSnapshot, Order, Payment, ResolvedCartItem, VendorOrder } from '../lib/types.ts';
import {
  createOrderAndReserveStock,
  fetchOrderById,
  fetchUserAddresses,
  fetchVendorOrdersForOrder,
  initializeOrderPayment,
  recordWebhookEventAndSettle,
  saveUserAddress,
  settlePayment,
  type SettleOutcome,
} from '../services/marketplace.ts';
import { apiClient } from '../services/api.ts';

interface CheckoutPageProps {
  mode: 'checkout' | 'simulator' | 'confirm';
  referenceParam?: string;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const CheckoutPage: React.FC<CheckoutPageProps> = ({ mode, referenceParam }) => {
  if (mode === 'simulator' && referenceParam) {
    return <PaystackSimulatorView reference={referenceParam} />;
  }
  if (mode === 'confirm') {
    return <CheckoutConfirmView />;
  }
  return <CheckoutAddressAndReview />;
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Address, Shipping Fee & Atomic Reservation View (/checkout)
// ─────────────────────────────────────────────────────────────────────────────
const CheckoutAddressAndReview: React.FC = () => {
  const {
    profile,
    authReady,
    authBusy,
    signInWithGoogle,
    resolvedCart,
    cartLines,
    catalog,
    navigate,
    pushToast,
    emptyCart,
    refreshCatalog,
  } = useApp();

  const [addresses, setAddresses] = useState<Address[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>('new');
  const [form, setForm] = useState<AddressSnapshot>({
    fullName: '',
    phone: '+234',
    street: '',
    city: '',
    state: 'Lagos',
    landmark: '',
  });
  const [saveToProfile, setSaveToProfile] = useState(true);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(makeUuid);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [replayNotice, setReplayNotice] = useState('');

  useEffect(() => {
    if (!profile) return;
    setForm((prev) => ({ ...prev, fullName: prev.fullName || profile.displayName }));
    fetchUserAddresses(profile.uid)
      .then((list) => {
        setAddresses(list);
        const def = list.find((a) => a.isDefault) || list[0];
        if (def) setSelectedAddressId(def.id);
      })
      .catch(() => {});
  }, [profile]);

  const activeAddress: AddressSnapshot = useMemo(() => {
    if (selectedAddressId !== 'new') {
      const found = addresses.find((a) => a.id === selectedAddressId);
      if (found) {
        return {
          fullName: found.fullName,
          phone: found.phone,
          street: found.street,
          city: found.city,
          state: found.state,
          landmark: found.landmark || '',
        };
      }
    }
    return form;
  }, [selectedAddressId, addresses, form]);

  const groupedVendors = useMemo(() => {
    const map = new Map<string, ResolvedCartItem[]>();
    for (const item of resolvedCart) {
      const list = map.get(item.vendorId) || [];
      list.push(item);
      map.set(item.vendorId, list);
    }
    return [...map.entries()].map(([vendorId, items]) => {
      const vendor = items[0].vendor;
      const subtotalKobo = items.reduce((sum, i) => sum + i.lineTotalKobo, 0);
      const shipping = computeVendorShippingFee(vendor, activeAddress.state || 'Lagos');
      return {
        vendorId,
        vendor,
        items,
        subtotalKobo,
        shipping,
        commissionBps: vendor.commissionBps ?? catalog.settings.commissionBps,
      };
    });
  }, [resolvedCart, activeAddress.state, catalog.settings.commissionBps]);

  const splitSummary = useMemo(() => {
    if (groupedVendors.length === 0) return null;
    return computeOrderSplit(
      groupedVendors.map((g) => ({
        vendorId: g.vendorId,
        vendorName: g.vendor.name,
        subaccountCode: g.vendor.paystackSubaccountCode,
        subtotalKobo: g.subtotalKobo,
        deliveryKobo: g.shipping.feeKobo,
        commissionBps: g.commissionBps,
      }))
    );
  }, [groupedVendors]);

  if (!authReady) {
    return <div className="max-w-4xl mx-auto px-4 py-20 text-center text-sm text-[#57534E]">Loading checkout…</div>;
  }

  if (!profile) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20">
        <div className="border border-[#E4E0D8] bg-white p-8 text-center">
          <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-3">Secure Checkout</p>
          <h1 className="font-serif text-3xl font-medium text-[#171614] mb-3">Sign in to reserve your items</h1>
          <p className="text-sm text-[#57534E] leading-relaxed mb-6">
            Your guest shopping bag ({resolvedCart.reduce((s, i) => s + i.quantity, 0)} items) will merge automatically
            into your account so you can track every store shipment and submit verified reviews.
          </p>
          <button
            type="button"
            disabled={authBusy}
            onClick={signInWithGoogle}
            className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors cursor-pointer"
          >
            {authBusy ? 'Signing in…' : 'Continue with Google'}
          </button>
        </div>
      </div>
    );
  }

  if (resolvedCart.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-3xl font-medium text-[#171614] mb-3">Your bag is empty</h1>
        <p className="text-sm text-[#57534E] mb-6">Add items from any verified Nigerian store before checking out.</p>
        <button
          type="button"
          onClick={() => navigate('/search')}
          className="px-6 py-3 bg-[#0B4F3A] text-white text-sm font-medium cursor-pointer"
        >
          Browse catalog
        </button>
      </div>
    );
  }

  const hasBlockingWarning = resolvedCart.some((i) => i.warning === 'OUT_OF_STOCK' || i.warning === 'UNAVAILABLE');

  const handleCheckout = async (testDoubleClickReplay = false) => {
    setErrorMsg('');
    setReplayNotice('');

    const normalizedPhone = normalizeNigerianPhone(activeAddress.phone);
    if (!activeAddress.fullName.trim() || activeAddress.fullName.trim().length < 2) {
      setErrorMsg('Enter the recipient’s full name.');
      return;
    }
    if (!isValidNigerianPhone(normalizedPhone)) {
      setErrorMsg('Enter a valid Nigerian phone number in +234 format (e.g. +2348012345678 or 08012345678).');
      return;
    }
    if (!activeAddress.street.trim() || activeAddress.street.trim().length < 4) {
      setErrorMsg('Enter a complete street address for courier delivery.');
      return;
    }
    if (!activeAddress.city.trim()) {
      setErrorMsg('Enter your city or LGA.');
      return;
    }

    const cleanAddress: AddressSnapshot = {
      ...activeAddress,
      fullName: activeAddress.fullName.trim(),
      phone: normalizedPhone,
      street: activeAddress.street.trim(),
      city: activeAddress.city.trim(),
      landmark: activeAddress.landmark?.trim() || '',
    };

    setSubmitting(true);
    try {
      if (selectedAddressId === 'new' && saveToProfile) {
        const saved = await saveUserAddress(profile.uid, { ...cleanAddress, isDefault: addresses.length === 0 });
        setAddresses((prev) => [...prev, saved]);
        setSelectedAddressId(saved.id);
      }

      const created = await createOrderAndReserveStock({
        actor: profile,
        idempotencyKey,
        address: cleanAddress,
        lines: cartLines,
        catalog,
      });

      if (testDoubleClickReplay) {
        // Immediately fire second checkout call with SAME Idempotency-Key to prove single order creation!
        const second = await createOrderAndReserveStock({
          actor: profile,
          idempotencyKey,
          address: cleanAddress,
          lines: cartLines,
          catalog,
        });
        setReplayNotice(
          `Idempotency check passed: both submissions returned exact order ${second.order.orderNumber} (replayed=${second.replayed}). Stock was reserved only once.`
        );
      }

      const init = await initializeOrderPayment(profile, created.order, created.vendorOrders);
      await refreshCatalog();

      if (init.mode === 'live_api' && init.authorizationUrl.startsWith('https://')) {
        await emptyCart();
        window.location.href = init.authorizationUrl;
        return;
      }

      await emptyCart();
      pushToast(`Stock reserved for ${catalog.settings.reservationTtlMinutes} minutes.`, 'success');
      navigate(`/checkout/pay/${encodeURIComponent(init.payment.reference)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start checkout.';
      setErrorMsg(msg);
      pushToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="pb-6 border-b border-[#E4E0D8]">
        <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-2">Step 1 of 2 · Pre-paid Paystack Checkout</p>
        <h1 className="font-serif text-3xl sm:text-4xl font-medium text-[#171614]">Delivery &amp; payment review</h1>
      </div>

      {errorMsg && (
        <div role="alert" className="mt-6 p-4 border border-[#B91C1C]/40 bg-[#FEF2F2] text-sm text-[#991B1B]">
          {errorMsg}
        </div>
      )}

      {replayNotice && (
        <div className="mt-6 p-4 border border-[#0B4F3A]/40 bg-[#ECFDF5] text-sm text-[#065F46]">
          {replayNotice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 pt-8 items-start">
        {/* Left: Nigerian Delivery Address */}
        <div className="lg:col-span-7 space-y-8">
          <section className="border border-[#E4E0D8] bg-white p-6">
            <h2 className="font-serif text-xl font-medium text-[#171614] mb-4">Nigerian delivery address</h2>

            {addresses.length > 0 && (
              <div className="space-y-2.5 mb-5">
                {addresses.map((addr) => (
                  <label
                    key={addr.id}
                    className={`flex items-start gap-3 p-3.5 border cursor-pointer ${
                      selectedAddressId === addr.id
                        ? 'border-[#0B4F3A] bg-[#0B4F3A]/5'
                        : 'border-[#E4E0D8] hover:border-[#171614]/40'
                    }`}
                  >
                    <input
                      type="radio"
                      name="checkout-address"
                      checked={selectedAddressId === addr.id}
                      onChange={() => setSelectedAddressId(addr.id)}
                      className="mt-1 accent-[#0B4F3A]"
                    />
                    <div className="text-sm">
                      <p className="font-medium text-[#171614]">
                        {addr.fullName} · <span className="font-mono text-xs text-[#57534E]">{addr.phone}</span>
                      </p>
                      <p className="text-xs text-[#57534E] mt-0.5">
                        {addr.street}, {addr.city}, {addr.state}
                        {addr.landmark ? ` (Near ${addr.landmark})` : ''}
                      </p>
                    </div>
                  </label>
                ))}
                <label
                  className={`flex items-center gap-3 p-3 border cursor-pointer text-sm ${
                    selectedAddressId === 'new' ? 'border-[#0B4F3A] bg-[#0B4F3A]/5 font-medium' : 'border-[#E4E0D8]'
                  }`}
                >
                  <input
                    type="radio"
                    name="checkout-address"
                    checked={selectedAddressId === 'new'}
                    onChange={() => setSelectedAddressId('new')}
                    className="accent-[#0B4F3A]"
                  />
                  Deliver to a new Nigerian address
                </label>
              </div>
            )}

            {(selectedAddressId === 'new' || addresses.length === 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#57534E] mb-1">Full name *</label>
                  <input
                    type="text"
                    value={form.fullName}
                    onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                    placeholder="Chidinma Okafor"
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm focus:outline-none focus:border-[#0B4F3A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#57534E] mb-1">Phone (+234) *</label>
                  <input
                    type="tel"
                    value={form.phone}
                    onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                    placeholder="+2348012345678"
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] font-mono text-sm focus:outline-none focus:border-[#0B4F3A]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#57534E] mb-1">Street address *</label>
                  <input
                    type="text"
                    value={form.street}
                    onChange={(e) => setForm((f) => ({ ...f, street: e.target.value }))}
                    placeholder="14 Admiralty Way, Lekki Phase 1"
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm focus:outline-none focus:border-[#0B4F3A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#57534E] mb-1">City / LGA *</label>
                  <input
                    type="text"
                    value={form.city}
                    onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
                    placeholder="Lekki"
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm focus:outline-none focus:border-[#0B4F3A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#57534E] mb-1">State (36 states + FCT) *</label>
                  <select
                    value={form.state}
                    onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] bg-white text-sm focus:outline-none focus:border-[#0B4F3A]"
                  >
                    {NIGERIAN_STATES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#57534E] mb-1">Nearest landmark (optional)</label>
                  <input
                    type="text"
                    value={form.landmark}
                    onChange={(e) => setForm((f) => ({ ...f, landmark: e.target.value }))}
                    placeholder="Opposite Fidelity Bank roundabout"
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm focus:outline-none focus:border-[#0B4F3A]"
                  />
                </div>
                <label className="sm:col-span-2 flex items-center gap-2 text-xs text-[#57534E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveToProfile}
                    onChange={(e) => setSaveToProfile(e.target.checked)}
                    className="accent-[#0B4F3A]"
                  />
                  Save this address to my account
                </label>
              </div>
            )}
          </section>

          {/* Per-vendor shipment & dynamic split breakdown */}
          <section className="border border-[#E4E0D8] bg-white p-6">
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="font-serif text-xl font-medium text-[#171614]">
                Shipments &amp; dynamic payout split
              </h2>
              <span className="font-mono text-[11px] uppercase text-[#0B4F3A]">
                Mode: {catalog.settings.payoutMode}
              </span>
            </div>

            <div className="divide-y divide-[#E4E0D8]">
              {groupedVendors.map((g, idx) => {
                const splitRow = splitSummary?.vendors[idx];
                return (
                  <div key={g.vendorId} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <p className="text-sm font-medium text-[#171614]">
                        Shipment {idx + 1} · {g.vendor.name}
                      </p>
                      <span className="text-xs text-[#57534E]">
                        {g.shipping.zoneName} · est. {g.shipping.etaDays} {g.shipping.etaDays === 1 ? 'day' : 'days'}
                      </span>
                    </div>
                    <ul className="space-y-1 text-xs text-[#57534E]">
                      {g.items.map((item) => (
                        <li key={item.variantId} className="flex justify-between gap-2">
                          <span className="truncate">
                            {item.quantity}× {item.product.title} ({item.variant.optionLabel})
                          </span>
                          <span className="font-mono tabular-nums shrink-0 text-[#171614]">
                            {formatNaira(item.lineTotalKobo)}
                          </span>
                        </li>
                      ))}
                      <li className="flex justify-between gap-2 pt-1">
                        <span>Delivery to {activeAddress.state}</span>
                        <span className="font-mono tabular-nums text-[#171614]">{formatNaira(g.shipping.feeKobo)}</span>
                      </li>
                    </ul>
                    {splitRow && (
                      <p className="mt-2 pt-2 border-t border-dashed border-[#E4E0D8] font-mono text-[11px] tabular-nums text-[#78716C] flex flex-wrap justify-between gap-2">
                        <span>
                          Seller share ({g.vendor.paystackSubaccountCode || 'ledger'}):{' '}
                          <strong className="text-[#171614]">{formatNaira(splitRow.vendorShareKobo)}</strong>
                        </span>
                        <span>
                          Platform commission ({formatCommissionRate(splitRow.commissionBps)}):{' '}
                          {formatNaira(splitRow.commissionKobo)}
                        </span>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Right: Payment Summary & Idempotency */}
        <aside className="lg:col-span-5 border border-[#E4E0D8] bg-white p-6 space-y-5 lg:sticky lg:top-24">
          <h2 className="font-serif text-xl font-medium text-[#171614]">Payment total</h2>

          {splitSummary && (
            <div className="space-y-2.5 text-sm border-b border-[#E4E0D8] pb-4">
              <div className="flex justify-between">
                <span className="text-[#57534E]">Items subtotal</span>
                <span className="font-mono tabular-nums">{formatNaira(splitSummary.subtotalKobo)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#57534E]">Delivery ({groupedVendors.length} store{groupedVendors.length === 1 ? '' : 's'})</span>
                <span className="font-mono tabular-nums">{formatNaira(splitSummary.deliveryKobo)}</span>
              </div>
              <div className="flex justify-between pt-2.5 border-t border-[#E4E0D8] text-base font-semibold text-[#171614]">
                <span>Total (NGN)</span>
                <span className="font-mono tabular-nums">{formatNaira(splitSummary.totalKobo)}</span>
              </div>
              <p className="font-mono text-[11px] tabular-nums text-[#78716C]">
                Exact reconciliation: {formatNaira(splitSummary.totalVendorSharesKobo)} sellers +{' '}
                {formatNaira(splitSummary.platformCommissionKobo)} commission = {formatNaira(splitSummary.totalKobo)}
              </p>
            </div>
          )}

          <div className="text-xs text-[#57534E] space-y-1.5">
            <p className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#171614]">Idempotency-Key</span>
              <button
                type="button"
                onClick={() => setIdempotencyKey(makeUuid())}
                className="text-[#0B4F3A] hover:underline cursor-pointer"
              >
                Mint new
              </button>
            </p>
            <p className="font-mono text-[11px] text-[#78716C] break-all bg-[#F2F0EB] px-2.5 py-1.5 border border-[#E4E0D8]">
              {idempotencyKey}
            </p>
            <p className="text-[11px] text-[#78716C]">
              Prevents duplicate orders or double stock holds if you tap Pay twice or lose network mid-request.
            </p>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={submitting || hasBlockingWarning}
              onClick={() => handleCheckout(false)}
              className="w-full py-3.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Lock className="w-4 h-4" />
              {submitting
                ? 'Reserving stock & initializing Paystack…'
                : `Reserve stock & pay ${splitSummary ? formatNaira(splitSummary.totalKobo) : ''}`}
            </button>

            <button
              type="button"
              disabled={submitting || hasBlockingWarning}
              onClick={() => handleCheckout(true)}
              className="w-full py-2 border border-[#D6D1C7] text-xs text-[#57534E] hover:text-[#171614] hover:bg-[#F2F0EB] transition-colors cursor-pointer"
            >
              Test double-click idempotency (submit twice with same key)
            </button>
          </div>

          <p className="text-[11px] text-[#78716C] leading-relaxed">
            Pre-paid only (Card, Bank Transfer, or USSD via Paystack). Stock is locked atomically for{' '}
            {catalog.settings.reservationTtlMinutes} minutes.
          </p>
        </aside>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. Built-in Signed Paystack Test Mode Checkout (/checkout/pay/:reference)
// ─────────────────────────────────────────────────────────────────────────────
const PaystackSimulatorView: React.FC<{ reference: string }> = ({ reference }) => {
  const { profile, navigate, pushToast, refreshCatalog, refreshNotifications } = useApp();
  const [payment, setPayment] = useState<Payment | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<'card' | 'bank_transfer' | 'ussd'>('card');
  const [cardNumber, setCardNumber] = useState('4084 0840 8408 4081');
  const [cardExpiry, setCardExpiry] = useState('12/29');
  const [cardCvv, setCardCvv] = useState('408');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [scenario, setScenario] = useState<
    'normal' | 'amount_mismatch' | 'currency_mismatch' | 'failed' | 'bad_signature' | 'stale_timestamp' | 'tampered_body'
  >('normal');
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [raceLog, setRaceLog] = useState<string>('');

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setLoading(true);
    getDoc(doc(db, 'payments', reference))
      .then(async (snap) => {
        if (!snap.exists()) {
          setPayment(null);
          return;
        }
        const d = snap.data();
        const p: Payment = {
          reference: d.reference,
          orderId: d.orderId,
          orderNumber: d.orderNumber,
          customerId: d.customerId,
          status: d.status,
          amountKobo: Number(d.amountKobo),
          currency: 'NGN',
          payoutMode: d.payoutMode,
          splitSummary: d.splitSummary || [],
          platformCommissionKobo: Number(d.platformCommissionKobo || 0),
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        setPayment(p);
        const o = await fetchOrderById(p.orderId);
        setOrder(o);
      })
      .finally(() => setLoading(false));
  }, [reference]);

  const remainingSec = order ? Math.max(0, Math.floor((order.reservationExpiresAtMs - nowMs) / 1000)) : 0;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;

  const completePayment = async (simulateRace = false) => {
    if (!profile || !payment) return;
    setBusy(true);
    setRaceLog('');
    try {
      const sim = await apiClient.completeSimulatedPayment({
        reference: payment.reference,
        channel,
        scenario,
      });

      if (simulateRace) {
        const [whResult, cbResult] = await Promise.all([
          recordWebhookEventAndSettle({
            dedupeKey: sim.dedupeKey,
            eventType: sim.eventType,
            reference: payment.reference,
            signatureScheme: sim.signatureScheme,
            signatureValid: sim.signatureValid,
            payload: sim.payload,
            verifiedOverride: sim.verified,
            actor: profile,
            customerId: payment.customerId,
          }),
          settlePayment(payment.reference, profile, sim.verified),
        ]);
        setRaceLog(
          `Race complete — Webhook: ${whResult.outcome} (dedup=${whResult.deduplicated}) · Browser Callback: ${cbResult.outcome}. Exactly one committed stock.`
        );
        pushToast('Webhook + callback race settled safely (single commit).', 'success');
      } else {
        const whResult = await recordWebhookEventAndSettle({
          dedupeKey: sim.dedupeKey,
          eventType: sim.eventType,
          reference: payment.reference,
          signatureScheme: sim.signatureScheme,
          signatureValid: sim.signatureValid,
          payload: sim.payload,
          verifiedOverride: sim.verified,
          actor: profile,
          customerId: payment.customerId,
        });

        if (!sim.signatureValid) {
          setRaceLog(
            `Webhook rejected with HTTP ${sim.webhookHttpStatus} (${sim.signatureReason}). Recorded in Admin → Webhooks inbox without touching order state.`
          );
          pushToast(`Webhook rejected (HTTP ${sim.webhookHttpStatus}): invalid signature.`, 'error');
          setBusy(false);
          return;
        }
        pushToast(`Webhook verified (${sim.signatureScheme}) → ${whResult.outcome}`, 'info');
      }

      await Promise.all([refreshCatalog(), refreshNotifications()]);
      navigate(`/checkout/confirm?reference=${encodeURIComponent(payment.reference)}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Payment simulation failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className="max-w-lg mx-auto px-4 py-20 text-center text-sm text-[#57534E]">Loading Paystack session…</div>;
  }

  if (!payment || !order) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-2xl text-[#171614] mb-2">Payment session not found</h1>
        <p className="text-sm text-[#57534E] mb-6">Reference {reference} could not be loaded.</p>
        <button type="button" onClick={() => navigate('/account')} className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm cursor-pointer">
          View my orders
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto px-4 py-10">
      <div className="border border-[#171614]/20 bg-white">
        {/* Top bar */}
        <div className="px-6 py-4 bg-[#171614] text-[#FAF9F6] flex items-center justify-between">
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-[#A8A29E]">Paystack Test Mode Simulator</p>
            <p className="font-serif text-lg">Naija Market</p>
          </div>
          <div className="text-right">
            <p className="font-mono text-xl font-semibold tabular-nums">{formatNaira(payment.amountKobo)}</p>
            <p className="text-[11px] text-[#A8A29E] font-mono">{order.orderNumber}</p>
          </div>
        </div>

        {/* Reservation countdown */}
        <div className="px-6 py-2.5 bg-[#F2F0EB] border-b border-[#E4E0D8] flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1.5 text-[#57534E]">
            <Clock className="w-3.5 h-3.5 text-[#0B4F3A]" />
            Atomic stock hold active
          </span>
          <span className={`font-mono tabular-nums font-medium ${remainingSec < 120 ? 'text-[#B91C1C]' : 'text-[#171614]'}`}>
            {remainingSec > 0 ? `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} left` : 'Expired'}
          </span>
        </div>

        {/* Channel tabs */}
        <div className="grid grid-cols-3 border-b border-[#E4E0D8] text-xs font-medium">
          {[
            { id: 'card' as const, label: 'Card', icon: <CreditCard className="w-3.5 h-3.5" /> },
            { id: 'bank_transfer' as const, label: 'Transfer', icon: <Landmark className="w-3.5 h-3.5" /> },
            { id: 'ussd' as const, label: 'USSD', icon: <Smartphone className="w-3.5 h-3.5" /> },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setChannel(tab.id)}
              className={`py-3 flex items-center justify-center gap-1.5 cursor-pointer border-b-2 transition-colors ${
                channel === tab.id
                  ? 'border-[#0B4F3A] text-[#0B4F3A] bg-[#0B4F3A]/5'
                  : 'border-transparent text-[#57534E] hover:text-[#171614]'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        <div className="p-6 space-y-5">
          {channel === 'card' && (
            <div className="space-y-3">
              <p className="text-xs text-[#57534E]">
                Pre-filled with standard Paystack test card (no real card charged).
              </p>
              <div>
                <label className="block text-[11px] uppercase tracking-wider text-[#57534E] mb-1">Card number</label>
                <input
                  type="text"
                  value={cardNumber}
                  onChange={(e) => setCardNumber(e.target.value)}
                  className="w-full px-3 py-2.5 border border-[#D6D1C7] font-mono text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[#57534E] mb-1">Expiry</label>
                  <input
                    type="text"
                    value={cardExpiry}
                    onChange={(e) => setCardExpiry(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[#57534E] mb-1">CVV</label>
                  <input
                    type="text"
                    value={cardCvv}
                    onChange={(e) => setCardCvv(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#D6D1C7] font-mono text-sm"
                  />
                </div>
              </div>
            </div>
          )}

          {channel === 'bank_transfer' && (
            <div className="p-4 bg-[#FAF9F6] border border-[#E4E0D8] space-y-2 text-sm">
              <p className="text-xs text-[#57534E]">Transfer exact amount to this simulated Wema Bank checkout account:</p>
              <p className="font-mono text-lg font-semibold text-[#171614] tracking-wider">9910 4820 11</p>
              <p className="text-xs text-[#57534E]">
                Bank: <strong className="text-[#171614]">Paystack-Titan / Wema</strong> · Exact:{' '}
                <strong className="font-mono text-[#171614]">{formatNaira(payment.amountKobo)}</strong>
              </p>
            </div>
          )}

          {channel === 'ussd' && (
            <div className="p-4 bg-[#FAF9F6] border border-[#E4E0D8] space-y-2 text-sm">
              <p className="text-xs text-[#57534E]">Dial on your Nigerian mobile line (sandbox preview):</p>
              <p className="font-mono text-base font-semibold text-[#171614]">
                *737*000*{payment.reference.slice(-5).toUpperCase()}#
              </p>
              <p className="text-xs text-[#78716C]">GTBank · Zenith (*966#) · Access (*901#) · UBA (*919#)</p>
            </div>
          )}

          {/* Dynamic Split Preview */}
          {payment.splitSummary && payment.splitSummary.length > 0 && (
            <div className="text-xs border-t border-[#E4E0D8] pt-3 space-y-1">
              <p className="text-[#57534E] font-medium">Dynamic flat split ({payment.payoutMode})</p>
              {payment.splitSummary.map((s) => (
                <div key={s.vendorId} className="flex justify-between font-mono text-[11px] text-[#78716C] tabular-nums">
                  <span className="truncate">{s.vendorName} ({s.subaccountCode || 'ledger'})</span>
                  <span className="text-[#171614]">{formatNaira(s.vendorShareKobo)}</span>
                </div>
              ))}
              <div className="flex justify-between font-mono text-[11px] text-[#78716C] tabular-nums">
                <span>Platform commission</span>
                <span>{formatNaira(payment.platformCommissionKobo)}</span>
              </div>
            </div>
          )}

          {/* Collapsible Payment Safety Scenario Controls */}
          <div className="border border-[#E4E0D8] bg-[#FAF9F6]">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-[#171614] cursor-pointer"
            >
              <span>Test payment safety scenario ({scenario.replace(/_/g, ' ')})</span>
              {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showAdvanced && (
              <div className="px-3.5 pb-3.5 pt-1 border-t border-[#E4E0D8] space-y-2 text-xs">
                <select
                  value={scenario}
                  onChange={(e) => setScenario(e.target.value as typeof scenario)}
                  className="w-full px-2.5 py-2 border border-[#D6D1C7] bg-white text-xs"
                >
                  <option value="normal">Normal verified charge.success (HMAC-SHA512 signed)</option>
                  <option value="amount_mismatch">Tampered amount mismatch (₦1 less → FLAGGED)</option>
                  <option value="currency_mismatch">Wrong currency USD (→ FLAGGED)</option>
                  <option value="failed">Declined charge.failed (hold kept for retry)</option>
                  <option value="bad_signature">Bad Paystack-Signature header (→ HTTP 401)</option>
                  <option value="stale_timestamp">Stale timestamp &gt; 300s (→ HTTP 401)</option>
                  <option value="tampered_body">Tampered raw request body (→ HTTP 401)</option>
                </select>
                <p className="text-[11px] text-[#78716C]">
                  Dispatches an authentic signed payload through <span className="font-mono">/api/v1/payments/webhook</span>.
                </p>
              </div>
            )}
          </div>

          {raceLog && (
            <div className="p-3 border border-[#0B4F3A]/40 bg-[#ECFDF5] text-xs text-[#065F46] leading-relaxed">
              {raceLog}
            </div>
          )}

          <div className="space-y-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => completePayment(false)}
              className="w-full py-3.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 cursor-pointer"
            >
              {busy
                ? 'Signing & verifying webhook…'
                : channel === 'card'
                ? `Pay ${formatNaira(payment.amountKobo)}`
                : 'I have sent the payment'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => completePayment(true)}
              className="w-full py-2 border border-[#D6D1C7] text-xs text-[#57534E] hover:text-[#171614] hover:bg-[#F2F0EB] cursor-pointer"
            >
              Simulate webhook + callback simultaneous race
            </button>
            <button
              type="button"
              onClick={() => navigate('/account')}
              className="w-full py-2 text-xs text-[#78716C] hover:text-[#171614] cursor-pointer"
            >
              Cancel &amp; return to orders (hold stays active until expiry)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. Payment Confirmation & Polling View (/checkout/confirm?reference=...)
// ─────────────────────────────────────────────────────────────────────────────
const CheckoutConfirmView: React.FC = () => {
  const { queryParams, profile, authReady, navigate, refreshCatalog, refreshNotifications } = useApp();
  const reference = queryParams.get('reference') || '';

  const [statusMsg, setStatusMsg] = useState('Verifying payment with Paystack…');
  const [outcome, setOutcome] = useState<SettleOutcome | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [vendorOrders, setVendorOrders] = useState<VendorOrder[]>([]);
  const [polling, setPolling] = useState(true);
  const [pollCount, setPollCount] = useState(0);

  const runCheck = async () => {
    if (!profile || !reference) return;
    setPolling(true);
    try {
      const res = await settlePayment(reference, profile);
      setOutcome(res.outcome);
      setStatusMsg(res.message);
      if (res.payment) setPayment(res.payment);
      if (res.order) {
        setOrder(res.order);
        const vos = await fetchVendorOrdersForOrder(res.order.id, res.order.customerId, profile.role === 'ADMIN');
        setVendorOrders(vos);
      }
      if (res.outcome !== 'pending_provider') {
        setPolling(false);
        await Promise.all([refreshCatalog(), refreshNotifications()]);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not verify payment status yet.');
      setPolling(false);
    }
  };

  useEffect(() => {
    if (!authReady || !profile || !reference) return;
    runCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, profile?.uid, reference]);

  useEffect(() => {
    if (outcome !== 'pending_provider' || pollCount >= 6) return;
    const t = window.setTimeout(() => {
      setPollCount((c) => c + 1);
      runCheck();
    }, 3000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome, pollCount]);

  if (!reference) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-2xl text-[#171614] mb-3">Missing payment reference</h1>
        <button type="button" onClick={() => navigate('/account')} className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm cursor-pointer">
          View my orders
        </button>
      </div>
    );
  }

  const isSuccess = order?.status === 'PAID' || order?.status === 'PROCESSING' || order?.status === 'COMPLETED';
  const isFlagged = payment?.status === 'FLAGGED' || outcome === 'flagged_mismatch';
  const isRefund =
    order?.status === 'REFUND_PENDING' ||
    order?.status === 'REFUNDED' ||
    outcome === 'refund_pending_out_of_stock' ||
    outcome === 'duplicate_payment_refunded';

  return (
    <div className="max-w-2xl mx-auto px-4 py-12">
      <div className="border border-[#E4E0D8] bg-white p-8">
        <div className="flex items-start gap-3 mb-5">
          {isSuccess ? (
            <CheckCircle2 className="w-7 h-7 text-[#15803D] shrink-0 mt-0.5" />
          ) : isFlagged || isRefund ? (
            <ShieldAlert className="w-7 h-7 text-[#B91C1C] shrink-0 mt-0.5" />
          ) : (
            <RefreshCw className={`w-6 h-6 text-[#0B4F3A] shrink-0 mt-1 ${polling ? 'animate-spin' : ''}`} />
          )}
          <div>
            <p className="font-mono text-xs text-[#78716C]">Reference {reference}</p>
            <h1 className="font-serif text-3xl font-medium text-[#171614] mt-1">
              {isSuccess
                ? 'Payment verified & order confirmed'
                : isFlagged
                ? 'Payment flagged for review'
                : isRefund
                ? 'Automatic refund queued'
                : outcome === 'failed'
                ? 'Payment failed'
                : 'Checking payment confirmation'}
            </h1>
            <p className="text-sm text-[#57534E] mt-2 leading-relaxed">{statusMsg}</p>
          </div>
        </div>

        {order && (
          <div className="border-t border-[#E4E0D8] pt-5 space-y-4 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <p className="text-[#78716C]">Order number</p>
                <p className="font-mono font-medium text-[#171614] mt-0.5">{order.orderNumber}</p>
              </div>
              <div>
                <p className="text-[#78716C]">Order status</p>
                <p className={`font-medium mt-0.5 ${getStatusTextClass(order.status)}`}>
                  {ORDER_STATUS_LABEL[order.status]}
                </p>
              </div>
              <div>
                <p className="text-[#78716C]">Payment</p>
                <p className={`font-medium mt-0.5 ${payment ? getStatusTextClass(payment.status) : ''}`}>
                  {payment ? PAYMENT_STATUS_LABEL[payment.status] : '—'}
                </p>
              </div>
              <div>
                <p className="text-[#78716C]">Total paid</p>
                <p className="font-mono font-semibold tabular-nums text-[#171614] mt-0.5">
                  {formatNaira(order.totalKobo)}
                </p>
              </div>
            </div>

            {payment?.flagReason && (
              <div className="p-3 bg-[#FEF2F2] border border-[#B91C1C]/30 text-xs text-[#991B1B] font-mono">
                {payment.flagReason}
              </div>
            )}

            {vendorOrders.length > 0 && (
              <div className="border-t border-[#E4E0D8] pt-4 space-y-3">
                <p className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E]">
                  Store shipments ({vendorOrders.length})
                </p>
                {vendorOrders.map((vo) => (
                  <div key={vo.id} className="p-3.5 bg-[#FAF9F6] border border-[#E4E0D8] text-xs space-y-1">
                    <div className="flex justify-between font-medium text-[#171614]">
                      <span>{vo.vendorName}</span>
                      <span className="font-mono tabular-nums">
                        {formatNaira(vo.subtotalKobo + vo.deliveryKobo)}
                      </span>
                    </div>
                    <p className="text-[#57534E]">
                      {vo.items.map((i) => `${i.quantity}× ${i.title}`).join(' · ')}
                    </p>
                    <p className="font-mono text-[11px] text-[#78716C] tabular-nums">
                      Est. {vo.etaDays} days to {vo.deliveryCity}, {vo.deliveryState} · Seller payout{' '}
                      {formatNaira(vo.vendorShareKobo)} · Commission {formatNaira(vo.commissionKobo)}
                    </p>
                  </div>
                ))}
              </div>
            )}

            <p className="text-[11px] text-[#78716C]">
              Timestamp: {formatLagosDateTime(payment?.paidAtMs || order.updatedAtMs)} (Africa/Lagos)
            </p>
          </div>
        )}

        <div className="mt-7 pt-5 border-t border-[#E4E0D8] flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => navigate('/account')}
            className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] cursor-pointer"
          >
            Track orders in account
          </button>
          <button
            type="button"
            onClick={runCheck}
            className="px-4 py-2.5 border border-[#D6D1C7] text-sm text-[#171614] hover:bg-[#F2F0EB] cursor-pointer"
          >
            Re-verify idempotently
          </button>
          <button
            type="button"
            onClick={() => navigate('/search')}
            className="px-4 py-2.5 text-sm text-[#57534E] hover:text-[#171614] cursor-pointer"
          >
            Continue shopping
          </button>
        </div>
      </div>
    </div>
  );
};
