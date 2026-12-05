import React, { useEffect, useState } from 'react';
import { Bell, ChevronDown, ChevronUp, MapPin, Package, Star, Trash2, User as UserIcon, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatLagosDateTime, formatNaira } from '../lib/money.ts';
import { NIGERIAN_STATES, isValidNigerianPhone, normalizeNigerianPhone } from '../lib/nigerian-states.ts';
import {
  FULFILMENT_STEPS,
  ORDER_STATUS_LABEL,
  VENDOR_ORDER_STATUS_LABEL,
  getStatusTextClass,
} from '../lib/state-machines.ts';
import type { Address, Order, OrderItemSnapshot, ShipmentEvent, VendorOrder } from '../lib/types.ts';
import {
  cancelCustomerOrder,
  deleteUserAddress,
  fetchCustomerOrders,
  fetchCustomerVendorOrders,
  fetchShipmentEvents,
  fetchUserAddresses,
  saveUserAddress,
  submitVerifiedReview,
} from '../services/marketplace.ts';
import { SafeImage } from '../components/SafeImage.tsx';

type AccountTab = 'orders' | 'addresses' | 'notifications' | 'profile';

export const AccountPage: React.FC = () => {
  const {
    profile,
    authReady,
    authBusy,
    signInWithGoogle,
    signOut,
    notifications,
    unreadCount,
    markRead,
    refreshNotifications,
    refreshCatalog,
    navigate,
    pushToast,
  } = useApp();

  const [tab, setTab] = useState<AccountTab>('orders');
  const [orders, setOrders] = useState<Order[]>([]);
  const [vendorOrders, setVendorOrders] = useState<VendorOrder[]>([]);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [eventsByVo, setEventsByVo] = useState<Record<string, ShipmentEvent[]>>({});
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Address form
  const [showAddrForm, setShowAddrForm] = useState(false);
  const [addrForm, setAddrForm] = useState({
    fullName: '',
    phone: '+234',
    street: '',
    city: '',
    state: 'Lagos',
    landmark: '',
    isDefault: false,
  });

  // Review modal state
  const [reviewTarget, setReviewTarget] = useState<{
    vo: VendorOrder;
    item: OrderItemSnapshot;
  } | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewPhotoUrl, setReviewPhotoUrl] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewedItemIds, setReviewedItemIds] = useState<Set<string>>(new Set());

  const loadAccountData = async () => {
    if (!profile) return;
    setLoading(true);
    try {
      const [ordList, voList, addrList] = await Promise.all([
        fetchCustomerOrders(profile.uid),
        fetchCustomerVendorOrders(profile.uid),
        fetchUserAddresses(profile.uid),
      ]);
      setOrders(ordList);
      setVendorOrders(voList);
      setAddresses(addrList);
      if (ordList.length > 0 && !expandedOrderId) {
        setExpandedOrderId(ordList[0].id);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load account records.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (profile) {
      setAddrForm((f) => ({ ...f, fullName: f.fullName || profile.displayName }));
      loadAccountData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.uid]);

  useEffect(() => {
    if (!profile || !expandedOrderId) return;
    const childVos = vendorOrders.filter((vo) => vo.orderId === expandedOrderId);
    for (const vo of childVos) {
      if (!eventsByVo[vo.id]) {
        fetchShipmentEvents(vo.id, {
          customerId: profile.uid,
          isAdmin: profile.role === 'ADMIN',
        }).then((evs) => setEventsByVo((prev) => ({ ...prev, [vo.id]: evs })));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedOrderId, vendorOrders.length, profile?.uid]);

  if (!authReady) {
    return <div className="max-w-4xl mx-auto px-4 py-20 text-center text-sm text-[#57534E]">Loading account…</div>;
  }

  if (!profile) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20">
        <div className="border border-[#E4E0D8] bg-white p-8 text-center">
          <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-3">Customer Account</p>
          <h1 className="font-serif text-3xl font-medium text-[#171614] mb-3">Sign in to Naija Market</h1>
          <p className="text-sm text-[#57534E] leading-relaxed mb-6">
            View multi-vendor order receipts, track live courier updates, manage Nigerian delivery addresses, and
            submit verified-buyer reviews.
          </p>
          <button
            type="button"
            disabled={authBusy}
            onClick={signInWithGoogle}
            className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors cursor-pointer"
          >
            {authBusy ? 'Signing in…' : 'Sign in with Google'}
          </button>
        </div>
      </div>
    );
  }

  const handleCancelOrder = async (order: Order) => {
    setCancellingId(order.id);
    try {
      const res = await cancelCustomerOrder(profile, order);
      pushToast(
        res.refunded
          ? `Order ${order.orderNumber} cancelled and refund requested via Paystack.`
          : `Order ${order.orderNumber} cancelled and stock hold released.`,
        'success'
      );
      await Promise.all([loadAccountData(), refreshCatalog(), refreshNotifications()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to cancel order.', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    const phone = normalizeNigerianPhone(addrForm.phone);
    if (!isValidNigerianPhone(phone)) {
      pushToast('Enter a valid Nigerian phone number (+234...).', 'error');
      return;
    }
    if (!addrForm.fullName.trim() || !addrForm.street.trim() || !addrForm.city.trim()) {
      pushToast('Fill in all required address fields.', 'error');
      return;
    }
    try {
      await saveUserAddress(profile.uid, {
        ...addrForm,
        fullName: addrForm.fullName.trim(),
        phone,
        street: addrForm.street.trim(),
        city: addrForm.city.trim(),
        landmark: addrForm.landmark.trim(),
      });
      pushToast('Address saved.', 'success');
      setShowAddrForm(false);
      setAddrForm({ fullName: profile.displayName, phone: '+234', street: '', city: '', state: 'Lagos', landmark: '', isDefault: false });
      await loadAccountData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save address.', 'error');
    }
  };

  const handleDeleteAddress = async (id: string) => {
    try {
      await deleteUserAddress(profile.uid, id);
      setAddresses((prev) => prev.filter((a) => a.id !== id));
      pushToast('Address removed.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not delete address.', 'error');
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    if (reviewComment.trim().length < 5) {
      pushToast('Please share at least a short comment about your purchase.', 'error');
      return;
    }
    setReviewBusy(true);
    try {
      await submitVerifiedReview(profile, {
        orderItemId: reviewTarget.item.orderItemId,
        orderId: reviewTarget.vo.orderId,
        vendorOrderId: reviewTarget.vo.id,
        productId: reviewTarget.item.productId,
        vendorId: reviewTarget.vo.vendorId,
        rating: reviewRating,
        title: reviewTitle.trim() || undefined,
        comment: reviewComment.trim(),
        photoUrl: reviewPhotoUrl.trim() || undefined,
      });
      setReviewedItemIds((prev) => new Set(prev).add(reviewTarget.item.orderItemId));
      setReviewTarget(null);
      setReviewTitle('');
      setReviewComment('');
      setReviewPhotoUrl('');
      setReviewRating(5);
      await refreshCatalog();
      pushToast('Verified-buyer review published.', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to submit review.', 'error');
    } finally {
      setReviewBusy(false);
    }
  };

  const tabs: Array<{ id: AccountTab; label: string; icon: React.ReactNode }> = [
    { id: 'orders', label: `Orders (${orders.length})`, icon: <Package className="w-4 h-4" /> },
    { id: 'addresses', label: `Addresses (${addresses.length})`, icon: <MapPin className="w-4 h-4" /> },
    { id: 'notifications', label: unreadCount > 0 ? `Inbox (${unreadCount})` : 'Inbox', icon: <Bell className="w-4 h-4" /> },
    { id: 'profile', label: 'Profile', icon: <UserIcon className="w-4 h-4" /> },
  ];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="pb-6 border-b border-[#E4E0D8] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-1">
            {profile.role} · {profile.email}
          </p>
          <h1 className="font-serif text-3xl sm:text-4xl font-medium text-[#171614]">
            {profile.displayName}
          </h1>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => navigate('/vendor')}
            className="px-4 py-2 border border-[#D6D1C7] text-[#171614] hover:bg-[#F2F0EB] cursor-pointer"
          >
            {profile.vendorId ? 'Vendor portal' : 'Sell on Naija Market'}
          </button>
          {profile.role === 'ADMIN' && (
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="px-4 py-2 bg-[#0B4F3A] text-white font-medium hover:bg-[#083D2D] cursor-pointer"
            >
              Admin console
            </button>
          )}
        </div>
      </div>

      {/* Horizontal tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#E4E0D8] mt-4">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-2 px-4 py-3 text-sm whitespace-nowrap cursor-pointer border-b-2 -mb-[1px] transition-colors ${
              tab === t.id
                ? 'border-[#0B4F3A] text-[#0B4F3A] font-medium'
                : 'border-transparent text-[#57534E] hover:text-[#171614]'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* ORDERS & SHIPMENT TRACKING */}
      {tab === 'orders' && (
        <div className="pt-8 space-y-5">
          {loading && orders.length === 0 ? (
            <p className="text-sm text-[#57534E]">Loading your orders…</p>
          ) : orders.length === 0 ? (
            <div className="border border-[#E4E0D8] bg-white p-12 text-center">
              <p className="font-serif text-xl text-[#171614] mb-2">No orders yet</p>
              <p className="text-sm text-[#57534E] mb-6">
                Once you check out with Paystack, every store shipment and tracking timeline will appear here.
              </p>
              <button
                type="button"
                onClick={() => navigate('/search')}
                className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium cursor-pointer"
              >
                Explore catalog
              </button>
            </div>
          ) : (
            orders.map((order) => {
              const childVos = vendorOrders.filter((vo) => vo.orderId === order.id);
              const expanded = expandedOrderId === order.id;
              const canCancel =
                (order.status === 'PENDING_PAYMENT' || order.status === 'PAID' || order.status === 'PROCESSING') &&
                childVos.every((vo) => vo.status === 'PENDING' || vo.status === 'CONFIRMED' || vo.status === 'CANCELLED');

              return (
                <article key={order.id} className="border border-[#E4E0D8] bg-white">
                  <div
                    onClick={() => setExpandedOrderId(expanded ? null : order.id)}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 cursor-pointer hover:bg-[#FAF9F6]"
                  >
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs">
                      <div>
                        <p className="text-[#78716C]">Order</p>
                        <p className="font-mono font-semibold text-sm text-[#171614]">{order.orderNumber}</p>
                      </div>
                      <div>
                        <p className="text-[#78716C]">Placed (WAT)</p>
                        <p className="text-[#171614]">{formatLagosDateTime(order.createdAtMs)}</p>
                      </div>
                      <div>
                        <p className="text-[#78716C]">Status</p>
                        <p className={`font-medium ${getStatusTextClass(order.status)}`}>
                          {ORDER_STATUS_LABEL[order.status]}
                        </p>
                      </div>
                      <div>
                        <p className="text-[#78716C]">Total</p>
                        <p className="font-mono font-semibold tabular-nums text-[#171614]">
                          {formatNaira(order.totalKobo)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-[#57534E]">
                      <span>{childVos.length} shipment{childVos.length === 1 ? '' : 's'}</span>
                      {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </div>
                  </div>

                  {expanded && (
                    <div className="px-5 pb-5 pt-4 border-t border-[#E4E0D8] space-y-5 bg-[#FAF9F6]/60">
                      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                        <p className="text-[#57534E]">
                          Ship to: <strong className="text-[#171614]">{order.addressSnapshot.fullName}</strong> ·{' '}
                          {order.addressSnapshot.street}, {order.addressSnapshot.city}, {order.addressSnapshot.state} ·{' '}
                          <span className="font-mono">{order.addressSnapshot.phone}</span>
                        </p>
                        <div className="flex items-center gap-2">
                          {order.status === 'PENDING_PAYMENT' && order.openPaymentRef && (
                            <button
                              type="button"
                              onClick={() => navigate(`/checkout/pay/${encodeURIComponent(order.openPaymentRef!)}`)}
                              className="px-3.5 py-1.5 bg-[#0B4F3A] text-white font-medium cursor-pointer"
                            >
                              Complete payment
                            </button>
                          )}
                          {canCancel && (
                            <button
                              type="button"
                              disabled={cancellingId === order.id}
                              onClick={() => handleCancelOrder(order)}
                              className="px-3.5 py-1.5 border border-[#B91C1C]/40 text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                            >
                              {cancellingId === order.id ? 'Cancelling…' : 'Cancel before dispatch'}
                            </button>
                          )}
                        </div>
                      </div>

                      {childVos.map((vo) => {
                        const stepIdx = FULFILMENT_STEPS.indexOf(vo.status);
                        const events = eventsByVo[vo.id] || [];

                        return (
                          <div key={vo.id} className="border border-[#E4E0D8] bg-white p-4 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E4E0D8]">
                              <div>
                                <p className="text-sm font-medium text-[#171614]">{vo.vendorName}</p>
                                <p className="text-xs text-[#78716C]">
                                  Est. {vo.etaDays} days · Delivery {formatNaira(vo.deliveryKobo)}
                                  {vo.courier && ` · ${vo.courier}`}
                                  {vo.trackingCode && ` · Tracking ${vo.trackingCode}`}
                                </p>
                              </div>
                              <span className={`text-xs font-medium ${getStatusTextClass(vo.status)}`}>
                                {VENDOR_ORDER_STATUS_LABEL[vo.status]}
                              </span>
                            </div>

                            {/* Linear Progress Stepper */}
                            {vo.status !== 'CANCELLED' && (
                              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                                {FULFILMENT_STEPS.map((st, idx) => {
                                  const reached = idx <= stepIdx;
                                  return (
                                    <div key={st} className="space-y-1">
                                      <div
                                        className={`h-1.5 w-full ${
                                          reached ? 'bg-[#0B4F3A]' : 'bg-[#E4E0D8]'
                                        }`}
                                      />
                                      <p
                                        className={`text-[10px] leading-tight ${
                                          reached ? 'text-[#171614] font-medium' : 'text-[#8A8377]'
                                        }`}
                                      >
                                        {st.replace(/_/g, ' ')}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Items */}
                            <ul className="divide-y divide-[#E4E0D8]">
                              {vo.items.map((item) => {
                                const canReview = vo.status === 'DELIVERED' && !reviewedItemIds.has(item.orderItemId);
                                return (
                                  <li key={item.orderItemId} className="py-2.5 flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-3 min-w-0">
                                      <div className="w-12 h-10 bg-[#ECE8DF] border border-[#E4E0D8] shrink-0 overflow-hidden">
                                        <SafeImage src={item.imageUrl} alt={item.title} cropClass={item.imageCrop} />
                                      </div>
                                      <div className="min-w-0">
                                        <button
                                          type="button"
                                          onClick={() => navigate(`/p/${item.productSlug}`)}
                                          className="text-sm font-medium text-[#171614] hover:text-[#0B4F3A] truncate block cursor-pointer"
                                        >
                                          {item.title}
                                        </button>
                                        <p className="text-xs text-[#57534E] font-mono tabular-nums">
                                          {item.quantity}× {formatNaira(item.unitPriceKobo)} · {item.optionLabel}
                                        </p>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0">
                                      {canReview && (
                                        <button
                                          type="button"
                                          onClick={() => setReviewTarget({ vo, item })}
                                          className="px-3 py-1.5 border border-[#0B4F3A] text-xs font-medium text-[#0B4F3A] hover:bg-[#0B4F3A] hover:text-white cursor-pointer"
                                        >
                                          Write review
                                        </button>
                                      )}
                                      {reviewedItemIds.has(item.orderItemId) && (
                                        <span className="text-xs text-[#15803D]">Reviewed</span>
                                      )}
                                      <span className="font-mono text-xs font-medium tabular-nums">
                                        {formatNaira(item.lineTotalKobo)}
                                      </span>
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>

                            {/* Shipment event log */}
                            {events.length > 0 && (
                              <div className="pt-3 border-t border-[#E4E0D8] space-y-1.5 text-xs">
                                <p className="text-[11px] uppercase tracking-wider text-[#78716C]">Tracking history</p>
                                {events.map((ev) => (
                                  <div key={ev.id} className="flex flex-wrap justify-between gap-2 text-[#57534E]">
                                    <span>
                                      <strong className="text-[#171614]">{ev.status.replace(/_/g, ' ')}</strong> — {ev.note}
                                    </span>
                                    <span className="font-mono text-[11px] text-[#78716C]">
                                      {formatLagosDateTime(ev.createdAtMs)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      )}

      {/* SAVED ADDRESSES */}
      {tab === 'addresses' && (
        <div className="pt-8 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-2xl font-medium text-[#171614]">Saved Nigerian addresses</h2>
            <button
              type="button"
              onClick={() => setShowAddrForm((v) => !v)}
              className="px-4 py-2 bg-[#0B4F3A] text-white text-xs font-medium hover:bg-[#083D2D] cursor-pointer"
            >
              {showAddrForm ? 'Close form' : 'Add address'}
            </button>
          </div>

          {showAddrForm && (
            <form onSubmit={handleSaveAddress} className="border border-[#E4E0D8] bg-white p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Full name *</label>
                <input
                  type="text"
                  required
                  value={addrForm.fullName}
                  onChange={(e) => setAddrForm((f) => ({ ...f, fullName: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Phone (+234) *</label>
                <input
                  type="tel"
                  required
                  value={addrForm.phone}
                  onChange={(e) => setAddrForm((f) => ({ ...f, phone: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-[#57534E] mb-1">Street address *</label>
                <input
                  type="text"
                  required
                  value={addrForm.street}
                  onChange={(e) => setAddrForm((f) => ({ ...f, street: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">City / LGA *</label>
                <input
                  type="text"
                  required
                  value={addrForm.city}
                  onChange={(e) => setAddrForm((f) => ({ ...f, city: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">State *</label>
                <select
                  value={addrForm.state}
                  onChange={(e) => setAddrForm((f) => ({ ...f, state: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
                >
                  {NIGERIAN_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-[#57534E] mb-1">Landmark (optional)</label>
                <input
                  type="text"
                  value={addrForm.landmark}
                  onChange={(e) => setAddrForm((f) => ({ ...f, landmark: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2">
                <button type="button" onClick={() => setShowAddrForm(false)} className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
                  Save address
                </button>
              </div>
            </form>
          )}

          {addresses.length === 0 ? (
            <p className="text-sm text-[#57534E]">No saved delivery addresses yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {addresses.map((a) => (
                <div key={a.id} className="border border-[#E4E0D8] bg-white p-5 flex items-start justify-between gap-3">
                  <div className="text-sm space-y-0.5">
                    <p className="font-medium text-[#171614]">
                      {a.fullName} {a.isDefault && <span className="text-xs text-[#0B4F3A] font-normal">· Default</span>}
                    </p>
                    <p className="font-mono text-xs text-[#57534E]">{a.phone}</p>
                    <p className="text-xs text-[#57534E] pt-1">
                      {a.street}, {a.city}, {a.state}
                    </p>
                    {a.landmark && <p className="text-xs text-[#78716C]">Near {a.landmark}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteAddress(a.id)}
                    aria-label="Delete address"
                    className="text-[#78716C] hover:text-[#B91C1C] p-1 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* NOTIFICATION INBOX */}
      {tab === 'notifications' && (
        <div className="pt-8">
          <h2 className="font-serif text-2xl font-medium text-[#171614] mb-5">Notifications</h2>
          {notifications.length === 0 ? (
            <div className="border border-[#E4E0D8] bg-white p-10 text-center text-sm text-[#57534E]">
              Your inbox is clear. Payment confirmations, shipment updates, and refunds appear here.
            </div>
          ) : (
            <ul className="divide-y divide-[#E4E0D8] border border-[#E4E0D8] bg-white">
              {notifications.map((n) => (
                <li
                  key={n.id}
                  className={`p-4 flex items-start justify-between gap-4 ${n.read ? 'bg-white' : 'bg-[#0B4F3A]/[0.04]'}`}
                >
                  <div className="text-sm">
                    <p className="font-medium text-[#171614]">
                      {n.title}{' '}
                      <span className="text-[11px] font-mono font-normal text-[#78716C]">· {n.type}</span>
                    </p>
                    <p className="text-xs text-[#57534E] mt-1 leading-relaxed">{n.body}</p>
                    <p className="font-mono text-[11px] text-[#8A8377] mt-1.5">{formatLagosDateTime(n.createdAtMs)}</p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => markRead(n.id)}
                      className="text-xs text-[#0B4F3A] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Mark read
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* PROFILE */}
      {tab === 'profile' && (
        <div className="pt-8 max-w-xl">
          <div className="border border-[#E4E0D8] bg-white p-6 space-y-4 text-sm">
            <h2 className="font-serif text-xl font-medium text-[#171614]">Account details</h2>
            <dl className="divide-y divide-[#E4E0D8] text-xs">
              <div className="py-3 flex justify-between">
                <dt className="text-[#57534E]">Name</dt>
                <dd className="font-medium text-[#171614]">{profile.displayName}</dd>
              </div>
              <div className="py-3 flex justify-between">
                <dt className="text-[#57534E]">Email</dt>
                <dd className="font-mono text-[#171614]">{profile.email}</dd>
              </div>
              <div className="py-3 flex justify-between">
                <dt className="text-[#57534E]">Role</dt>
                <dd className="font-mono text-[#171614]">{profile.role}</dd>
              </div>
              <div className="py-3 flex justify-between">
                <dt className="text-[#57534E]">Status</dt>
                <dd className={getStatusTextClass(profile.status)}>{profile.status}</dd>
              </div>
            </dl>
            <p className="text-xs text-[#78716C]">
              Data handling follows NDPA 2023 minimization principles. Authentication is backed by verified Google Sign-In.
            </p>
            <button
              type="button"
              onClick={signOut}
              className="px-4 py-2 border border-[#171614] text-xs font-medium text-[#171614] hover:bg-[#171614] hover:text-white cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      )}

      {/* VERIFIED REVIEW MODAL */}
      {reviewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setReviewTarget(null)} />
          <form
            onSubmit={handleSubmitReview}
            className="relative z-10 w-full max-w-md bg-white border border-[#E4E0D8] p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-[#0B4F3A] font-medium">Verified purchase review</p>
                <h3 className="font-serif text-xl text-[#171614] mt-0.5">{reviewTarget.item.title}</h3>
              </div>
              <button type="button" onClick={() => setReviewTarget(null)} className="text-[#78716C] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <p className="text-xs text-[#57534E] mb-2">Rating</p>
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setReviewRating(n)}
                    aria-label={`${n} stars`}
                    className="p-1 cursor-pointer"
                  >
                    <Star
                      className={`w-6 h-6 ${
                        n <= reviewRating ? 'fill-[#B45309] text-[#B45309]' : 'text-[#D6D1C7]'
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#57534E] mb-1">Headline (optional)</label>
              <input
                type="text"
                maxLength={120}
                value={reviewTitle}
                onChange={(e) => setReviewTitle(e.target.value)}
                placeholder="Rich indigo dye & crisp finishing"
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#57534E] mb-1">Your review *</label>
              <textarea
                rows={4}
                required
                maxLength={1200}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Share quality, fit, freshness, or delivery packaging…"
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#57534E] mb-1">Photo URL (optional HTTPS)</label>
              <input
                type="url"
                value={reviewPhotoUrl}
                onChange={(e) => setReviewPhotoUrl(e.target.value)}
                placeholder="https://res.cloudinary.com/..."
                className="w-full px-3 py-2 border border-[#D6D1C7] text-xs font-mono"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reviewBusy}
                className="px-5 py-2 bg-[#0B4F3A] text-white text-xs font-medium disabled:opacity-45 cursor-pointer"
              >
                {reviewBusy ? 'Publishing…' : 'Publish review'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
