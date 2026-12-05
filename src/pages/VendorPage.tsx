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
  Boxes,
  Landmark,
  LayoutDashboard,
  MapPinned,
  PackageCheck,
  Plus,
  ShoppingBag,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatCommissionRate, formatLagosDateTime, formatNaira, nairaToKobo } from '../lib/money.ts';
import { NIGERIAN_BANKS, NIGERIAN_COURIERS, NIGERIAN_STATES } from '../lib/nigerian-states.ts';
import {
  VENDOR_ORDER_STATUS_LABEL,
  VENDOR_STATUS_LABEL,
  getNextVendorFulfilmentAction,
  getStatusTextClass,
} from '../lib/state-machines.ts';
import { MARKET_IMAGES } from '../data/seed-catalog.ts';
import type { InventoryVariant, LedgerEntry, Product, ShippingZone, VendorOrder } from '../lib/types.ts';
import {
  adjustVariantStock,
  advanceVendorOrderStatus,
  applyAsVendor,
  deleteVendorShippingZone,
  fetchVendorLedger,
  fetchVendorOrdersForSeller,
  fetchVendorShippingZones,
  saveVendorPayoutSubaccount,
  updateVendorProfile,
  upsertVendorProduct,
  upsertVendorShippingZone,
} from '../services/marketplace.ts';
import { apiClient } from '../services/api.ts';
import { ConsoleShell, type ConsoleNavItem } from '../components/ConsoleShell.tsx';
import { StorefrontLayout } from '../components/StorefrontLayout.tsx';
import { SafeImage } from '../components/SafeImage.tsx';

type VendorTab = 'overview' | 'orders' | 'products' | 'inventory' | 'shipping' | 'earnings' | 'settings';

const STUDIO_IMAGE_OPTIONS = [
  { label: 'Fashion / Adire', url: MARKET_IMAGES.fashion },
  { label: 'Food & Pantry', url: MARKET_IMAGES.food },
  { label: 'Beauty & Shea', url: MARKET_IMAGES.beauty },
  { label: 'Tech & Audio', url: MARKET_IMAGES.tech },
  { label: 'Home & Craft', url: MARKET_IMAGES.home },
  { label: 'Hero Craft', url: MARKET_IMAGES.hero },
];

export const VendorPage: React.FC = () => {
  const {
    profile,
    authReady,
    authBusy,
    signInWithGoogle,
    catalog,
    refreshCatalog,
    refreshProfile,
    pushToast,
    navigate,
  } = useApp();

  const isAdmin = profile?.role === 'ADMIN';
  const [adminVendorId, setAdminVendorId] = useState<string>('');
  const [tab, setTab] = useState<VendorTab>('overview');

  // Onboarding form
  const [appForm, setAppForm] = useState({
    name: '',
    tagline: '',
    description: '',
    city: 'Lagos',
    state: 'Lagos',
    shippingPolicy: 'Orders dispatch within 1–2 business days via GIG Logistics or DHL.',
    returnPolicy: 'Returns accepted within 7 days for unused items in original packaging.',
  });
  const [applyBusy, setApplyBusy] = useState(false);

  // Selected vendor record
  const ownVendor = useMemo(() => {
    if (!profile) return undefined;
    return catalog.vendors.find((v) => v.id === profile.vendorId || v.ownerUid === profile.uid);
  }, [catalog.vendors, profile]);

  const activeVendor = useMemo(() => {
    if (isAdmin && adminVendorId) {
      return catalog.vendors.find((v) => v.id === adminVendorId) || ownVendor || catalog.vendors[0];
    }
    return ownVendor || (isAdmin ? catalog.vendors[0] : undefined);
  }, [isAdmin, adminVendorId, catalog.vendors, ownVendor]);

  useEffect(() => {
    if (isAdmin && !adminVendorId && catalog.vendors.length > 0) {
      setAdminVendorId(ownVendor?.id || catalog.vendors[0].id);
    }
  }, [isAdmin, adminVendorId, catalog.vendors, ownVendor]);

  // Live seller data
  const [orders, setOrders] = useState<VendorOrder[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [zones, setZones] = useState<ShippingZone[]>([]);
  const [busyAction, setBusyAction] = useState(false);

  // Fulfilment tracking modal
  const [shipModalVo, setShipModalVo] = useState<VendorOrder | null>(null);
  const [courier, setCourier] = useState<string>(NIGERIAN_COURIERS[0]);
  const [trackingCode, setTrackingCode] = useState('');
  const [shipNote, setShipNote] = useState('');

  // Stock adjustment modal
  const [stockModalVar, setStockModalVar] = useState<InventoryVariant | null>(null);
  const [stockDelta, setStockDelta] = useState('5');
  const [stockReason, setStockReason] = useState('Fresh studio restock');

  // Product editor modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [prodForm, setProdForm] = useState({
    title: '',
    description: '',
    origin: 'Lagos',
    categoryId: '',
    status: 'DRAFT' as Product['status'],
    imageUrl: MARKET_IMAGES.fashion as string,
    variants: [
      { variantId: undefined as string | undefined, sku: '', optionLabel: 'Standard', priceNaira: '15000', quantityAvailable: '10', lowStockThreshold: '3' },
    ],
  });

  // Shipping zone editor
  const [zoneName, setZoneName] = useState('');
  const [zoneFeeNaira, setZoneFeeNaira] = useState('3500');
  const [zoneEta, setZoneEta] = useState('3');
  const [zoneStates, setZoneStates] = useState<string[]>(['Lagos']);

  // Store profile & bank payout
  const [profileForm, setProfileForm] = useState({
    name: '',
    tagline: '',
    description: '',
    city: '',
    state: 'Lagos',
    shippingPolicy: '',
    returnPolicy: '',
  });
  const [bankCode, setBankCode] = useState<string>(NIGERIAN_BANKS[0].code);
  const [accountNumber, setAccountNumber] = useState('');
  const [resolvedAccountName, setResolvedAccountName] = useState('');
  const [resolvingBank, setResolvingBank] = useState(false);

  const loadVendorData = async () => {
    if (!profile || !activeVendor) return;
    try {
      const [voList, ledList, zList] = await Promise.all([
        fetchVendorOrdersForSeller(profile.uid, isAdmin, activeVendor.id),
        fetchVendorLedger(profile.uid, isAdmin, activeVendor.id),
        fetchVendorShippingZones(activeVendor.id, activeVendor.shippingZones),
      ]);
      setOrders(voList);
      setLedger(ledList);
      setZones(zList);
    } catch {
      // Non-fatal on unseeded demo stores
    }
  };

  useEffect(() => {
    if (!activeVendor) return;
    setProfileForm({
      name: activeVendor.name,
      tagline: activeVendor.tagline || '',
      description: activeVendor.description,
      city: activeVendor.city,
      state: activeVendor.state,
      shippingPolicy: activeVendor.shippingPolicy || '',
      returnPolicy: activeVendor.returnPolicy || '',
    });
    loadVendorData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVendor?.id, profile?.uid]);

  const vendorProducts = useMemo(
    () => (activeVendor ? catalog.products.filter((p) => p.vendorId === activeVendor.id) : []),
    [catalog.products, activeVendor]
  );

  const vendorVariants = useMemo(() => {
    if (!activeVendor) return [];
    const list: InventoryVariant[] = [];
    for (const v of catalog.variants.values()) {
      if (v.vendorId === activeVendor.id) list.push(v);
    }
    return list.sort((a, b) => a.sku.localeCompare(b.sku));
  }, [catalog.variants, activeVendor]);

  const lowStockVariants = useMemo(
    () => vendorVariants.filter((v) => v.quantityAvailable <= v.lowStockThreshold),
    [vendorVariants]
  );

  const kpis = useMemo(() => {
    const netEarnings = ledger.reduce((s, e) => s + e.amountKobo, 0);
    const grossSales = orders
      .filter((o) => o.status !== 'CANCELLED')
      .reduce((s, o) => s + o.subtotalKobo + o.deliveryKobo, 0);
    const openOrders = orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)).length;
    return { netEarnings, grossSales, openOrders };
  }, [ledger, orders]);

  const statusChartData = useMemo(() => {
    const counts: Record<string, number> = {
      PENDING: 0,
      CONFIRMED: 0,
      PACKED: 0,
      SHIPPED: 0,
      DELIVERED: 0,
    };
    for (const o of orders) {
      if (o.status in counts) counts[o.status]++;
    }
    return Object.entries(counts).map(([name, value]) => ({ name, value }));
  }, [orders]);

  // Auth Gate
  if (!authReady) {
    return (
      <StorefrontLayout>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center text-sm text-[#57534E]">Loading vendor portal…</div>
      </StorefrontLayout>
    );
  }

  if (!profile) {
    return (
      <StorefrontLayout>
        <div className="max-w-xl mx-auto px-4 py-20">
          <div className="border border-[#E4E0D8] bg-white p-8 text-center">
            <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-3">Sell on Naija Market</p>
            <h1 className="font-serif text-3xl font-medium text-[#171614] mb-3">Open your Nigerian storefront</h1>
            <p className="text-sm text-[#57534E] leading-relaxed mb-6">
              Sign in with Google to apply for a verified store, link your Nigerian bank subaccount via Paystack, and
              receive automatic split payouts on every paid order.
            </p>
            <button
              type="button"
              disabled={authBusy}
              onClick={signInWithGoogle}
              className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] cursor-pointer"
            >
              {authBusy ? 'Signing in…' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      </StorefrontLayout>
    );
  }

  // Onboarding application if non-admin user has no store yet
  if (!activeVendor) {
    const handleApply = async (e: React.FormEvent) => {
      e.preventDefault();
      if (appForm.name.trim().length < 2 || appForm.description.trim().length < 15) {
        pushToast('Enter a store name and description (at least 15 characters).', 'error');
        return;
      }
      setApplyBusy(true);
      try {
        await applyAsVendor(profile, appForm, catalog.settings.commissionBps);
        await refreshProfile();
        pushToast('Vendor application submitted for admin review.', 'success');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Unable to submit application.', 'error');
      } finally {
        setApplyBusy(false);
      }
    };

    return (
      <StorefrontLayout>
        <div className="max-w-2xl mx-auto px-4 py-12">
          <p className="text-xs uppercase tracking-[0.14em] text-[#0B4F3A] mb-2">Seller Onboarding</p>
          <h1 className="font-serif text-3xl sm:text-4xl font-medium text-[#171614] mb-2">Apply to open a store</h1>
          <p className="text-sm text-[#57534E] mb-8">
            Default platform commission is {formatCommissionRate(catalog.settings.commissionBps)} on item subtotals
            (delivery fees go 100% to your store). Payout mode: <span className="font-mono">{catalog.settings.payoutMode}</span>.
          </p>

          <form onSubmit={handleApply} className="border border-[#E4E0D8] bg-white p-6 space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#57534E] mb-1">Store name *</label>
              <input
                type="text"
                required
                value={appForm.name}
                onChange={(e) => setAppForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Abeokuta Indigo Works"
                className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#57534E] mb-1">Short tagline</label>
              <input
                type="text"
                value={appForm.tagline}
                onChange={(e) => setAppForm((f) => ({ ...f, tagline: e.target.value }))}
                placeholder="Hand-dyed adire silk & cotton from Ogun State"
                className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#57534E] mb-1">About your store *</label>
              <textarea
                rows={4}
                required
                value={appForm.description}
                onChange={(e) => setAppForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Tell shoppers what you craft or source, your origin, and packaging standards…"
                className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#57534E] mb-1">City *</label>
                <input
                  type="text"
                  required
                  value={appForm.city}
                  onChange={(e) => setAppForm((f) => ({ ...f, city: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#57534E] mb-1">State *</label>
                <select
                  value={appForm.state}
                  onChange={(e) => setAppForm((f) => ({ ...f, state: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#D6D1C7] bg-white text-sm"
                >
                  {NIGERIAN_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>
            <button
              type="submit"
              disabled={applyBusy}
              className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 cursor-pointer"
            >
              {applyBusy ? 'Submitting application…' : 'Submit store application'}
            </button>
          </form>
        </div>
      </StorefrontLayout>
    );
  }

  // Pending / Suspended gate for non-admin owner
  if (!isAdmin && activeVendor.status === 'PENDING') {
    return (
      <StorefrontLayout>
        <div className="max-w-xl mx-auto px-4 py-20">
          <div className="border border-[#E4E0D8] bg-white p-8">
            <p className="text-xs uppercase tracking-[0.14em] text-[#B45309] mb-2">Application under review</p>
            <h1 className="font-serif text-3xl font-medium text-[#171614] mb-3">{activeVendor.name}</h1>
            <p className="text-sm text-[#57534E] leading-relaxed mb-6">
              Your seller application has been received and is awaiting administrator approval. Once approved, you can
              link your Nigerian payout bank account, configure shipping zones, and publish products.
            </p>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="px-5 py-2.5 border border-[#171614] text-sm font-medium cursor-pointer"
            >
              Return to storefront
            </button>
          </div>
        </div>
      </StorefrontLayout>
    );
  }

  const openNewProduct = () => {
    setEditingProduct(null);
    const firstCat = catalog.categories.find((c) => c.parentId) || catalog.categories[0];
    setProdForm({
      title: '',
      description: '',
      origin: activeVendor.state,
      categoryId: firstCat?.id || '',
      status: 'DRAFT',
      imageUrl: MARKET_IMAGES.fashion,
      variants: [
        {
          variantId: undefined,
          sku: `${activeVendor.slug.slice(0, 4).toUpperCase()}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
          optionLabel: 'Standard',
          priceNaira: '18500',
          quantityAvailable: '10',
          lowStockThreshold: '3',
        },
      ],
    });
    setProductModalOpen(true);
  };

  const openEditProduct = (p: Product) => {
    setEditingProduct(p);
    const pVars = p.variantIds
      .map((id) => catalog.variants.get(id))
      .filter((v): v is InventoryVariant => Boolean(v));
    setProdForm({
      title: p.title,
      description: p.description,
      origin: p.origin || activeVendor.state,
      categoryId: p.categoryId,
      status: p.status,
      imageUrl: p.images[0] || MARKET_IMAGES.home,
      variants:
        pVars.length > 0
          ? pVars.map((v) => ({
              variantId: v.variantId,
              sku: v.sku,
              optionLabel: v.optionLabel,
              priceNaira: String(v.priceKobo / 100),
              quantityAvailable: String(v.quantityAvailable),
              lowStockThreshold: String(v.lowStockThreshold),
            }))
          : [{ variantId: undefined, sku: 'NEW-01', optionLabel: 'Standard', priceNaira: '10000', quantityAvailable: '5', lowStockThreshold: '2' }],
    });
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const cat = catalog.categories.find((c) => c.id === prodForm.categoryId) || catalog.categories[0];
    const parent = cat?.parentId ? catalog.categories.find((c) => c.id === cat.parentId) : cat;
    if (!cat) return;

    setBusyAction(true);
    try {
      await upsertVendorProduct(profile, activeVendor, cat, parent?.slug || cat.slug, catalog.settings.payoutMode, {
        id: editingProduct?.id,
        title: prodForm.title.trim(),
        description: prodForm.description.trim(),
        origin: prodForm.origin.trim(),
        status: prodForm.status,
        images: [prodForm.imageUrl.trim() || MARKET_IMAGES.home],
        variants: prodForm.variants.map((v) => ({
          variantId: v.variantId,
          sku: v.sku.trim().toUpperCase(),
          optionLabel: v.optionLabel.trim(),
          priceKobo: nairaToKobo(Math.max(100, Number(v.priceNaira) || 0)),
          quantityAvailable: Math.max(0, Math.floor(Number(v.quantityAvailable) || 0)),
          lowStockThreshold: Math.max(0, Math.floor(Number(v.lowStockThreshold) || 3)),
        })),
      });
      await refreshCatalog();
      setProductModalOpen(false);
      pushToast(editingProduct ? 'Product updated.' : 'Product created.', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save product.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCloudinaryUpload = async (file: File) => {
    try {
      const sign = await apiClient.signCloudinaryUpload('naija-market/products');
      if (!sign.configured || !sign.cloudName || !sign.apiKey || !sign.signature) {
        pushToast(sign.message || 'Cloudinary env vars not configured — pick a studio asset or paste an HTTPS URL.', 'info');
        return;
      }
      const fd = new FormData();
      fd.append('file', file);
      fd.append('api_key', sign.apiKey);
      fd.append('timestamp', String(sign.timestamp));
      fd.append('folder', sign.folder || 'naija-market/products');
      fd.append('signature', sign.signature);
      const resp = await fetch(`https://api.cloudinary.com/v1_1/${sign.cloudName}/image/upload`, {
        method: 'POST',
        body: fd,
      });
      const json = await resp.json();
      if (json.secure_url) {
        setProdForm((f) => ({ ...f, imageUrl: json.secure_url }));
        pushToast('Image uploaded to Cloudinary.', 'success');
      } else {
        throw new Error('Upload failed');
      }
    } catch {
      pushToast('Upload unavailable — choose one of the curated studio images below.', 'error');
    }
  };

  const handleAdvanceStatus = async (vo: VendorOrder) => {
    const nextAction = getNextVendorFulfilmentAction(vo.status);
    if (!nextAction) return;
    if (nextAction.requiresTracking) {
      setShipModalVo(vo);
      setTrackingCode(`NM-${vo.orderNumber.slice(-5)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`);
      setShipNote('');
      return;
    }
    setBusyAction(true);
    try {
      await advanceVendorOrderStatus(profile, vo, nextAction.next);
      await loadVendorData();
      pushToast(`Order updated to ${VENDOR_ORDER_STATUS_LABEL[nextAction.next]}.`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not update status.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shipModalVo) return;
    setBusyAction(true);
    try {
      await advanceVendorOrderStatus(profile, shipModalVo, 'SHIPPED', {
        courier,
        trackingCode: trackingCode.trim(),
        note: shipNote.trim() || undefined,
      });
      setShipModalVo(null);
      await loadVendorData();
      pushToast('Shipment dispatched & customer notified.', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Dispatch failed.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleStockAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stockModalVar) return;
    const delta = parseInt(stockDelta, 10);
    if (!Number.isInteger(delta) || delta === 0) {
      pushToast('Enter a non-zero integer delta (e.g. +10 or -2).', 'error');
      return;
    }
    setBusyAction(true);
    try {
      const nextQty = await adjustVariantStock(profile, stockModalVar, delta, stockReason.trim() || 'Manual adjustment');
      await refreshCatalog();
      setStockModalVar(null);
      pushToast(`SKU ${stockModalVar.sku} available stock is now ${nextQty}.`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Stock adjustment rejected.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleResolveBank = async () => {
    if (!/^\d{10}$/.test(accountNumber.trim())) {
      pushToast('Nigerian NUBAN account numbers must be exactly 10 digits.', 'error');
      return;
    }
    const bankObj = NIGERIAN_BANKS.find((b) => b.code === bankCode);
    setResolvingBank(true);
    try {
      const res = await apiClient.resolveBankAccount({
        bankCode,
        bankName: bankObj?.name || 'Nigerian Bank',
        accountNumber: accountNumber.trim(),
        accountName: activeVendor.name.toUpperCase(),
      });
      setResolvedAccountName(res.accountName);
      pushToast(`Verified: ${res.accountName} (••••${res.accountLast4}).`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not resolve bank account.', 'error');
    } finally {
      setResolvingBank(false);
    }
  };

  const handleLinkSubaccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{10}$/.test(accountNumber.trim())) {
      pushToast('Enter a valid 10-digit NUBAN account number.', 'error');
      return;
    }
    const bankObj = NIGERIAN_BANKS.find((b) => b.code === bankCode);
    setBusyAction(true);
    try {
      const resp = await saveVendorPayoutSubaccount(profile, activeVendor, {
        bankCode,
        bankName: bankObj?.name || 'Nigerian Bank',
        accountNumber: accountNumber.trim(),
        accountName: resolvedAccountName || activeVendor.name.toUpperCase(),
      });
      setAccountNumber('');
      await refreshCatalog();
      pushToast(`Paystack subaccount ${resp.subaccountCode} linked (••••${resp.accountLast4}).`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to link subaccount.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const navItems: ConsoleNavItem[] = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'orders', label: 'Orders queue', icon: <PackageCheck className="w-4 h-4" />, count: kpis.openOrders },
    { id: 'products', label: 'Products', icon: <ShoppingBag className="w-4 h-4" />, count: vendorProducts.length },
    { id: 'inventory', label: 'Inventory', icon: <Boxes className="w-4 h-4" />, count: lowStockVariants.length },
    { id: 'shipping', label: 'Shipping zones', icon: <MapPinned className="w-4 h-4" /> },
    { id: 'earnings', label: 'Earnings & ledger', icon: <Landmark className="w-4 h-4" /> },
    { id: 'settings', label: 'Store & payouts', icon: <Store className="w-4 h-4" /> },
  ];

  const canPublishLive =
    activeVendor.status === 'ACTIVE' &&
    (catalog.settings.payoutMode === 'ledger' || activeVendor.payoutVerified);

  return (
    <ConsoleShell
      title="Vendor Portal"
      subtitle={`${activeVendor.name} · ${VENDOR_STATUS_LABEL[activeVendor.status]}`}
      items={navItems}
      activeId={tab}
      onSelect={(id) => setTab(id as VendorTab)}
      sidebarExtra={
        isAdmin ? (
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[#57534E] mb-1">
              Admin store switcher
            </label>
            <select
              value={activeVendor.id}
              onChange={(e) => setAdminVendorId(e.target.value)}
              className="w-full px-2 py-1.5 bg-white border border-[#D6D1C7] text-xs"
            >
              {catalog.vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.status})
                </option>
              ))}
            </select>
          </div>
        ) : undefined
      }
      headerAction={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate(`/stores/${activeVendor.slug}`)}
            className="px-3 py-1.5 border border-[#D6D1C7] text-xs text-[#171614] hover:bg-[#F2F0EB] whitespace-nowrap cursor-pointer"
          >
            View store
          </button>
          <button
            type="button"
            onClick={openNewProduct}
            className="px-3.5 py-1.5 bg-[#0B4F3A] text-white text-xs font-medium hover:bg-[#083D2D] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New product
          </button>
        </div>
      }
    >
      {!canPublishLive && (
        <div className="mb-6 p-4 border border-[#B45309]/40 bg-[#FFFBEB] text-xs text-[#92400E] flex flex-wrap items-center justify-between gap-3">
          <span>
            Publishing gate active: in <strong className="font-mono">{catalog.settings.payoutMode}</strong> mode, link
            and verify a Nigerian payout bank subaccount before switching products to ACTIVE.
          </span>
          <button
            type="button"
            onClick={() => setTab('settings')}
            className="underline font-medium cursor-pointer"
          >
            Set up payout
          </button>
        </div>
      )}

      {/* OVERVIEW */}
      {tab === 'overview' && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Gross order value', value: formatNaira(kpis.grossSales), sub: `${orders.length} store orders` },
              { label: 'Net ledger earnings', value: formatNaira(kpis.netEarnings), sub: `Commission ${formatCommissionRate(activeVendor.commissionBps)}` },
              { label: 'Open shipments', value: String(kpis.openOrders), sub: 'Awaiting fulfilment' },
              { label: 'Low-stock SKUs', value: String(lowStockVariants.length), sub: `of ${vendorVariants.length} total variants` },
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
              <h2 className="font-serif text-lg font-medium text-[#171614] mb-4">Fulfilment pipeline</h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={statusChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DF" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#57534E' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#57534E' }} />
                    <Tooltip />
                    <Bar dataKey="value" fill="#0B4F3A" radius={[0, 0, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 border border-[#E4E0D8] bg-white p-6">
              <h2 className="font-serif text-lg font-medium text-[#171614] mb-4">Low-stock alerts</h2>
              {lowStockVariants.length === 0 ? (
                <p className="text-xs text-[#57534E]">All SKUs are comfortably above their alert thresholds.</p>
              ) : (
                <ul className="divide-y divide-[#E4E0D8] text-xs">
                  {lowStockVariants.slice(0, 6).map((v) => (
                    <li key={v.variantId} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-mono font-medium text-[#171614] truncate">{v.sku}</p>
                        <p className="text-[#78716C] truncate">{v.optionLabel}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setStockModalVar(v);
                          setStockDelta('10');
                        }}
                        className="font-mono text-[#B91C1C] font-medium hover:underline shrink-0 cursor-pointer"
                      >
                        {v.quantityAvailable} left · Restock
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ORDERS QUEUE */}
      {tab === 'orders' && (
        <div className="space-y-4">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">Store fulfilment queue</h2>
          {orders.length === 0 ? (
            <div className="border border-[#E4E0D8] bg-white p-10 text-center text-sm text-[#57534E]">
              No orders assigned to {activeVendor.name} yet. Place a test order via the storefront to watch it land here.
            </div>
          ) : (
            <div className="space-y-4">
              {orders.map((vo) => {
                const nextAction = getNextVendorFulfilmentAction(vo.status);
                return (
                  <div key={vo.id} className="border border-[#E4E0D8] bg-white p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E4E0D8]">
                      <div className="text-xs space-y-0.5">
                        <p className="font-mono text-sm font-semibold text-[#171614]">{vo.orderNumber}</p>
                        <p className="text-[#57534E]">
                          {vo.customerName} · {vo.deliveryCity}, {vo.deliveryState} · {formatLagosDateTime(vo.createdAtMs)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`text-xs font-medium ${getStatusTextClass(vo.status)}`}>
                          {VENDOR_ORDER_STATUS_LABEL[vo.status]}
                        </span>
                        {nextAction && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => handleAdvanceStatus(vo)}
                            className="px-3.5 py-1.5 bg-[#0B4F3A] text-white text-xs font-medium hover:bg-[#083D2D] disabled:opacity-45 cursor-pointer"
                          >
                            {nextAction.label}
                          </button>
                        )}
                      </div>
                    </div>

                    <ul className="space-y-1 text-xs text-[#3F3D39]">
                      {vo.items.map((item) => (
                        <li key={item.orderItemId} className="flex justify-between gap-2">
                          <span>
                            {item.quantity}× {item.title} ({item.optionLabel}) · <span className="font-mono text-[#78716C]">{item.sku}</span>
                          </span>
                          <span className="font-mono tabular-nums">{formatNaira(item.lineTotalKobo)}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="pt-2 border-t border-dashed border-[#E4E0D8] flex flex-wrap justify-between gap-2 font-mono text-[11px] tabular-nums text-[#78716C]">
                      <span>
                        Your payout: <strong className="text-[#171614]">{formatNaira(vo.vendorShareKobo)}</strong> (commission {formatNaira(vo.commissionKobo)})
                      </span>
                      {vo.trackingCode && (
                        <span>
                          {vo.courier} · {vo.trackingCode}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PRODUCTS CRUD */}
      {tab === 'products' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-2xl font-medium text-[#171614]">Products ({vendorProducts.length})</h2>
            <button
              type="button"
              onClick={openNewProduct}
              className="px-4 py-2 bg-[#0B4F3A] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add product
            </button>
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Product</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Price</th>
                  <th className="px-4 py-3 font-medium text-right">Variants</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {vendorProducts.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-9 bg-[#ECE8DF] border border-[#E4E0D8] overflow-hidden shrink-0">
                          <SafeImage src={p.images[0]} alt={p.title} cropClass={p.imageCrop} />
                        </div>
                        <div>
                          <p className="font-medium text-[#171614]">{p.title}</p>
                          <p className="text-[11px] text-[#78716C]">{p.categorySlug}</p>
                        </div>
                      </div>
                    </td>
                    <td className={`px-4 py-3 font-medium ${getStatusTextClass(p.status)}`}>{p.status}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatNaira(p.minPriceKobo)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{p.variantIds.length}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openEditProduct(p)}
                        className="text-[#0B4F3A] hover:underline font-medium cursor-pointer"
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* INVENTORY */}
      {tab === 'inventory' && (
        <div className="space-y-4">
          <div>
            <h2 className="font-serif text-2xl font-medium text-[#171614]">Inventory ledger</h2>
            <p className="text-xs text-[#57534E] mt-1">
              Audited restock adjustments only modify <span className="font-mono">quantityAvailable</span> and never touch active checkout holds (<span className="font-mono">quantityReserved</span>).
            </p>
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">SKU</th>
                  <th className="px-4 py-3 font-medium">Option</th>
                  <th className="px-4 py-3 font-medium text-right">Price</th>
                  <th className="px-4 py-3 font-medium text-right">Available</th>
                  <th className="px-4 py-3 font-medium text-right">Reserved (held)</th>
                  <th className="px-4 py-3 font-medium text-right">Adjust</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {vendorVariants.map((v) => (
                  <tr key={v.variantId}>
                    <td className="px-4 py-3 font-mono font-medium text-[#171614]">{v.sku}</td>
                    <td className="px-4 py-3 text-[#57534E]">{v.optionLabel}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatNaira(v.priceKobo)}</td>
                    <td
                      className={`px-4 py-3 text-right font-mono tabular-nums font-medium ${
                        v.quantityAvailable === 0
                          ? 'text-[#B91C1C]'
                          : v.quantityAvailable <= v.lowStockThreshold
                          ? 'text-[#B45309]'
                          : 'text-[#15803D]'
                      }`}
                    >
                      {v.quantityAvailable}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#78716C]">
                      {v.quantityReserved}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setStockModalVar(v);
                          setStockDelta('5');
                        }}
                        className="text-[#0B4F3A] hover:underline font-medium cursor-pointer"
                      >
                        Adjust delta
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SHIPPING ZONES */}
      {tab === 'shipping' && (
        <div className="space-y-6">
          <h2 className="font-serif text-2xl font-medium text-[#171614]">Nigerian shipping zones</h2>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Zone</th>
                  <th className="px-4 py-3 font-medium">States</th>
                  <th className="px-4 py-3 font-medium text-right">Fee</th>
                  <th className="px-4 py-3 font-medium text-right">ETA</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {zones.map((z) => (
                  <tr key={z.id}>
                    <td className="px-4 py-3 font-medium text-[#171614] whitespace-nowrap">{z.name}</td>
                    <td className="px-4 py-3 text-[#57534E]">{z.states.join(', ')}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatNaira(z.feeKobo)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{z.etaDays}d</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteVendorShippingZone(activeVendor.id, z.id);
                          await loadVendorData();
                          pushToast('Shipping zone removed.', 'info');
                        }}
                        className="text-[#78716C] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!zoneName.trim() || zoneStates.length === 0) return;
              setBusyAction(true);
              try {
                await upsertVendorShippingZone(activeVendor, {
                  name: zoneName.trim(),
                  states: zoneStates,
                  feeKobo: nairaToKobo(Math.max(0, Number(zoneFeeNaira) || 0)),
                  etaDays: Math.max(1, Math.min(30, Math.floor(Number(zoneEta) || 3))),
                });
                setZoneName('');
                await loadVendorData();
                pushToast('Shipping zone saved.', 'success');
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Unable to save zone.', 'error');
              } finally {
                setBusyAction(false);
              }
            }}
            className="border border-[#E4E0D8] bg-white p-6 space-y-4"
          >
            <h3 className="font-serif text-lg font-medium text-[#171614]">Add shipping zone</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Zone label *</label>
                <input
                  type="text"
                  required
                  value={zoneName}
                  onChange={(e) => setZoneName(e.target.value)}
                  placeholder="Abuja & North Central"
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Flat fee (₦ NGN) *</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={zoneFeeNaira}
                  onChange={(e) => setZoneFeeNaira(e.target.value)}
                  className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Estimated days *</label>
                <input
                  type="number"
                  min="1"
                  max="30"
                  required
                  value={zoneEta}
                  onChange={(e) => setZoneEta(e.target.value)}
                  className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
                />
              </div>
            </div>

            <div>
              <p className="text-xs text-[#57534E] mb-2">Covered Nigerian states ({zoneStates.length} selected)</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-1.5 max-h-44 overflow-y-auto p-3 border border-[#E4E0D8] bg-[#FAF9F6] text-xs">
                {NIGERIAN_STATES.map((st) => {
                  const checked = zoneStates.includes(st);
                  return (
                    <label key={st} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setZoneStates((prev) =>
                            checked ? prev.filter((x) => x !== st) : [...prev, st]
                          )
                        }
                        className="accent-[#0B4F3A]"
                      />
                      <span className="truncate">{st}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={busyAction}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer"
            >
              Save zone
            </button>
          </form>
        </div>
      )}

      {/* EARNINGS & LEDGER */}
      {tab === 'earnings' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="font-serif text-2xl font-medium text-[#171614]">Earnings &amp; split ledger</h2>
              <p className="text-xs text-[#57534E] mt-1">
                Every settled payment appends immutable SALE, DELIVERY, and COMMISSION entries reconciling to your exact payout.
              </p>
            </div>
            <p className="font-mono text-lg font-semibold tabular-nums text-[#0B4F3A]">
              Net: {formatNaira(kpis.netEarnings)}
            </p>
          </div>
          <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] uppercase tracking-wider text-[#57534E]">
                <tr>
                  <th className="px-4 py-3 font-medium">Date (WAT)</th>
                  <th className="px-4 py-3 font-medium">Order</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Mode</th>
                  <th className="px-4 py-3 font-medium">Note</th>
                  <th className="px-4 py-3 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E0D8]">
                {ledger.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#78716C]">
                      No settled ledger entries recorded yet.
                    </td>
                  </tr>
                ) : (
                  ledger.map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-3 font-mono text-[11px] text-[#78716C] whitespace-nowrap">
                        {formatLagosDateTime(e.createdAtMs)}
                      </td>
                      <td className="px-4 py-3 font-mono font-medium">{e.orderNumber}</td>
                      <td className="px-4 py-3 font-mono">{e.type}</td>
                      <td className="px-4 py-3 font-mono text-[#78716C]">{e.payoutMode}</td>
                      <td className="px-4 py-3 text-[#57534E]">{e.note}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-medium ${
                          e.amountKobo < 0 ? 'text-[#B91C1C]' : 'text-[#15803D]'
                        }`}
                      >
                        {e.amountKobo > 0 ? `+${formatNaira(e.amountKobo)}` : formatNaira(e.amountKobo)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STORE PROFILE & PAYOUT BANK */}
      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusyAction(true);
              try {
                await updateVendorProfile(activeVendor.id, profileForm);
                await refreshCatalog();
                pushToast('Store profile updated.', 'success');
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Unable to save profile.', 'error');
              } finally {
                setBusyAction(false);
              }
            }}
            className="border border-[#E4E0D8] bg-white p-6 space-y-4"
          >
            <h2 className="font-serif text-xl font-medium text-[#171614]">Storefront profile</h2>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Store name</label>
              <input
                type="text"
                value={profileForm.name}
                onChange={(e) => setProfileForm((f) => ({ ...f, name: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Tagline</label>
              <input
                type="text"
                value={profileForm.tagline}
                onChange={(e) => setProfileForm((f) => ({ ...f, tagline: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Description</label>
              <textarea
                rows={3}
                value={profileForm.description}
                onChange={(e) => setProfileForm((f) => ({ ...f, description: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#57534E] mb-1">City</label>
                <input
                  type="text"
                  value={profileForm.city}
                  onChange={(e) => setProfileForm((f) => ({ ...f, city: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">State</label>
                <select
                  value={profileForm.state}
                  onChange={(e) => setProfileForm((f) => ({ ...f, state: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
                >
                  {NIGERIAN_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Shipping policy</label>
              <input
                type="text"
                value={profileForm.shippingPolicy}
                onChange={(e) => setProfileForm((f) => ({ ...f, shippingPolicy: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Return policy</label>
              <input
                type="text"
                value={profileForm.returnPolicy}
                onChange={(e) => setProfileForm((f) => ({ ...f, returnPolicy: e.target.value }))}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busyAction}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer"
            >
              Save profile
            </button>
          </form>

          <form onSubmit={handleLinkSubaccount} className="border border-[#E4E0D8] bg-white p-6 space-y-4">
            <h2 className="font-serif text-xl font-medium text-[#171614]">Paystack payout subaccount</h2>
            <p className="text-xs text-[#57534E] leading-relaxed">
              NDPA 2023 privacy rule: full 10-digit account numbers are transmitted directly to Paystack and never stored
              in our database — only the verified subaccount code and last 4 digits are retained.
            </p>

            {activeVendor.payoutVerified && (
              <div className="p-3.5 bg-[#ECFDF5] border border-[#0B4F3A]/30 text-xs space-y-1">
                <p className="font-medium text-[#065F46]">Verified payout linked</p>
                <p className="text-[#171614]">
                  {activeVendor.bankName} · <span className="font-mono">••••{activeVendor.accountLast4}</span> ({activeVendor.accountName})
                </p>
                <p className="font-mono text-[11px] text-[#57534E]">
                  Subaccount: {activeVendor.paystackSubaccountCode} · Commission {formatCommissionRate(activeVendor.commissionBps)}
                </p>
              </div>
            )}

            <div>
              <label className="block text-xs text-[#57534E] mb-1">Nigerian bank</label>
              <select
                value={bankCode}
                onChange={(e) => {
                  setBankCode(e.target.value);
                  setResolvedAccountName('');
                }}
                className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
              >
                {NIGERIAN_BANKS.map((b) => (
                  <option key={b.code} value={b.code}>{b.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#57534E] mb-1">10-digit NUBAN account number</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="0123456789"
                  className="flex-1 px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
                />
                <button
                  type="button"
                  disabled={resolvingBank}
                  onClick={handleResolveBank}
                  className="px-3.5 py-2 border border-[#171614] text-xs font-medium hover:bg-[#F2F0EB] cursor-pointer"
                >
                  {resolvingBank ? 'Checking…' : 'Verify name'}
                </button>
              </div>
            </div>

            {resolvedAccountName && (
              <p className="text-xs text-[#15803D] font-medium">
                Account name: <span className="font-mono">{resolvedAccountName}</span>
              </p>
            )}

            <button
              type="submit"
              disabled={busyAction || accountNumber.length !== 10}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-xs font-medium disabled:opacity-45 cursor-pointer"
            >
              {activeVendor.payoutVerified ? 'Update Paystack subaccount' : 'Create & link subaccount'}
            </button>
          </form>
        </div>
      )}

      {/* PRODUCT MODAL */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setProductModalOpen(false)} />
          <form
            onSubmit={handleSaveProduct}
            className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white border border-[#E4E0D8] p-6 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#E4E0D8]">
              <h3 className="font-serif text-xl font-medium text-[#171614]">
                {editingProduct ? 'Edit product' : 'Create product'}
              </h3>
              <button type="button" onClick={() => setProductModalOpen(false)} className="text-[#78716C] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs text-[#57534E] mb-1">Title *</label>
                <input
                  type="text"
                  required
                  value={prodForm.title}
                  onChange={(e) => setProdForm((f) => ({ ...f, title: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Category *</label>
                <select
                  value={prodForm.categoryId}
                  onChange={(e) => setProdForm((f) => ({ ...f, categoryId: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
                >
                  {catalog.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.parentId ? `↳ ${c.name}` : c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#57534E] mb-1">Status</label>
                <select
                  value={prodForm.status}
                  onChange={(e) => setProdForm((f) => ({ ...f, status: e.target.value as Product['status'] }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
                >
                  <option value="DRAFT">DRAFT (hidden)</option>
                  <option value="ACTIVE" disabled={!canPublishLive}>
                    ACTIVE {canPublishLive ? '(live)' : '(verify payout first)'}
                  </option>
                  <option value="ARCHIVED">ARCHIVED</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-[#57534E] mb-1">Description *</label>
                <textarea
                  rows={3}
                  required
                  value={prodForm.description}
                  onChange={(e) => setProdForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
                />
              </div>
              <div className="sm:col-span-2 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-[#57534E]">Product photo</label>
                  <label className="inline-flex items-center gap-1 text-xs text-[#0B4F3A] hover:underline cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    Signed Cloudinary upload
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleCloudinaryUpload(f);
                      }}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {STUDIO_IMAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.url}
                      type="button"
                      onClick={() => setProdForm((f) => ({ ...f, imageUrl: opt.url }))}
                      className={`px-2.5 py-1 text-[11px] border cursor-pointer ${
                        prodForm.imageUrl === opt.url
                          ? 'border-[#0B4F3A] bg-[#0B4F3A] text-white'
                          : 'border-[#D6D1C7] text-[#57534E]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="border-t border-[#E4E0D8] pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wider font-medium text-[#57534E]">SKU Variants</p>
                <button
                  type="button"
                  onClick={() =>
                    setProdForm((f) => ({
                      ...f,
                      variants: [
                        ...f.variants,
                        {
                          variantId: undefined,
                          sku: `SKU-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
                          optionLabel: `Option ${f.variants.length + 1}`,
                          priceNaira: '15000',
                          quantityAvailable: '8',
                          lowStockThreshold: '3',
                        },
                      ],
                    }))
                  }
                  className="text-xs text-[#0B4F3A] hover:underline cursor-pointer"
                >
                  + Add variant
                </button>
              </div>
              {prodForm.variants.map((v, idx) => (
                <div key={idx} className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 bg-[#FAF9F6] border border-[#E4E0D8] text-xs">
                  <input
                    type="text"
                    required
                    placeholder="SKU"
                    value={v.sku}
                    onChange={(e) =>
                      setProdForm((f) => ({
                        ...f,
                        variants: f.variants.map((x, i) => (i === idx ? { ...x, sku: e.target.value } : x)),
                      }))
                    }
                    className="px-2 py-1.5 border border-[#D6D1C7] bg-white font-mono"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Option label"
                    value={v.optionLabel}
                    onChange={(e) =>
                      setProdForm((f) => ({
                        ...f,
                        variants: f.variants.map((x, i) => (i === idx ? { ...x, optionLabel: e.target.value } : x)),
                      }))
                    }
                    className="px-2 py-1.5 border border-[#D6D1C7] bg-white"
                  />
                  <input
                    type="number"
                    required
                    min="100"
                    placeholder="Price ₦"
                    value={v.priceNaira}
                    onChange={(e) =>
                      setProdForm((f) => ({
                        ...f,
                        variants: f.variants.map((x, i) => (i === idx ? { ...x, priceNaira: e.target.value } : x)),
                      }))
                    }
                    className="px-2 py-1.5 border border-[#D6D1C7] bg-white font-mono"
                  />
                  <input
                    type="number"
                    required
                    min="0"
                    placeholder="Stock"
                    value={v.quantityAvailable}
                    onChange={(e) =>
                      setProdForm((f) => ({
                        ...f,
                        variants: f.variants.map((x, i) => (i === idx ? { ...x, quantityAvailable: e.target.value } : x)),
                      }))
                    }
                    className="px-2 py-1.5 border border-[#D6D1C7] bg-white font-mono"
                  />
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E0D8]">
              <button type="button" onClick={() => setProductModalOpen(false)} className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={busyAction} className="px-5 py-2 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
                {busyAction ? 'Saving…' : 'Save product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DISPATCH TRACKING MODAL */}
      {shipModalVo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setShipModalVo(null)} />
          <form onSubmit={handleDispatchSubmit} className="relative z-10 w-full max-w-md bg-white border border-[#E4E0D8] p-6 space-y-4">
            <h3 className="font-serif text-xl font-medium text-[#171614]">Dispatch {shipModalVo.orderNumber}</h3>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Courier partner *</label>
              <select
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] bg-white text-sm"
              >
                {NIGERIAN_COURIERS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Tracking / waybill code *</label>
              <input
                type="text"
                required
                value={trackingCode}
                onChange={(e) => setTrackingCode(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Shipment note (optional)</label>
              <input
                type="text"
                value={shipNote}
                onChange={(e) => setShipNote(e.target.value)}
                placeholder="Handed to dispatch rider at Lekki hub"
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShipModalVo(null)} className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={busyAction} className="px-5 py-2 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
                Confirm dispatch
              </button>
            </div>
          </form>
        </div>
      )}

      {/* AUDITED STOCK ADJUST MODAL */}
      {stockModalVar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-[#171614]/40" onClick={() => setStockModalVar(null)} />
          <form onSubmit={handleStockAdjust} className="relative z-10 w-full max-w-sm bg-white border border-[#E4E0D8] p-6 space-y-4">
            <h3 className="font-serif text-xl font-medium text-[#171614]">Adjust {stockModalVar.sku}</h3>
            <p className="text-xs text-[#57534E] font-mono tabular-nums">
              Current available: {stockModalVar.quantityAvailable} · Reserved (locked): {stockModalVar.quantityReserved}
            </p>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Delta (positive restock or negative deduction)</label>
              <input
                type="number"
                required
                value={stockDelta}
                onChange={(e) => setStockDelta(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#57534E] mb-1">Audit reason *</label>
              <input
                type="text"
                required
                value={stockReason}
                onChange={(e) => setStockReason(e.target.value)}
                className="w-full px-3 py-2 border border-[#D6D1C7] text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setStockModalVar(null)} className="px-4 py-2 border border-[#D6D1C7] text-xs cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={busyAction} className="px-5 py-2 bg-[#0B4F3A] text-white text-xs font-medium cursor-pointer">
                Apply adjustment
              </button>
            </div>
          </form>
        </div>
      )}
    </ConsoleShell>
  );
};
