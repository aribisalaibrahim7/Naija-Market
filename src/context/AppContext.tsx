import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as fbSignOut, type User as FirebaseUser } from 'firebase/auth';
import { auth, googleAuthProvider, isQuotaExceededError, testFirestoreConnection } from '../lib/firebase.ts';
import type {
  AppNotification,
  CartLineInput,
  ResolvedCartItem,
  ServerConfigInfo,
  UserProfile,
} from '../lib/types.ts';
import {
  clearUserCart,
  DEFAULT_SETTINGS,
  fetchCatalogBundle,
  fetchUserCart,
  fetchUserNotifications,
  markNotificationRead,
  mergeGuestCartIntoFirestore,
  removeUserCartItem,
  syncUserProfile,
  upsertUserCartItem,
  type CatalogBundle,
} from '../services/marketplace.ts';
import { SEED_CATEGORIES, SEED_PRODUCTS, SEED_VARIANTS, SEED_VENDORS } from '../data/seed-catalog.ts';
import { apiClient } from '../services/api.ts';

const GUEST_CART_KEY = 'naija_market_guest_cart_v1';

export interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info';
  text: string;
}

interface AppContextValue {
  route: string;
  queryParams: URLSearchParams;
  navigate: (to: string) => void;

  firebaseUser: FirebaseUser | null;
  profile: UserProfile | null;
  authReady: boolean;
  authBusy: boolean;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;

  serverConfig: ServerConfigInfo;
  catalog: CatalogBundle;
  catalogLoading: boolean;
  refreshCatalog: () => Promise<void>;

  cartLines: CartLineInput[];
  resolvedCart: ResolvedCartItem[];
  cartCount: number;
  cartSubtotalKobo: number;
  bagOpen: boolean;
  setBagOpen: (open: boolean) => void;
  addToCart: (line: CartLineInput, openDrawer?: boolean) => Promise<void>;
  updateCartQty: (variantId: string, quantity: number) => Promise<void>;
  removeFromCart: (variantId: string) => Promise<void>;
  emptyCart: () => Promise<void>;

  notifications: AppNotification[];
  unreadCount: number;
  refreshNotifications: () => Promise<void>;
  markRead: (id: string) => Promise<void>;

  toasts: ToastMessage[];
  pushToast: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: string) => void;
  quotaExceeded: boolean;
}

const initialSeedCatalog: CatalogBundle = {
  categories: SEED_CATEGORIES,
  vendors: SEED_VENDORS,
  products: SEED_PRODUCTS,
  variants: new Map(SEED_VARIANTS.map((v) => [v.variantId, v])),
  settings: DEFAULT_SETTINGS,
};

const defaultServerConfig: ServerConfigInfo = {
  mode: 'test_simulator',
  paystackConfigured: false,
  webhookSecretConfigured: false,
  enforceIpAllowlist: false,
  cloudinaryConfigured: false,
  resendConfigured: false,
  defaultPayoutMode: 'split',
  defaultCommissionBps: 1000,
  defaultReservationTtlMinutes: 30,
};

function parseHashRoute(): { path: string; params: URLSearchParams } {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [pathPart, searchPart] = raw.split('?');
  const normalized = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  return { path: normalized, params: new URLSearchParams(searchPart || '') };
}

function readGuestCart(): CartLineInput[] {
  try {
    const raw = window.localStorage.getItem(GUEST_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.variantId === 'string' && typeof x.productId === 'string' && typeof x.vendorId === 'string' && Number.isInteger(x.quantity) && x.quantity > 0)
      .map((x) => ({
        variantId: x.variantId,
        productId: x.productId,
        vendorId: x.vendorId,
        quantity: Math.min(20, x.quantity),
      }));
  } catch {
    return [];
  }
}

function writeGuestCart(lines: CartLineInput[]) {
  try {
    window.localStorage.setItem(GUEST_CART_KEY, JSON.stringify(lines));
  } catch {
    // Ignore storage quota errors
  }
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loc, setLoc] = useState(parseHashRoute);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);

  const [serverConfig, setServerConfig] = useState<ServerConfigInfo>(defaultServerConfig);
  const [catalog, setCatalog] = useState<CatalogBundle>(initialSeedCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);

  const [cartLines, setCartLines] = useState<CartLineInput[]>(readGuestCart);
  const [bagOpen, setBagOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const pushToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const navigate = useCallback((to: string) => {
    const target = to.startsWith('/') ? to : `/${to}`;
    if (window.location.hash !== `#${target}`) {
      window.location.hash = `#${target}`;
    } else {
      setLoc(parseHashRoute());
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onHash = () => setLoc(parseHashRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Boot connection check & server capabilities
  useEffect(() => {
    testFirestoreConnection();
    apiClient.getConfig().then(setServerConfig).catch(() => {});
  }, []);

  const refreshCatalog = useCallback(
    async (overrideProfile?: UserProfile | null) => {
      const p = overrideProfile !== undefined ? overrideProfile : profile;
      setCatalogLoading(true);
      try {
        const bundle = await fetchCatalogBundle(p?.role === 'ADMIN', p?.uid);
        setCatalog(bundle);
      } catch (err) {
        if (isQuotaExceededError(err)) setQuotaExceeded(true);
      } finally {
        setCatalogLoading(false);
      }
    },
    [profile]
  );

  const refreshNotifications = useCallback(
    async (uidOverride?: string) => {
      const uid = uidOverride || firebaseUser?.uid;
      if (!uid) {
        setNotifications([]);
        return;
      }
      const list = await fetchUserNotifications(uid);
      setNotifications(list);
    },
    [firebaseUser?.uid]
  );

  const refreshProfile = useCallback(async () => {
    if (!firebaseUser) return;
    const synced = await syncUserProfile(firebaseUser);
    setProfile(synced);
    await refreshCatalog(synced);
  }, [firebaseUser, refreshCatalog]);

  // Auth listener + guest cart merge
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser) {
        try {
          const synced = await syncUserProfile(fbUser);
          setProfile(synced);
          const guest = readGuestCart();
          if (guest.length > 0) {
            const merged = await mergeGuestCartIntoFirestore(fbUser.uid, guest);
            writeGuestCart([]);
            setCartLines(merged);
            pushToast(`Merged ${guest.length} item(s) from your guest bag.`, 'info');
          } else {
            const serverCart = await fetchUserCart(fbUser.uid);
            setCartLines(serverCart);
          }
          await Promise.all([refreshCatalog(synced), refreshNotifications(fbUser.uid)]);
        } catch (err) {
          if (isQuotaExceededError(err)) setQuotaExceeded(true);
          console.error('Auth sync error:', err);
        }
      } else {
        setProfile(null);
        setNotifications([]);
        setCartLines(readGuestCart());
        refreshCatalog(null);
      }
      setAuthReady(true);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleAuthProvider);
      pushToast('Signed in to Naija Market.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in cancelled.';
      if (!msg.includes('popup-closed-by-user')) {
        pushToast('Unable to complete Google sign-in. Please allow popups and try again.', 'error');
      }
    } finally {
      setAuthBusy(false);
    }
  }, [pushToast]);

  const signOut = useCallback(async () => {
    await fbSignOut(auth);
    setProfile(null);
    setNotifications([]);
    setCartLines(readGuestCart());
    pushToast('Signed out.', 'info');
    navigate('/');
  }, [navigate, pushToast]);

  // Cart mutations (live prices resolved strictly from catalog variants, never stored in cart)
  const addToCart = useCallback(
    async (line: CartLineInput, openDrawer = true) => {
      const variant = catalog.variants.get(line.variantId);
      if (!variant || variant.quantityAvailable <= 0) {
        pushToast('This variant is currently out of stock.', 'error');
        return;
      }
      const existing = cartLines.find((l) => l.variantId === line.variantId);
      const nextQty = Math.min(20, variant.quantityAvailable, (existing?.quantity || 0) + line.quantity);
      const updatedLine: CartLineInput = { ...line, quantity: nextQty };

      const nextList = existing
        ? cartLines.map((l) => (l.variantId === line.variantId ? updatedLine : l))
        : [...cartLines, updatedLine];

      setCartLines(nextList);
      if (firebaseUser) {
        try {
          await upsertUserCartItem(firebaseUser.uid, updatedLine);
        } catch (err) {
          if (isQuotaExceededError(err)) setQuotaExceeded(true);
        }
      } else {
        writeGuestCart(nextList);
      }
      if (openDrawer) setBagOpen(true);
      pushToast('Added to bag.', 'success');
    },
    [cartLines, catalog.variants, firebaseUser, pushToast]
  );

  const updateCartQty = useCallback(
    async (variantId: string, quantity: number) => {
      if (quantity <= 0) {
        const nextList = cartLines.filter((l) => l.variantId !== variantId);
        setCartLines(nextList);
        if (firebaseUser) {
          await removeUserCartItem(firebaseUser.uid, variantId).catch(() => {});
        } else {
          writeGuestCart(nextList);
        }
        return;
      }
      const target = cartLines.find((l) => l.variantId === variantId);
      if (!target) return;
      const variant = catalog.variants.get(variantId);
      const maxStock = variant ? Math.max(1, variant.quantityAvailable) : 20;
      const clamped = Math.min(20, maxStock, quantity);
      const updated = { ...target, quantity: clamped };
      const nextList = cartLines.map((l) => (l.variantId === variantId ? updated : l));
      setCartLines(nextList);
      if (firebaseUser) {
        await upsertUserCartItem(firebaseUser.uid, updated).catch(() => {});
      } else {
        writeGuestCart(nextList);
      }
    },
    [cartLines, catalog.variants, firebaseUser]
  );

  const removeFromCart = useCallback(
    async (variantId: string) => {
      const nextList = cartLines.filter((l) => l.variantId !== variantId);
      setCartLines(nextList);
      if (firebaseUser) {
        await removeUserCartItem(firebaseUser.uid, variantId).catch(() => {});
      } else {
        writeGuestCart(nextList);
      }
    },
    [cartLines, firebaseUser]
  );

  const emptyCart = useCallback(async () => {
    const ids = cartLines.map((l) => l.variantId);
    setCartLines([]);
    if (firebaseUser) {
      await clearUserCart(firebaseUser.uid, ids).catch(() => {});
    } else {
      writeGuestCart([]);
    }
  }, [cartLines, firebaseUser]);

  const markRead = useCallback(async (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    await markNotificationRead(id).catch(() => {});
  }, []);

  const resolvedCart = useMemo<ResolvedCartItem[]>(() => {
    const out: ResolvedCartItem[] = [];
    for (const line of cartLines) {
      const product = catalog.products.find((p) => p.id === line.productId);
      const variant = catalog.variants.get(line.variantId);
      const vendor = catalog.vendors.find((v) => v.id === line.vendorId);
      if (!product || !variant || !vendor) continue;
      let warning: ResolvedCartItem['warning'];
      if (product.status !== 'ACTIVE' || vendor.status !== 'ACTIVE') warning = 'UNAVAILABLE';
      else if (variant.quantityAvailable <= 0) warning = 'OUT_OF_STOCK';
      else if (line.quantity > variant.quantityAvailable) warning = 'REDUCED_STOCK';

      out.push({
        ...line,
        product,
        variant,
        vendor,
        lineTotalKobo: variant.priceKobo * line.quantity,
        warning,
      });
    }
    return out;
  }, [cartLines, catalog.products, catalog.variants, catalog.vendors]);

  const cartCount = useMemo(() => resolvedCart.reduce((acc, i) => acc + i.quantity, 0), [resolvedCart]);
  const cartSubtotalKobo = useMemo(() => resolvedCart.reduce((acc, i) => acc + i.lineTotalKobo, 0), [resolvedCart]);
  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);

  const value: AppContextValue = {
    route: loc.path,
    queryParams: loc.params,
    navigate,
    firebaseUser,
    profile,
    authReady,
    authBusy,
    signInWithGoogle,
    signOut,
    refreshProfile,
    serverConfig,
    catalog,
    catalogLoading,
    refreshCatalog,
    cartLines,
    resolvedCart,
    cartCount,
    cartSubtotalKobo,
    bagOpen,
    setBagOpen,
    addToCart,
    updateCartQty,
    removeFromCart,
    emptyCart,
    notifications,
    unreadCount,
    refreshNotifications,
    markRead,
    toasts,
    pushToast,
    dismissToast,
    quotaExceeded,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
