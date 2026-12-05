import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase.ts';
import type {
  Address,
  AddressSnapshot,
  AppNotification,
  AuditLog,
  CartLineInput,
  Category,
  InventoryVariant,
  LedgerEntry,
  Order,
  OrderItemSnapshot,
  OutboxEvent,
  Payment,
  PayoutMode,
  PlatformSettings,
  Product,
  Refund,
  Review,
  ShipmentEvent,
  ShippingZone,
  StockReservation,
  UserProfile,
  Vendor,
  VendorOrder,
  VendorOrderStatus,
  WebhookEvent,
} from '../lib/types.ts';
import {
  computeVendorShippingFee,
  SEED_CATEGORIES,
  SEED_PRODUCTS,
  SEED_REVIEWS,
  SEED_VARIANTS,
  SEED_VENDORS,
} from '../data/seed-catalog.ts';
import { computeOrderSplit, slugify } from '../lib/money.ts';
import { canTransitionVendorOrder, deriveParentOrderStatus } from '../lib/state-machines.ts';
import { apiClient } from './api.ts';

function tsToMs(val: unknown, fallback = Date.now()): number {
  if (!val) return fallback;
  if (typeof val === 'number') return val;
  if (typeof val === 'object' && 'toMillis' in val && typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  return fallback;
}

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function makeOrderNumber(): string {
  const rand = Math.floor(10000 + Math.random() * 89999);
  const d = new Date();
  const ym = `${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `NM-${ym}-${rand}`;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  commissionBps: 1000,
  reservationTtlMinutes: 30,
  payoutMode: 'split',
  catalogSeeded: false,
};

// ─────────────────────────────────────────────────────────────────────────────
// User Profile & Auth Sync
// ─────────────────────────────────────────────────────────────────────────────
export async function syncUserProfile(fbUser: FirebaseUser): Promise<UserProfile> {
  const path = `users/${fbUser.uid}`;
  try {
    const ref = doc(db, 'users', fbUser.uid);
    const snap = await getDoc(ref);
    const email = (fbUser.email || '').toLowerCase();
    const isBootstrapAdmin = email === BOOTSTRAPPED_ADMIN_EMAIL && fbUser.emailVerified;

    if (!snap.exists()) {
      const displayName = (fbUser.displayName || email.split('@')[0] || 'Shopper').slice(0, 120);
      const role = isBootstrapAdmin ? 'ADMIN' : 'CUSTOMER';
      const payload = stripUndefined({
        uid: fbUser.uid,
        email,
        displayName,
        photoUrl: fbUser.photoURL ? fbUser.photoURL.slice(0, 500) : undefined,
        role,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(ref, payload);

      if (isBootstrapAdmin) {
        const adminRef = doc(db, 'admins', fbUser.uid);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) {
          await setDoc(adminRef, {
            uid: fbUser.uid,
            email,
            createdAt: serverTimestamp(),
          });
        }
      }

      return {
        uid: fbUser.uid,
        email,
        displayName,
        photoUrl: fbUser.photoURL || undefined,
        role,
        status: 'ACTIVE',
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
    }

    const d = snap.data();
    return {
      uid: d.uid,
      email: d.email,
      displayName: d.displayName,
      photoUrl: d.photoUrl,
      role: isBootstrapAdmin ? 'ADMIN' : d.role,
      status: d.status,
      vendorId: d.vendorId,
      createdAtMs: tsToMs(d.createdAt),
      updatedAtMs: tsToMs(d.updatedAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Public Catalog Bundle (merges curated Nigerian seed baseline with live Firestore docs)
// ─────────────────────────────────────────────────────────────────────────────
export interface CatalogBundle {
  categories: Category[];
  vendors: Vendor[];
  products: Product[];
  variants: Map<string, InventoryVariant>;
  settings: PlatformSettings;
}

export async function fetchCatalogBundle(isAdmin = false, currentUid?: string): Promise<CatalogBundle> {
  const catMap = new Map<string, Category>(SEED_CATEGORIES.map((c) => [c.id, c]));
  const vendorMap = new Map<string, Vendor>(SEED_VENDORS.map((v) => [v.id, { ...v }]));
  const variantMap = new Map<string, InventoryVariant>(SEED_VARIANTS.map((v) => [v.variantId, { ...v }]));
  const productMap = new Map<string, Product>(SEED_PRODUCTS.map((p) => [p.id, { ...p }]));
  let settings: PlatformSettings = { ...DEFAULT_SETTINGS };

  try {
    const [settingsSnap, catsSnap, vendorsSnap, productsSnap, invSnap] = await Promise.all([
      getDoc(doc(db, 'settings', 'platform')).catch(() => null),
      getDocs(query(collection(db, 'categories'), orderBy('sortOrder'), limit(60))).catch(() => null),
      getDocs(
        isAdmin
          ? query(collection(db, 'vendors'), limit(60))
          : query(collection(db, 'vendors'), where('status', '==', 'ACTIVE'), limit(60))
      ).catch(() => null),
      getDocs(
        isAdmin
          ? query(collection(db, 'products'), limit(120))
          : query(collection(db, 'products'), where('status', '==', 'ACTIVE'), limit(120))
      ).catch(() => null),
      getDocs(query(collection(db, 'inventory'), where('quantityAvailable', '>=', 0), limit(250))).catch(() => null),
    ]);

    if (settingsSnap && settingsSnap.exists()) {
      const s = settingsSnap.data();
      settings = {
        commissionBps: Number(s.commissionBps ?? 1000),
        reservationTtlMinutes: Number(s.reservationTtlMinutes ?? 30),
        payoutMode: s.payoutMode === 'ledger' ? 'ledger' : 'split',
        catalogSeeded: Boolean(s.catalogSeeded),
        updatedAtMs: tsToMs(s.updatedAt),
      };
    }

    catsSnap?.forEach((d) => {
      const data = d.data();
      catMap.set(d.id, {
        id: d.id,
        name: data.name,
        slug: data.slug,
        parentId: data.parentId,
        description: data.description,
        imageUrl: data.imageUrl,
        sortOrder: data.sortOrder,
        createdAtMs: tsToMs(data.createdAt),
      });
    });

    vendorsSnap?.forEach((d) => {
      const data = d.data();
      const seed = vendorMap.get(d.id);
      vendorMap.set(d.id, {
        id: d.id,
        ownerUid: data.ownerUid,
        name: data.name,
        slug: data.slug,
        tagline: data.tagline,
        description: data.description,
        city: data.city,
        state: data.state,
        logoUrl: data.logoUrl,
        bannerUrl: data.bannerUrl || seed?.bannerUrl,
        returnPolicy: data.returnPolicy,
        shippingPolicy: data.shippingPolicy,
        status: data.status,
        commissionBps: data.commissionBps,
        paystackSubaccountCode: data.paystackSubaccountCode,
        bankName: data.bankName,
        bankCode: data.bankCode,
        accountName: data.accountName,
        accountLast4: data.accountLast4,
        payoutVerified: Boolean(data.payoutVerified),
        ratingAvg: Number(data.ratingAvg ?? 0),
        ratingCount: Number(data.ratingCount ?? 0),
        shippingZones: seed?.shippingZones,
        createdAtMs: tsToMs(data.createdAt),
        updatedAtMs: tsToMs(data.updatedAt),
        isSeeded: false,
      });
    });

    // Also include signed-in vendor's own store (even if PENDING/SUSPENDED)
    if (currentUid && !isAdmin) {
      const ownVendorSnap = await getDocs(
        query(collection(db, 'vendors'), where('ownerUid', '==', currentUid), limit(3))
      ).catch(() => null);
      ownVendorSnap?.forEach((d) => {
        const data = d.data();
        const seed = vendorMap.get(d.id);
        vendorMap.set(d.id, {
          id: d.id,
          ownerUid: data.ownerUid,
          name: data.name,
          slug: data.slug,
          tagline: data.tagline,
          description: data.description,
          city: data.city,
          state: data.state,
          logoUrl: data.logoUrl,
          bannerUrl: data.bannerUrl || seed?.bannerUrl,
          returnPolicy: data.returnPolicy,
          shippingPolicy: data.shippingPolicy,
          status: data.status,
          commissionBps: data.commissionBps,
          paystackSubaccountCode: data.paystackSubaccountCode,
          bankName: data.bankName,
          bankCode: data.bankCode,
          accountName: data.accountName,
          accountLast4: data.accountLast4,
          payoutVerified: Boolean(data.payoutVerified),
          ratingAvg: Number(data.ratingAvg ?? 0),
          ratingCount: Number(data.ratingCount ?? 0),
          shippingZones: seed?.shippingZones,
          createdAtMs: tsToMs(data.createdAt),
          updatedAtMs: tsToMs(data.updatedAt),
          isSeeded: false,
        });
      });

      const ownProductsSnap = await getDocs(
        query(collection(db, 'products'), where('vendorOwnerUid', '==', currentUid), limit(60))
      ).catch(() => null);
      ownProductsSnap?.forEach((d) => {
        const data = d.data();
        productMap.set(d.id, {
          id: d.id,
          vendorId: data.vendorId,
          vendorOwnerUid: data.vendorOwnerUid,
          vendorName: data.vendorName,
          vendorSlug: data.vendorSlug,
          categoryId: data.categoryId,
          categorySlug: data.categorySlug,
          parentCategorySlug: data.parentCategorySlug,
          title: data.title,
          slug: data.slug,
          description: data.description,
          origin: data.origin,
          status: data.status,
          images: data.images || [],
          imageCrop: data.imageCrop,
          minPriceKobo: data.minPriceKobo,
          maxPriceKobo: data.maxPriceKobo,
          ratingAvg: Number(data.ratingAvg ?? 0),
          ratingCount: Number(data.ratingCount ?? 0),
          featured: Boolean(data.featured),
          variantIds: data.variantIds || [],
          createdAtMs: tsToMs(data.createdAt),
          updatedAtMs: tsToMs(data.updatedAt),
          isSeeded: false,
        });
      });
    }

    invSnap?.forEach((d) => {
      const data = d.data();
      variantMap.set(d.id, {
        variantId: d.id,
        productId: data.productId,
        vendorId: data.vendorId,
        vendorOwnerUid: data.vendorOwnerUid,
        sku: data.sku,
        optionLabel: data.optionLabel,
        priceKobo: data.priceKobo,
        quantityAvailable: data.quantityAvailable,
        quantityReserved: data.quantityReserved,
        lowStockThreshold: data.lowStockThreshold,
        updatedAtMs: tsToMs(data.updatedAt),
      });
    });

    productsSnap?.forEach((d) => {
      const data = d.data();
      productMap.set(d.id, {
        id: d.id,
        vendorId: data.vendorId,
        vendorOwnerUid: data.vendorOwnerUid,
        vendorName: data.vendorName,
        vendorSlug: data.vendorSlug,
        categoryId: data.categoryId,
        categorySlug: data.categorySlug,
        parentCategorySlug: data.parentCategorySlug,
        title: data.title,
        slug: data.slug,
        description: data.description,
        origin: data.origin,
        status: data.status,
        images: data.images || [],
        imageCrop: data.imageCrop,
        minPriceKobo: data.minPriceKobo,
        maxPriceKobo: data.maxPriceKobo,
        ratingAvg: Number(data.ratingAvg ?? 0),
        ratingCount: Number(data.ratingCount ?? 0),
        featured: Boolean(data.featured),
        variantIds: data.variantIds || [],
        createdAtMs: tsToMs(data.createdAt),
        updatedAtMs: tsToMs(data.updatedAt),
        isSeeded: false,
      });
    });
  } catch (err) {
    console.warn('Partial catalog refresh fallback to seed baseline:', err);
  }

  // Attach live variants to each product
  const products = [...productMap.values()].map((p) => {
    const vars = p.variantIds
      .map((vid) => variantMap.get(vid))
      .filter((v): v is InventoryVariant => Boolean(v));
    const prices = vars.map((v) => v.priceKobo);
    return {
      ...p,
      variants: vars,
      minPriceKobo: prices.length > 0 ? Math.min(...prices) : p.minPriceKobo,
      maxPriceKobo: prices.length > 0 ? Math.max(...prices) : p.maxPriceKobo,
    };
  });

  const categories = [...catMap.values()].sort((a, b) => a.sortOrder - b.sortOrder);
  const vendors = [...vendorMap.values()];

  return { categories, vendors, products, variants: variantMap, settings };
}

export async function fetchVendorShippingZones(vendorId: string, fallbackZones?: ShippingZone[]): Promise<ShippingZone[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'vendors', vendorId, 'shippingZones'), where('vendorId', '==', vendorId), limit(20))
    );
    if (snap.empty) return fallbackZones ?? [];
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        vendorId: data.vendorId,
        ownerUid: data.ownerUid,
        name: data.name,
        states: data.states || [],
        feeKobo: data.feeKobo,
        etaDays: data.etaDays,
        updatedAtMs: tsToMs(data.updatedAt),
      };
    });
  } catch {
    return fallbackZones ?? [];
  }
}

/**
 * Explicit Admin action to persist curated baseline catalog into Firestore (chunked batches).
 */
export async function seedCatalogToFirestore(actor: UserProfile): Promise<{ written: number }> {
  if (actor.role !== 'ADMIN') throw new Error('Only administrators can seed the catalog.');
  let written = 0;

  const commitChunk = async (ops: Array<(batch: ReturnType<typeof writeBatch>) => void>) => {
    const CHUNK = 350;
    for (let i = 0; i < ops.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + CHUNK)) op(batch);
      await batch.commit();
      written += Math.min(CHUNK, ops.length - i);
    }
  };

  try {
    const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

    ops.push((b) =>
      b.set(doc(db, 'settings', 'platform'), {
        commissionBps: DEFAULT_SETTINGS.commissionBps,
        reservationTtlMinutes: DEFAULT_SETTINGS.reservationTtlMinutes,
        payoutMode: DEFAULT_SETTINGS.payoutMode,
        catalogSeeded: true,
        updatedAt: serverTimestamp(),
      })
    );

    for (const c of SEED_CATEGORIES) {
      ops.push((b) =>
        b.set(
          doc(db, 'categories', c.id),
          stripUndefined({
            id: c.id,
            name: c.name,
            slug: c.slug,
            parentId: c.parentId,
            description: c.description,
            imageUrl: c.imageUrl,
            sortOrder: c.sortOrder,
            createdAt: serverTimestamp(),
          })
        )
      );
    }

    for (const v of SEED_VENDORS) {
      ops.push((b) =>
        b.set(
          doc(db, 'vendors', v.id),
          stripUndefined({
            id: v.id,
            ownerUid: v.ownerUid,
            name: v.name,
            slug: v.slug,
            tagline: v.tagline,
            description: v.description,
            city: v.city,
            state: v.state,
            bannerUrl: v.bannerUrl,
            returnPolicy: v.returnPolicy,
            shippingPolicy: v.shippingPolicy,
            status: v.status,
            commissionBps: v.commissionBps,
            paystackSubaccountCode: v.paystackSubaccountCode,
            bankName: v.bankName,
            bankCode: v.bankCode,
            accountName: v.accountName,
            accountLast4: v.accountLast4,
            payoutVerified: v.payoutVerified,
            ratingAvg: v.ratingAvg,
            ratingCount: v.ratingCount,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        )
      );
      for (const z of v.shippingZones || []) {
        ops.push((b) =>
          b.set(doc(db, 'vendors', v.id, 'shippingZones', z.id), {
            vendorId: v.id,
            ownerUid: v.ownerUid,
            name: z.name,
            states: z.states,
            feeKobo: z.feeKobo,
            etaDays: z.etaDays,
            updatedAt: serverTimestamp(),
          })
        );
      }
    }

    for (const p of SEED_PRODUCTS) {
      ops.push((b) =>
        b.set(
          doc(db, 'products', p.id),
          stripUndefined({
            id: p.id,
            vendorId: p.vendorId,
            vendorOwnerUid: p.vendorOwnerUid,
            vendorName: p.vendorName,
            vendorSlug: p.vendorSlug,
            categoryId: p.categoryId,
            categorySlug: p.categorySlug,
            parentCategorySlug: p.parentCategorySlug,
            title: p.title,
            slug: p.slug,
            description: p.description,
            origin: p.origin,
            status: p.status,
            images: p.images,
            imageCrop: p.imageCrop,
            minPriceKobo: p.minPriceKobo,
            maxPriceKobo: p.maxPriceKobo,
            ratingAvg: p.ratingAvg,
            ratingCount: p.ratingCount,
            featured: p.featured,
            variantIds: p.variantIds,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        )
      );
    }

    for (const inv of SEED_VARIANTS) {
      ops.push((b) =>
        b.set(doc(db, 'inventory', inv.variantId), {
          variantId: inv.variantId,
          productId: inv.productId,
          vendorId: inv.vendorId,
          vendorOwnerUid: inv.vendorOwnerUid,
          sku: inv.sku,
          optionLabel: inv.optionLabel,
          priceKobo: inv.priceKobo,
          quantityAvailable: inv.quantityAvailable,
          quantityReserved: 0,
          lowStockThreshold: inv.lowStockThreshold,
          updatedAt: serverTimestamp(),
        })
      );
    }

    await commitChunk(ops);
    await writeAuditLog(actor, 'CATALOG_SEEDED', 'system', 'platform', `Seeded ${written} catalog documents into Firestore.`);
    return { written };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'products');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Audit, Notification & Outbox Helpers
// ─────────────────────────────────────────────────────────────────────────────
export async function writeAuditLog(
  actor: { uid: string; email: string; role: UserProfile['role'] | 'SYSTEM' },
  action: string,
  entityType: string,
  entityId: string,
  details: string
): Promise<void> {
  const id = makeId('aud');
  try {
    await setDoc(doc(db, 'auditLogs', id), {
      actorUid: actor.uid,
      actorEmail: actor.email.slice(0, 254),
      actorRole: actor.role,
      action: action.slice(0, 100),
      entityType: entityType.slice(0, 60),
      entityId: entityId.slice(0, 128),
      details: details.slice(0, 600),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write skipped:', err);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Saved Nigerian Addresses (PII isolated under /users/{uid}/addresses)
// ─────────────────────────────────────────────────────────────────────────────
export async function fetchUserAddresses(uid: string): Promise<Address[]> {
  const path = `users/${uid}/addresses`;
  try {
    const snap = await getDocs(
      query(collection(db, path), where('userId', '==', uid), limit(20))
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: data.userId,
        fullName: data.fullName,
        phone: data.phone,
        street: data.street,
        city: data.city,
        state: data.state,
        landmark: data.landmark || '',
        isDefault: Boolean(data.isDefault),
        createdAtMs: tsToMs(data.createdAt),
        updatedAtMs: tsToMs(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveUserAddress(
  uid: string,
  input: Omit<Address, 'id' | 'userId' | 'createdAtMs' | 'updatedAtMs'>,
  existingId?: string
): Promise<Address> {
  const id = existingId || makeId('addr');
  const path = `users/${uid}/addresses/${id}`;
  try {
    const ref = doc(db, 'users', uid, 'addresses', id);
    if (existingId) {
      await updateDoc(
        ref,
        stripUndefined({
          fullName: input.fullName,
          phone: input.phone,
          street: input.street,
          city: input.city,
          state: input.state,
          landmark: input.landmark || '',
          isDefault: Boolean(input.isDefault),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      await setDoc(
        ref,
        stripUndefined({
          userId: uid,
          fullName: input.fullName,
          phone: input.phone,
          street: input.street,
          city: input.city,
          state: input.state,
          landmark: input.landmark || '',
          isDefault: Boolean(input.isDefault),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
    return { id, userId: uid, ...input, updatedAtMs: Date.now() };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteUserAddress(uid: string, addressId: string): Promise<void> {
  const path = `users/${uid}/addresses/${addressId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'addresses', addressId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Persistent Cart (holds variantId & quantity ONLY, never prices)
// ─────────────────────────────────────────────────────────────────────────────
export async function fetchUserCart(uid: string): Promise<CartLineInput[]> {
  const path = `users/${uid}/cartItems`;
  try {
    const snap = await getDocs(query(collection(db, path), where('userId', '==', uid), limit(50)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        variantId: data.variantId,
        productId: data.productId,
        vendorId: data.vendorId,
        quantity: data.quantity,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function upsertUserCartItem(uid: string, line: CartLineInput): Promise<void> {
  const path = `users/${uid}/cartItems/${line.variantId}`;
  try {
    const clampedQty = Math.max(1, Math.min(20, Math.floor(line.quantity)));
    await setDoc(doc(db, 'users', uid, 'cartItems', line.variantId), {
      userId: uid,
      variantId: line.variantId,
      productId: line.productId,
      vendorId: line.vendorId,
      quantity: clampedQty,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeUserCartItem(uid: string, variantId: string): Promise<void> {
  const path = `users/${uid}/cartItems/${variantId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cartItems', variantId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearUserCart(uid: string, variantIds: string[]): Promise<void> {
  if (variantIds.length === 0) return;
  try {
    const batch = writeBatch(db);
    for (const vid of variantIds) {
      batch.delete(doc(db, 'users', uid, 'cartItems', vid));
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/cartItems`);
  }
}

export async function mergeGuestCartIntoFirestore(uid: string, guestLines: CartLineInput[]): Promise<CartLineInput[]> {
  const existing = await fetchUserCart(uid);
  if (guestLines.length === 0) return existing;

  const merged = new Map<string, CartLineInput>(existing.map((l) => [l.variantId, { ...l }]));
  const batch = writeBatch(db);
  for (const g of guestLines) {
    const prev = merged.get(g.variantId);
    const nextQty = Math.max(1, Math.min(20, (prev?.quantity || 0) + g.quantity));
    const next: CartLineInput = {
      variantId: g.variantId,
      productId: g.productId,
      vendorId: g.vendorId,
      quantity: nextQty,
    };
    merged.set(g.variantId, next);
    batch.set(doc(db, 'users', uid, 'cartItems', g.variantId), {
      userId: uid,
      ...next,
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
  return [...merged.values()];
}

// ─────────────────────────────────────────────────────────────────────────────
// Checkout: Idempotent Order Creation + Atomic Stock Reservation
// ─────────────────────────────────────────────────────────────────────────────
export async function createOrderAndReserveStock(params: {
  actor: UserProfile;
  idempotencyKey: string;
  address: AddressSnapshot;
  lines: CartLineInput[];
  catalog: CatalogBundle;
}): Promise<{ order: Order; vendorOrders: VendorOrder[]; replayed: boolean }> {
  const { actor, idempotencyKey, address, lines, catalog } = params;
  if (actor.status === 'SUSPENDED') {
    throw new Error('Your account is suspended and cannot place orders.');
  }
  if (lines.length === 0) {
    throw new Error('Your shopping bag is empty.');
  }

  const cleanIdemKey = idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const idemDocId = `${actor.uid.slice(0, 36)}_${cleanIdemKey}`;
  const ttlMinutes = catalog.settings.reservationTtlMinutes || 30;
  const payoutMode: PayoutMode = catalog.settings.payoutMode || 'split';

  // Ensure seeded inventory docs exist when Admin checks out (zero manual step required!)
  const sortedLines = [...lines].sort((a, b) => a.variantId.localeCompare(b.variantId));

  // Fetch shipping zones per involved vendor outside the transaction
  const uniqueVendorIds = [...new Set(sortedLines.map((l) => l.vendorId))];
  const zoneByVendor = new Map<string, { feeKobo: number; etaDays: number; zoneName: string }>();
  for (const vid of uniqueVendorIds) {
    const v = catalog.vendors.find((x) => x.id === vid);
    if (!v || v.status !== 'ACTIVE') {
      throw new Error(`Store "${v?.name || vid}" is currently unavailable for checkout.`);
    }
    const zones = await fetchVendorShippingZones(vid, v.shippingZones);
    zoneByVendor.set(vid, computeVendorShippingFee({ ...v, shippingZones: zones }, address.state));
  }

  // Lazy release any expired reservations owned by this customer before reserving
  const nowMs = Date.now();
  try {
    const activeResSnap = await getDocs(
      query(
        collection(db, 'stockReservations'),
        where('customerId', '==', actor.uid),
        where('status', '==', 'ACTIVE'),
        limit(30)
      )
    );
    for (const rDoc of activeResSnap.docs) {
      const r = rDoc.data();
      if (Number(r.expiresAtMs) <= nowMs) {
        await releaseSingleReservation(rDoc.id, 'EXPIRED').catch(() => {});
      }
    }
  } catch {
    // Non-blocking lazy release
  }

  const orderId = makeId('ord');
  const orderNumber = makeOrderNumber();
  const expiresAtMs = Date.now() + ttlMinutes * 60 * 1000;

  try {
    const result = await runTransaction(db, async (tx) => {
      // 1. Idempotency check
      const idemRef = doc(db, 'orderIdempotency', idemDocId);
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists()) {
        const existingOrderId = idemSnap.data().orderId as string;
        const existingOrderSnap = await tx.get(doc(db, 'orders', existingOrderId));
        if (existingOrderSnap.exists()) {
          return { replayed: true as const, existingOrderId };
        }
      }

      // 2. Read all inventory rows in sorted variantId order (deadlock-free)
      const invReads: Array<{
        line: CartLineInput;
        product: Product;
        vendor: Vendor;
        seedVariant: InventoryVariant;
        invRef: ReturnType<typeof doc>;
        existsInDb: boolean;
        livePriceKobo: number;
        liveAvailable: number;
        liveReserved: number;
        sku: string;
        optionLabel: string;
        lowStockThreshold: number;
      }> = [];

      for (const line of sortedLines) {
        const product = catalog.products.find((p) => p.id === line.productId);
        const vendor = catalog.vendors.find((v) => v.id === line.vendorId);
        const seedVariant = catalog.variants.get(line.variantId);
        if (!product || !vendor || !seedVariant) {
          throw new Error('One or more items in your bag are no longer available.');
        }

        const invRef = doc(db, 'inventory', line.variantId);
        const invSnap = await tx.get(invRef);

        if (invSnap.exists()) {
          const d = invSnap.data();
          invReads.push({
            line,
            product,
            vendor,
            seedVariant,
            invRef,
            existsInDb: true,
            livePriceKobo: Number(d.priceKobo),
            liveAvailable: Number(d.quantityAvailable),
            liveReserved: Number(d.quantityReserved),
            sku: String(d.sku),
            optionLabel: String(d.optionLabel),
            lowStockThreshold: Number(d.lowStockThreshold ?? 5),
          });
        } else {
          // If admin/vendor owns or catalog not yet seeded:
          if (actor.role !== 'ADMIN' && vendor.ownerUid !== actor.uid) {
            throw new Error(
              'Live inventory is not initialized yet. Sign in as the store admin to initialize the catalog in Admin → Settings.'
            );
          }
          invReads.push({
            line,
            product,
            vendor,
            seedVariant,
            invRef,
            existsInDb: false,
            livePriceKobo: seedVariant.priceKobo,
            liveAvailable: seedVariant.quantityAvailable,
            liveReserved: 0,
            sku: seedVariant.sku,
            optionLabel: seedVariant.optionLabel,
            lowStockThreshold: seedVariant.lowStockThreshold,
          });
        }
      }

      // 3. Guarded stock check (atomic conditional reservation)
      for (const row of invReads) {
        if (row.liveAvailable < row.line.quantity) {
          throw new Error(
            `OUT_OF_STOCK: Only ${row.liveAvailable} unit(s) left for "${row.product.title} — ${row.optionLabel}".`
          );
        }
      }

      // 4. Group by vendor & compute exact server-side integer kobo totals + dynamic split
      const grouped = new Map<string, typeof invReads>();
      for (const row of invReads) {
        const arr = grouped.get(row.vendor.id) || [];
        arr.push(row);
        grouped.set(row.vendor.id, arr);
      }

      const splitInputs = [...grouped.entries()].map(([vendorId, rows]) => {
        const vendor = rows[0].vendor;
        const subtotalKobo = rows.reduce((sum, r) => sum + r.livePriceKobo * r.line.quantity, 0);
        const ship = zoneByVendor.get(vendorId)!;
        return {
          vendorId,
          vendorName: vendor.name,
          subaccountCode: vendor.paystackSubaccountCode,
          subtotalKobo,
          deliveryKobo: ship.feeKobo,
          commissionBps: vendor.commissionBps ?? catalog.settings.commissionBps,
        };
      });

      const orderSplit = computeOrderSplit(splitInputs);

      // 5. Commit all writes atomically in this single transaction
      for (const row of invReads) {
        const nextAvailable = row.liveAvailable - row.line.quantity;
        const nextReserved = row.liveReserved + row.line.quantity;
        if (row.existsInDb) {
          tx.update(row.invRef, {
            quantityAvailable: nextAvailable,
            quantityReserved: nextReserved,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(row.invRef, {
            variantId: row.line.variantId,
            productId: row.product.id,
            vendorId: row.vendor.id,
            vendorOwnerUid: row.vendor.ownerUid,
            sku: row.sku,
            optionLabel: row.optionLabel,
            priceKobo: row.livePriceKobo,
            quantityAvailable: nextAvailable,
            quantityReserved: nextReserved,
            lowStockThreshold: row.lowStockThreshold,
            updatedAt: serverTimestamp(),
          });
        }

        const resDocId = `${orderId}_${row.line.variantId}`.slice(0, 120);
        tx.set(doc(db, 'stockReservations', resDocId), {
          orderId,
          customerId: actor.uid,
          variantId: row.line.variantId,
          vendorId: row.vendor.id,
          quantity: row.line.quantity,
          status: 'ACTIVE',
          expiresAtMs,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(idemRef, {
        customerId: actor.uid,
        orderId,
        idempotencyKey: cleanIdemKey,
        createdAt: serverTimestamp(),
      });

      const orderDocData = {
        id: orderId,
        orderNumber,
        customerId: actor.uid,
        customerEmail: actor.email,
        idempotencyKey: cleanIdemKey,
        status: 'PENDING_PAYMENT' as const,
        subtotalKobo: orderSplit.subtotalKobo,
        deliveryKobo: orderSplit.deliveryKobo,
        totalKobo: orderSplit.totalKobo,
        currency: 'NGN' as const,
        payoutMode,
        addressSnapshot: stripUndefined({
          fullName: address.fullName,
          phone: address.phone,
          street: address.street,
          city: address.city,
          state: address.state,
          landmark: address.landmark || '',
        }),
        vendorIds: uniqueVendorIds,
        reservationExpiresAtMs: expiresAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      tx.set(doc(db, 'orders', orderId), orderDocData);

      const createdVendorOrders: VendorOrder[] = [];
      for (const vs of orderSplit.vendors) {
        const rows = grouped.get(vs.vendorId)!;
        const vendor = rows[0].vendor;
        const ship = zoneByVendor.get(vs.vendorId)!;
        const voId = `${orderId}_${vs.vendorId.slice(-8)}`.slice(0, 120);
        const items: OrderItemSnapshot[] = rows.map((r, idx) => ({
          orderItemId: `${voId}_it${idx + 1}`,
          productId: r.product.id,
          productSlug: r.product.slug,
          variantId: r.line.variantId,
          sku: r.sku,
          title: r.product.title,
          optionLabel: r.optionLabel,
          imageUrl: r.product.images[0] || '',
          imageCrop: r.product.imageCrop || 'object-center',
          unitPriceKobo: r.livePriceKobo,
          quantity: r.line.quantity,
          lineTotalKobo: r.livePriceKobo * r.line.quantity,
        }));

        tx.set(
          doc(db, 'vendorOrders', voId),
          stripUndefined({
            id: voId,
            orderId,
            orderNumber,
            customerId: actor.uid,
            customerName: address.fullName,
            deliveryState: address.state,
            deliveryCity: address.city,
            vendorId: vendor.id,
            vendorOwnerUid: vendor.ownerUid,
            vendorName: vendor.name,
            vendorSubaccountCode: vendor.paystackSubaccountCode,
            status: 'PENDING',
            subtotalKobo: vs.subtotalKobo,
            deliveryKobo: vs.deliveryKobo,
            commissionBps: vs.commissionBps,
            commissionKobo: vs.commissionKobo,
            vendorShareKobo: vs.vendorShareKobo,
            etaDays: ship.etaDays,
            items,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );

        createdVendorOrders.push({
          id: voId,
          orderId,
          orderNumber,
          customerId: actor.uid,
          customerName: address.fullName,
          deliveryState: address.state,
          deliveryCity: address.city,
          vendorId: vendor.id,
          vendorOwnerUid: vendor.ownerUid,
          vendorName: vendor.name,
          vendorSubaccountCode: vendor.paystackSubaccountCode,
          status: 'PENDING',
          subtotalKobo: vs.subtotalKobo,
          deliveryKobo: vs.deliveryKobo,
          commissionBps: vs.commissionBps,
          commissionKobo: vs.commissionKobo,
          vendorShareKobo: vs.vendorShareKobo,
          etaDays: ship.etaDays,
          items,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        });
      }

      return {
        replayed: false as const,
        order: {
          id: orderId,
          orderNumber,
          customerId: actor.uid,
          customerEmail: actor.email,
          idempotencyKey: cleanIdemKey,
          status: 'PENDING_PAYMENT' as const,
          subtotalKobo: orderSplit.subtotalKobo,
          deliveryKobo: orderSplit.deliveryKobo,
          totalKobo: orderSplit.totalKobo,
          currency: 'NGN' as const,
          payoutMode,
          addressSnapshot: address,
          vendorIds: uniqueVendorIds,
          reservationExpiresAtMs: expiresAtMs,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
        vendorOrders: createdVendorOrders,
      };
    });

    if (result.replayed) {
      const existingOrder = await fetchOrderById(result.existingOrderId);
      const existingVos = await fetchVendorOrdersForOrder(result.existingOrderId, actor.uid, actor.role === 'ADMIN');
      if (!existingOrder) throw new Error('Replayed order could not be loaded.');
      return { order: existingOrder, vendorOrders: existingVos, replayed: true };
    }

    await writeAuditLog(
      actor,
      'ORDER_CREATED_STOCK_RESERVED',
      'order',
      result.order.id,
      `Order ${result.order.orderNumber} reserved ${sortedLines.length} SKU line(s) for ${ttlMinutes}m.`
    );

    return { order: result.order, vendorOrders: result.vendorOrders, replayed: false };
  } catch (err) {
    if (err instanceof Error && (err.message.startsWith('OUT_OF_STOCK:') || err.message.includes('Live inventory'))) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, 'orders');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Initialize Payment (reuses existing open attempt; network call OUTSIDE DB tx)
// ─────────────────────────────────────────────────────────────────────────────
export async function initializeOrderPayment(
  actor: UserProfile,
  order: Order,
  vendorOrders: VendorOrder[],
  options?: { forceNewReferenceForDuplicateTest?: boolean }
): Promise<{
  payment: Payment;
  mode: 'live_api' | 'test_simulator';
  authorizationUrl: string;
  splitPayload: unknown;
}> {
  let reference = order.openPaymentRef;
  let existingPayment: Payment | null = null;

  if (reference && !options?.forceNewReferenceForDuplicateTest) {
    const snap = await getDoc(doc(db, 'payments', reference));
    if (snap.exists() && snap.data().status === 'INITIATED') {
      existingPayment = mapPaymentDoc(snap.data());
    }
  }

  if (!existingPayment) {
    reference = `nm_ref_${order.orderNumber.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}_${Date.now().toString(36)}`;
  }

  const splits = vendorOrders.map((vo) => ({
    vendorId: vo.vendorId,
    vendorName: vo.vendorName,
    subaccountCode: vo.vendorSubaccountCode,
    subtotalKobo: vo.subtotalKobo,
    deliveryKobo: vo.deliveryKobo,
    commissionBps: vo.commissionBps,
    vendorShareKobo: vo.vendorShareKobo,
    commissionKobo: vo.commissionKobo,
  }));

  const callbackUrl = `${window.location.origin}/#/checkout/confirm?reference=${encodeURIComponent(reference!)}`;

  // Network call to Express -> Paystack intentionally OUTSIDE any Firestore transaction
  const initResp = await apiClient.initializePayment({
    orderId: order.id,
    orderNumber: order.orderNumber,
    reference: reference!,
    email: actor.email,
    amountKobo: order.totalKobo,
    currency: 'NGN',
    payoutMode: order.payoutMode,
    callbackUrl,
    splits,
  });

  if (!existingPayment) {
    try {
      const splitSummary = vendorOrders.map((vo) => ({
        vendorId: vo.vendorId,
        vendorName: vo.vendorName,
        subaccountCode: vo.vendorSubaccountCode || '',
        vendorShareKobo: vo.vendorShareKobo,
        commissionKobo: vo.commissionKobo,
      }));
      await runTransaction(db, async (tx) => {
        const payRef = doc(db, 'payments', reference!);
        const paySnap = await tx.get(payRef);
        if (!paySnap.exists()) {
          tx.set(payRef, {
            reference: reference!,
            orderId: order.id,
            orderNumber: order.orderNumber,
            customerId: actor.uid,
            status: 'INITIATED',
            amountKobo: order.totalKobo,
            currency: 'NGN',
            payoutMode: order.payoutMode,
            authorizationUrl: initResp.authorizationUrl.slice(0, 500),
            splitSummary,
            platformCommissionKobo: initResp.platformCommissionKobo,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        const ordRef = doc(db, 'orders', order.id);
        const ordSnap = await tx.get(ordRef);
        if (ordSnap.exists() && ordSnap.data().status === 'PENDING_PAYMENT') {
          tx.update(ordRef, {
            openPaymentRef: reference!,
            updatedAt: serverTimestamp(),
          });
        }
      });

      existingPayment = {
        reference: reference!,
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId: actor.uid,
        status: 'INITIATED',
        amountKobo: order.totalKobo,
        currency: 'NGN',
        payoutMode: order.payoutMode,
        authorizationUrl: initResp.authorizationUrl,
        splitSummary,
        platformCommissionKobo: initResp.platformCommissionKobo,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `payments/${reference}`);
    }
  }

  return {
    payment: existingPayment,
    mode: initResp.mode,
    authorizationUrl: initResp.authorizationUrl,
    splitPayload: initResp.splitPayload,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Single Idempotent Settlement Function: settlePayment(reference)
// Called by Webhook, Browser Callback polling, Admin Re-verify, and Replay
// ─────────────────────────────────────────────────────────────────────────────
export type SettleOutcome =
  | 'unknown_reference'
  | 'already_processed'
  | 'pending_provider'
  | 'failed'
  | 'flagged_mismatch'
  | 'paid'
  | 'late_paid_rereserved'
  | 'refund_pending_out_of_stock'
  | 'refund_pending_cancelled'
  | 'duplicate_payment_refunded';

export async function settlePayment(
  reference: string,
  actor: { uid: string; email: string; role: UserProfile['role'] },
  verifiedOverride?: {
    id: string;
    reference: string;
    status: string;
    amount: number;
    currency: string;
    channel: string;
    paidAt: string | null;
  }
): Promise<{ outcome: SettleOutcome; order?: Order; payment?: Payment; message: string }> {
  const paySnap = await getDoc(doc(db, 'payments', reference));
  if (!paySnap.exists()) {
    return { outcome: 'unknown_reference', message: `Unknown payment reference ${reference}.` };
  }
  const initialPay = mapPaymentDoc(paySnap.data());
  if (initialPay.status !== 'INITIATED') {
    const existingOrder = await fetchOrderById(initialPay.orderId);
    return {
      outcome: 'already_processed',
      payment: initialPay,
      order: existingOrder || undefined,
      message: `Payment ${reference} was already settled (${initialPay.status}). No duplicate changes applied.`,
    };
  }

  // External verification call strictly OUTSIDE any Firestore transaction
  const verified = verifiedOverride || (await apiClient.verifyPayment(reference));

  if (verified.status === 'abandoned' || verified.status === 'pending' || verified.status === 'ongoing') {
    return { outcome: 'pending_provider', payment: initialPay, message: 'Payment is still awaiting confirmation from Paystack.' };
  }

  // Load vendor orders & active reservations for this order before entering transaction
  const vendorOrders = await fetchVendorOrdersForOrder(initialPay.orderId, initialPay.customerId, actor.role === 'ADMIN');
  const resIds = vendorOrders.flatMap((vo) =>
    vo.items.map((item) => `${initialPay.orderId}_${item.variantId}`.slice(0, 120))
  );
  const uniqueVariantIds = [...new Set(vendorOrders.flatMap((vo) => vo.items.map((i) => i.variantId)))].sort((a, b) =>
    a.localeCompare(b)
  );

  let outcome: SettleOutcome = 'already_processed';
  let refundToDispatch: { idempotencyKey: string; amountKobo: number; reason: string } | null = null;
  let flagDetail = '';

  try {
    await runTransaction(db, async (tx) => {
      const pRef = doc(db, 'payments', reference);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists() || pSnap.data().status !== 'INITIATED') {
        outcome = 'already_processed';
        return;
      }
      const pData = pSnap.data();
      const oRef = doc(db, 'orders', pData.orderId);
      const oSnap = await tx.get(oRef);
      if (!oSnap.exists()) {
        outcome = 'unknown_reference';
        return;
      }
      const oData = oSnap.data();

      // Read all inventory & reservations BEFORE any writes (Firestore transaction rule)
      const invSnaps = new Map<string, Record<string, unknown>>();
      for (const vid of uniqueVariantIds) {
        const s = await tx.get(doc(db, 'inventory', vid));
        if (s.exists()) invSnaps.set(vid, s.data());
      }
      const resSnaps = new Map<string, Record<string, unknown>>();
      for (const rid of resIds) {
        const s = await tx.get(doc(db, 'stockReservations', rid));
        if (s.exists()) resSnaps.set(rid, s.data());
      }

      if (verified.status !== 'success') {
        tx.update(pRef, {
          status: 'FAILED',
          channel: verified.channel || 'card',
          paystackTransactionId: String(verified.id || ''),
          updatedAt: serverTimestamp(),
        });
        outcome = 'failed';
        return;
      }

      // Verify exact integer kobo amount and NGN currency against stored payment record
      if (verified.amount !== Number(pData.amountKobo) || verified.currency !== pData.currency) {
        flagDetail = `Expected ${pData.amountKobo} kobo ${pData.currency}, Paystack returned ${verified.amount} ${verified.currency}`;
        tx.update(pRef, {
          status: 'FLAGGED',
          verifiedAmountKobo: Math.max(0, Math.floor(Number(verified.amount || 0))),
          channel: verified.channel || 'card',
          paystackTransactionId: String(verified.id || ''),
          flagReason: flagDetail.slice(0, 200),
          updatedAt: serverTimestamp(),
        });
        outcome = 'flagged_mismatch';
        return;
      }

      // Compare-and-set claim: INITIATED -> SUCCESS
      const paidAtMs = verified.paidAt ? Date.parse(verified.paidAt) || Date.now() : Date.now();
      tx.update(pRef, {
        status: 'SUCCESS',
        verifiedAmountKobo: verified.amount,
        channel: verified.channel || 'card',
        paystackTransactionId: String(verified.id || ''),
        paidAtMs,
        updatedAt: serverTimestamp(),
      });

      const orderStatus = oData.status as Order['status'];

      if (orderStatus === 'PENDING_PAYMENT') {
        // Commit reserved stock (reserved -= q; reservation CONSUMED)
        for (const [rid, rData] of resSnaps.entries()) {
          if (rData.status === 'ACTIVE') {
            const vid = String(rData.variantId);
            const qty = Number(rData.quantity);
            const inv = invSnaps.get(vid) as Record<string, unknown> | undefined;
            if (inv && Number(inv.quantityReserved) >= qty) {
              inv.quantityReserved = Number(inv.quantityReserved) - qty;
              tx.update(doc(db, 'inventory', vid), {
                quantityReserved: inv.quantityReserved,
                updatedAt: serverTimestamp(),
              });
            }
            tx.update(doc(db, 'stockReservations', rid), {
              status: 'CONSUMED',
              updatedAt: serverTimestamp(),
            });
          }
        }
        tx.update(oRef, { status: 'PAID', updatedAt: serverTimestamp() });
        writePostPaymentRecordsInTx(tx, oData, vendorOrders, pData.payoutMode);
        outcome = 'paid';
        return;
      }

      if (orderStatus === 'EXPIRED') {
        // Late payment after hold lapsed: attempt to re-reserve & immediately commit
        const requiredByVariant = new Map<string, number>();
        for (const vo of vendorOrders) {
          for (const item of vo.items) {
            requiredByVariant.set(item.variantId, (requiredByVariant.get(item.variantId) || 0) + item.quantity);
          }
        }
        const canReReserve = [...requiredByVariant.entries()].every(([vid, qty]) => {
          const inv = invSnaps.get(vid) as Record<string, unknown> | undefined;
          return inv && Number(inv.quantityAvailable) >= qty;
        });

        if (canReReserve) {
          for (const [vid, qty] of requiredByVariant.entries()) {
            const inv = invSnaps.get(vid) as Record<string, unknown>;
            tx.update(doc(db, 'inventory', vid), {
              quantityAvailable: Number(inv.quantityAvailable) - qty,
              updatedAt: serverTimestamp(),
            });
          }
          tx.update(oRef, { status: 'PAID', updatedAt: serverTimestamp() });
          writePostPaymentRecordsInTx(tx, oData, vendorOrders, pData.payoutMode);
          outcome = 'late_paid_rereserved';
          return;
        }

        // Stock is gone -> REFUND_PENDING with idempotent refund
        const rKey = `rfd_late_${reference}`.slice(0, 120);
        tx.update(oRef, { status: 'REFUND_PENDING', updatedAt: serverTimestamp() });
        tx.set(doc(db, 'refunds', rKey), {
          idempotencyKey: rKey,
          paymentReference: reference,
          orderId: oData.id,
          orderNumber: oData.orderNumber,
          customerId: oData.customerId,
          amountKobo: Number(pData.amountKobo),
          reason: 'Late payment arrived after stock hold expired and inventory was sold out.',
          status: 'PENDING',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        refundToDispatch = {
          idempotencyKey: rKey,
          amountKobo: Number(pData.amountKobo),
          reason: 'Late payment after hold expiry (out of stock)',
        };
        outcome = 'refund_pending_out_of_stock';
        return;
      }

      if (orderStatus === 'CANCELLED') {
        const rKey = `rfd_cancel_${reference}`.slice(0, 120);
        tx.update(oRef, { status: 'REFUND_PENDING', updatedAt: serverTimestamp() });
        tx.set(doc(db, 'refunds', rKey), {
          idempotencyKey: rKey,
          paymentReference: reference,
          orderId: oData.id,
          orderNumber: oData.orderNumber,
          customerId: oData.customerId,
          amountKobo: Number(pData.amountKobo),
          reason: 'Payment confirmed after order was cancelled.',
          status: 'PENDING',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        refundToDispatch = {
          idempotencyKey: rKey,
          amountKobo: Number(pData.amountKobo),
          reason: 'Payment after cancellation',
        };
        outcome = 'refund_pending_cancelled';
        return;
      }

      // Already PAID / PROCESSING / COMPLETED -> second successful payment -> automatic refund once!
      const rKey = `rfd_dup_${reference}`.slice(0, 120);
      tx.set(doc(db, 'refunds', rKey), {
        idempotencyKey: rKey,
        paymentReference: reference,
        orderId: oData.id,
        orderNumber: oData.orderNumber,
        customerId: oData.customerId,
        amountKobo: Number(pData.amountKobo),
        reason: 'Duplicate successful payment detected for an already-paid order.',
        status: 'PENDING',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      refundToDispatch = {
        idempotencyKey: rKey,
        amountKobo: Number(pData.amountKobo),
        reason: 'Duplicate payment automatic refund',
      };
      outcome = 'duplicate_payment_refunded';
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `payments/${reference}`);
  }

  // Audit log & automatic refund execution AFTER transaction completes
  await writeAuditLog(
    actor,
    `PAYMENT_SETTLE_${outcome.toUpperCase()}`,
    'payment',
    reference,
    flagDetail || `Settlement outcome: ${outcome} for order ${initialPay.orderNumber}.`
  );

  if (refundToDispatch) {
    const r = refundToDispatch as { idempotencyKey: string; amountKobo: number; reason: string };
    try {
      const rResp = await apiClient.requestRefund({
        paymentReference: reference,
        amountKobo: r.amountKobo,
        reason: r.reason,
        idempotencyKey: r.idempotencyKey,
      });
      if (actor.role === 'ADMIN') {
        await updateDoc(doc(db, 'refunds', r.idempotencyKey), {
          status: rResp.status === 'PROCESSED' ? 'PROCESSED' : 'PROCESSING',
          paystackRefundId: rResp.id,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Remains PENDING for outbox/admin processing
    }
  }

  const [updatedOrder, updatedPaySnap] = await Promise.all([
    fetchOrderById(initialPay.orderId),
    getDoc(doc(db, 'payments', reference)),
  ]);

  const msgMap: Record<SettleOutcome, string> = {
    unknown_reference: 'Unknown payment reference.',
    already_processed: 'Payment already processed — duplicate trigger ignored safely.',
    pending_provider: 'Awaiting confirmation from Paystack.',
    failed: 'Payment failed at provider.',
    flagged_mismatch: `Payment flagged and quarantined: ${flagDetail}. No value granted.`,
    paid: 'Payment verified, reserved stock committed, and vendor orders dispatched.',
    late_paid_rereserved: 'Late payment verified — stock was still available and re-reserved.',
    refund_pending_out_of_stock: 'Hold expired and stock ran out — automatic refund queued.',
    refund_pending_cancelled: 'Order was already cancelled — automatic refund queued.',
    duplicate_payment_refunded: 'Duplicate payment detected on paid order — automatic refund queued.',
  };

  return {
    outcome,
    order: updatedOrder || undefined,
    payment: updatedPaySnap.exists() ? mapPaymentDoc(updatedPaySnap.data()) : initialPay,
    message: msgMap[outcome],
  };
}

function writePostPaymentRecordsInTx(
  tx: Parameters<Parameters<typeof runTransaction>[1]>[0],
  oData: Record<string, unknown>,
  vendorOrders: VendorOrder[],
  payoutMode: PayoutMode
) {
  const orderId = String(oData.id);
  const orderNumber = String(oData.orderNumber);
  const customerId = String(oData.customerId);
  const customerEmail = String(oData.customerEmail);

  for (const vo of vendorOrders) {
    // Initial shipment timeline entry
    const evId = makeId('sev');
    tx.set(doc(db, 'vendorOrders', vo.id, 'shipmentEvents', evId), {
      vendorOrderId: vo.id,
      orderId,
      customerId,
      vendorOwnerUid: vo.vendorOwnerUid,
      status: 'PENDING',
      note: 'Payment verified via Paystack. Waiting for vendor confirmation.',
      createdAt: serverTimestamp(),
    });

    // Reconciled ledger entries: SALE + DELIVERY - COMMISSION === vendorShareKobo
    tx.set(doc(db, 'ledgerEntries', `${vo.id}_sale`), {
      orderId,
      orderNumber,
      vendorOrderId: vo.id,
      vendorId: vo.vendorId,
      vendorOwnerUid: vo.vendorOwnerUid,
      customerId,
      type: 'SALE',
      amountKobo: vo.subtotalKobo,
      payoutMode,
      note: `Item subtotal for ${vo.vendorName} (${orderNumber})`,
      createdAt: serverTimestamp(),
    });
    if (vo.deliveryKobo > 0) {
      tx.set(doc(db, 'ledgerEntries', `${vo.id}_delivery`), {
        orderId,
        orderNumber,
        vendorOrderId: vo.id,
        vendorId: vo.vendorId,
        vendorOwnerUid: vo.vendorOwnerUid,
        customerId,
        type: 'DELIVERY',
        amountKobo: vo.deliveryKobo,
        payoutMode,
        note: `Delivery fee to ${vo.deliveryState} (${orderNumber})`,
        createdAt: serverTimestamp(),
      });
    }
    tx.set(doc(db, 'ledgerEntries', `${vo.id}_comm`), {
      orderId,
      orderNumber,
      vendorOrderId: vo.id,
      vendorId: vo.vendorId,
      vendorOwnerUid: vo.vendorOwnerUid,
      customerId,
      type: 'COMMISSION',
      amountKobo: -vo.commissionKobo,
      payoutMode,
      note: `Platform commission (${(vo.commissionBps / 100).toFixed(1)}%) on ${orderNumber}`,
      createdAt: serverTimestamp(),
    });
  }

  // Transactional notification + outbox record written atomically with state change
  tx.set(doc(db, 'notifications', makeId('ntf')), {
    userId: customerId,
    title: `Order ${orderNumber} paid`,
    body: `Your Paystack payment is verified. ${vendorOrders.length} store(s) have been notified to prepare your shipment.`,
    type: 'PAYMENT',
    orderId,
    read: false,
    createdAt: serverTimestamp(),
  });

  tx.set(doc(db, 'outboxEvents', makeId('obx')), {
    type: 'ORDER_PAID_EMAIL',
    userId: customerId,
    recipientEmail: customerEmail,
    subject: `Payment confirmed for Naija Market order ${orderNumber}`,
    body: `Thank you for shopping on Naija Market. Order ${orderNumber} is confirmed and split across ${vendorOrders.length} vendor(s).`,
    status: 'PENDING',
    attempts: 0,
    nextAttemptAtMs: Date.now(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Inbox Persistence & Replay
// ─────────────────────────────────────────────────────────────────────────────
export async function recordWebhookEventAndSettle(params: {
  dedupeKey: string;
  eventType: string;
  reference: string;
  signatureScheme: string;
  signatureValid: boolean;
  payload: Record<string, unknown>;
  verifiedOverride?: {
    id: string;
    reference: string;
    status: string;
    amount: number;
    currency: string;
    channel: string;
    paidAt: string | null;
  };
  actor: UserProfile;
  customerId?: string;
}): Promise<{ deduplicated: boolean; outcome: string; attempts: number; duplicateHits: number }> {
  const cleanKey = params.dedupeKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const wRef = doc(db, 'webhookEvents', cleanKey);

  try {
    const preSnap = await getDoc(wRef);
    if (preSnap.exists()) {
      const existing = preSnap.data();
      const nextAttempts = Number(existing.attempts || 1) + 1;
      const nextDupes = Number(existing.duplicateHits || 0) + 1;
      await updateDoc(wRef, {
        attempts: nextAttempts,
        duplicateHits: nextDupes,
        lastOutcome: 'DUPLICATE_SKIPPED_IDEMPOTENT',
        updatedAt: serverTimestamp(),
      });
      return {
        deduplicated: true,
        outcome: 'already_processed',
        attempts: nextAttempts,
        duplicateHits: nextDupes,
      };
    }

    if (!params.signatureValid) {
      await setDoc(
        wRef,
        stripUndefined({
          dedupeKey: cleanKey,
          eventType: params.eventType.slice(0, 80),
          reference: params.reference.slice(0, 128),
          customerId: params.customerId || params.actor.uid,
          signatureHeader: params.signatureScheme.slice(0, 40),
          signatureValid: false,
          status: 'FAILED',
          attempts: 1,
          duplicateHits: 0,
          lastOutcome: 'REJECTED_401_INVALID_SIGNATURE',
          payload: params.payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      return { deduplicated: false, outcome: 'rejected_401', attempts: 1, duplicateHits: 0 };
    }

    await setDoc(
      wRef,
      stripUndefined({
        dedupeKey: cleanKey,
        eventType: params.eventType.slice(0, 80),
        reference: params.reference.slice(0, 128),
        customerId: params.customerId || params.actor.uid,
        signatureHeader: params.signatureScheme.slice(0, 40),
        signatureValid: true,
        status: 'RECEIVED',
        attempts: 1,
        duplicateHits: 0,
        lastOutcome: 'RECEIVED',
        payload: params.payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    if (params.eventType !== 'charge.success') {
      await updateDoc(wRef, {
        status: params.eventType === 'charge.failed' ? 'PROCESSED' : 'IGNORED',
        lastOutcome: params.eventType === 'charge.failed' ? 'CHARGE_FAILED_RECORDED' : 'EVENT_IGNORED',
        updatedAt: serverTimestamp(),
      });
      if (params.eventType === 'charge.failed' && params.verifiedOverride) {
        await settlePayment(params.reference, params.actor, params.verifiedOverride);
      }
      return { deduplicated: false, outcome: 'ignored', attempts: 1, duplicateHits: 0 };
    }

    const settle = await settlePayment(params.reference, params.actor, params.verifiedOverride);
    await updateDoc(wRef, {
      status: 'PROCESSED',
      lastOutcome: settle.outcome.toUpperCase().slice(0, 160),
      updatedAt: serverTimestamp(),
    });
    return { deduplicated: settle.outcome === 'already_processed', outcome: settle.outcome, attempts: 1, duplicateHits: 0 };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `webhookEvents/${cleanKey}`);
  }
}

export async function replayWebhookEvent(
  actor: UserProfile,
  event: WebhookEvent
): Promise<{ httpStatus: number; deduplicated: boolean; outcome: string }> {
  const probe = await apiClient.probeWebhookSignature('valid', event.payload);
  const res = await recordWebhookEventAndSettle({
    dedupeKey: event.dedupeKey,
    eventType: event.eventType,
    reference: event.reference,
    signatureScheme: probe.scheme,
    signatureValid: probe.valid,
    payload: event.payload,
    actor,
    customerId: event.customerId,
  });
  await writeAuditLog(
    actor,
    'ADMIN_WEBHOOK_REPLAYED',
    'webhookEvent',
    event.dedupeKey,
    `Replayed ${event.eventType} (${event.reference}) → ${res.outcome} (attempts: ${res.attempts}, duplicates: ${res.duplicateHits}).`
  );
  return { httpStatus: probe.httpStatus, deduplicated: res.deduplicated, outcome: res.outcome };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reservation Release & Customer Order Cancellation
// ─────────────────────────────────────────────────────────────────────────────
export async function releaseSingleReservation(
  reservationId: string,
  targetStatus: 'RELEASED' | 'EXPIRED'
): Promise<boolean> {
  return runTransaction(db, async (tx) => {
    const rRef = doc(db, 'stockReservations', reservationId);
    const rSnap = await tx.get(rRef);
    if (!rSnap.exists() || rSnap.data().status !== 'ACTIVE') return false;
    const r = rSnap.data();
    const invRef = doc(db, 'inventory', String(r.variantId));
    const invSnap = await tx.get(invRef);
    if (invSnap.exists()) {
      const inv = invSnap.data();
      const qty = Number(r.quantity);
      const releaseQty = Math.min(qty, Number(inv.quantityReserved));
      tx.update(invRef, {
        quantityAvailable: Number(inv.quantityAvailable) + releaseQty,
        quantityReserved: Number(inv.quantityReserved) - releaseQty,
        updatedAt: serverTimestamp(),
      });
    }
    tx.update(rRef, { status: targetStatus, updatedAt: serverTimestamp() });
    const oRef = doc(db, 'orders', String(r.orderId));
    const oSnap = await tx.get(oRef);
    if (oSnap.exists() && oSnap.data().status === 'PENDING_PAYMENT') {
      tx.update(oRef, {
        status: targetStatus === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED',
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  });
}

export async function cancelCustomerOrder(actor: UserProfile, order: Order): Promise<{ refunded: boolean }> {
  const vendorOrders = await fetchVendorOrdersForOrder(order.id, order.customerId, actor.role === 'ADMIN');
  const canCancelBeforeDispatch = vendorOrders.every((vo) => vo.status === 'PENDING' || vo.status === 'CONFIRMED' || vo.status === 'CANCELLED');

  if (order.status === 'PENDING_PAYMENT') {
    for (const vo of vendorOrders) {
      for (const item of vo.items) {
        const rid = `${order.id}_${item.variantId}`.slice(0, 120);
        await releaseSingleReservation(rid, 'RELEASED').catch(() => {});
      }
      if (vo.status !== 'CANCELLED') {
        await updateDoc(doc(db, 'vendorOrders', vo.id), {
          status: 'CANCELLED',
          updatedAt: serverTimestamp(),
        });
      }
    }
    await updateDoc(doc(db, 'orders', order.id), {
      status: 'CANCELLED',
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(actor, 'ORDER_CANCELLED_UNPAID', 'order', order.id, `Cancelled unpaid order ${order.orderNumber}; reserved stock released.`);
    return { refunded: false };
  }

  if ((order.status === 'PAID' || order.status === 'PROCESSING') && canCancelBeforeDispatch) {
    const paySnap = await getDocs(
      query(collection(db, 'payments'), where('customerId', '==', order.customerId), where('orderId', '==', order.id), limit(5))
    );
    const paidDoc = paySnap.docs.find((d) => d.data().status === 'SUCCESS');
    const rKey = `rfd_cust_${order.id}`.slice(0, 120);

    for (const vo of vendorOrders) {
      if (vo.status !== 'CANCELLED') {
        await updateDoc(doc(db, 'vendorOrders', vo.id), {
          status: 'CANCELLED',
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'vendorOrders', vo.id, 'shipmentEvents', makeId('sev')), {
          vendorOrderId: vo.id,
          orderId: order.id,
          customerId: order.customerId,
          vendorOwnerUid: vo.vendorOwnerUid,
          status: 'CANCELLED',
          note: 'Cancelled by customer prior to dispatch.',
          createdAt: serverTimestamp(),
        });
      }
    }

    await updateDoc(doc(db, 'orders', order.id), {
      status: 'REFUND_PENDING',
      updatedAt: serverTimestamp(),
    });

    if (paidDoc) {
      const pRef = paidDoc.id;
      await setDoc(doc(db, 'refunds', rKey), {
        idempotencyKey: rKey,
        paymentReference: pRef,
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId: order.customerId,
        amountKobo: order.totalKobo,
        reason: 'Customer cancelled order before dispatch.',
        status: 'PENDING',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await apiClient.requestRefund({
        paymentReference: pRef,
        amountKobo: order.totalKobo,
        reason: 'Customer cancelled order before dispatch.',
        idempotencyKey: rKey,
      }).catch(() => {});
    }

    await setDoc(doc(db, 'notifications', makeId('ntf')), {
      userId: order.customerId,
      title: `Refund queued for ${order.orderNumber}`,
      body: 'Your order was cancelled before dispatch. Your Paystack refund is queued.',
      type: 'REFUND',
      orderId: order.id,
      read: false,
      createdAt: serverTimestamp(),
    });

    await writeAuditLog(actor, 'ORDER_CANCELLED_REFUND_QUEUED', 'order', order.id, `Cancelled paid order ${order.orderNumber} before dispatch.`);
    return { refunded: true };
  }

  throw new Error('This order has already been packed or dispatched and cannot be cancelled automatically.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Orders, Tracking & Reviews Queries
// ─────────────────────────────────────────────────────────────────────────────
function mapOrderDoc(d: Record<string, unknown>): Order {
  return {
    id: String(d.id),
    orderNumber: String(d.orderNumber),
    customerId: String(d.customerId),
    customerEmail: String(d.customerEmail),
    idempotencyKey: String(d.idempotencyKey),
    status: d.status as Order['status'],
    subtotalKobo: Number(d.subtotalKobo),
    deliveryKobo: Number(d.deliveryKobo),
    totalKobo: Number(d.totalKobo),
    currency: 'NGN',
    payoutMode: d.payoutMode === 'ledger' ? 'ledger' : 'split',
    addressSnapshot: d.addressSnapshot as AddressSnapshot,
    vendorIds: (d.vendorIds as string[]) || [],
    openPaymentRef: d.openPaymentRef ? String(d.openPaymentRef) : undefined,
    reservationExpiresAtMs: Number(d.reservationExpiresAtMs || 0),
    createdAtMs: tsToMs(d.createdAt),
    updatedAtMs: tsToMs(d.updatedAt),
  };
}

function mapVendorOrderDoc(d: Record<string, unknown>): VendorOrder {
  return {
    id: String(d.id),
    orderId: String(d.orderId),
    orderNumber: String(d.orderNumber),
    customerId: String(d.customerId),
    customerName: String(d.customerName),
    deliveryState: String(d.deliveryState),
    deliveryCity: String(d.deliveryCity),
    vendorId: String(d.vendorId),
    vendorOwnerUid: String(d.vendorOwnerUid),
    vendorName: String(d.vendorName),
    vendorSubaccountCode: d.vendorSubaccountCode ? String(d.vendorSubaccountCode) : undefined,
    status: d.status as VendorOrderStatus,
    subtotalKobo: Number(d.subtotalKobo),
    deliveryKobo: Number(d.deliveryKobo),
    commissionBps: Number(d.commissionBps),
    commissionKobo: Number(d.commissionKobo),
    vendorShareKobo: Number(d.vendorShareKobo),
    etaDays: Number(d.etaDays || 3),
    courier: d.courier ? String(d.courier) : undefined,
    trackingCode: d.trackingCode ? String(d.trackingCode) : undefined,
    items: (d.items as OrderItemSnapshot[]) || [],
    createdAtMs: tsToMs(d.createdAt),
    updatedAtMs: tsToMs(d.updatedAt),
  };
}

function mapPaymentDoc(d: Record<string, unknown>): Payment {
  return {
    reference: String(d.reference),
    orderId: String(d.orderId),
    orderNumber: String(d.orderNumber),
    customerId: String(d.customerId),
    status: d.status as Payment['status'],
    amountKobo: Number(d.amountKobo),
    verifiedAmountKobo: d.verifiedAmountKobo !== undefined ? Number(d.verifiedAmountKobo) : undefined,
    currency: 'NGN',
    channel: d.channel ? String(d.channel) : undefined,
    payoutMode: d.payoutMode === 'ledger' ? 'ledger' : 'split',
    paystackTransactionId: d.paystackTransactionId ? String(d.paystackTransactionId) : undefined,
    authorizationUrl: d.authorizationUrl ? String(d.authorizationUrl) : undefined,
    flagReason: d.flagReason ? String(d.flagReason) : undefined,
    splitSummary: (d.splitSummary as Payment['splitSummary']) || undefined,
    platformCommissionKobo: Number(d.platformCommissionKobo || 0),
    paidAtMs: d.paidAtMs ? Number(d.paidAtMs) : undefined,
    createdAtMs: tsToMs(d.createdAt),
    updatedAtMs: tsToMs(d.updatedAt),
  };
}

export async function fetchOrderById(orderId: string): Promise<Order | null> {
  try {
    const snap = await getDoc(doc(db, 'orders', orderId));
    return snap.exists() ? mapOrderDoc(snap.data()) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `orders/${orderId}`);
  }
}

export async function fetchCustomerOrders(uid: string): Promise<Order[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'orders'), where('customerId', '==', uid), limit(50))
    );
    return snap.docs.map((d) => mapOrderDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'orders');
  }
}

export async function fetchVendorOrdersForOrder(orderId: string, customerId?: string, isAdmin = false): Promise<VendorOrder[]> {
  try {
    const q = isAdmin
      ? query(collection(db, 'vendorOrders'), where('orderId', '==', orderId), limit(15))
      : customerId
      ? query(collection(db, 'vendorOrders'), where('customerId', '==', customerId), where('orderId', '==', orderId), limit(15))
      : query(collection(db, 'vendorOrders'), where('orderId', '==', orderId), limit(15));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapVendorOrderDoc(d.data()));
  } catch (err) {
    // Fallback for customer queries when rules require explicit customerId filter
    if (customerId) {
      const snap = await getDocs(
        query(collection(db, 'vendorOrders'), where('customerId', '==', customerId), limit(80))
      );
      return snap.docs.map((d) => mapVendorOrderDoc(d.data())).filter((vo) => vo.orderId === orderId);
    }
    handleFirestoreError(err, OperationType.LIST, 'vendorOrders');
  }
}

export async function fetchCustomerVendorOrders(uid: string): Promise<VendorOrder[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'vendorOrders'), where('customerId', '==', uid), limit(100))
    );
    return snap.docs.map((d) => mapVendorOrderDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'vendorOrders');
  }
}

export async function fetchShipmentEvents(
  vendorOrderId: string,
  scope: { customerId?: string; vendorOwnerUid?: string; isAdmin?: boolean }
): Promise<ShipmentEvent[]> {
  const path = `vendorOrders/${vendorOrderId}/shipmentEvents`;
  try {
    const q = scope.isAdmin
      ? query(collection(db, path), limit(25))
      : scope.vendorOwnerUid
      ? query(collection(db, path), where('vendorOwnerUid', '==', scope.vendorOwnerUid), limit(25))
      : query(collection(db, path), where('customerId', '==', scope.customerId || ''), limit(25));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          vendorOrderId: data.vendorOrderId,
          orderId: data.orderId,
          customerId: data.customerId,
          vendorOwnerUid: data.vendorOwnerUid,
          status: data.status as VendorOrderStatus,
          note: data.note,
          courier: data.courier,
          trackingCode: data.trackingCode,
          createdAtMs: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch {
    return [];
  }
}

export async function fetchProductReviews(productId: string, includeHidden = false): Promise<Review[]> {
  const seeded = SEED_REVIEWS.filter((r) => r.productId === productId);
  try {
    const q = includeHidden
      ? query(collection(db, 'reviews'), where('productId', '==', productId), limit(50))
      : query(collection(db, 'reviews'), where('productId', '==', productId), where('status', '==', 'VISIBLE'), limit(50));
    const snap = await getDocs(q);
    const live = snap.docs.map((d) => {
      const data = d.data();
      return {
        orderItemId: data.orderItemId,
        orderId: data.orderId,
        vendorOrderId: data.vendorOrderId,
        productId: data.productId,
        vendorId: data.vendorId,
        customerId: data.customerId,
        authorName: data.authorName,
        rating: Number(data.rating),
        title: data.title,
        comment: data.comment,
        photoUrl: data.photoUrl,
        status: data.status as Review['status'],
        createdAtMs: tsToMs(data.createdAt),
        updatedAtMs: tsToMs(data.updatedAt),
      };
    });
    const map = new Map<string, Review>(seeded.map((r) => [r.orderItemId, r]));
    for (const r of live) map.set(r.orderItemId, r);
    return [...map.values()].sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch {
    return seeded;
  }
}

export async function submitVerifiedReview(
  actor: UserProfile,
  input: {
    orderItemId: string;
    orderId: string;
    vendorOrderId: string;
    productId: string;
    vendorId: string;
    rating: number;
    title?: string;
    comment: string;
    photoUrl?: string;
  }
): Promise<Review> {
  const path = `reviews/${input.orderItemId}`;
  try {
    await runTransaction(db, async (tx) => {
      const rRef = doc(db, 'reviews', input.orderItemId);
      const rSnap = await tx.get(rRef);
      if (rSnap.exists()) {
        throw new Error('You have already submitted a review for this purchased item.');
      }

      const voSnap = await tx.get(doc(db, 'vendorOrders', input.vendorOrderId));
      if (!voSnap.exists() || voSnap.data().customerId !== actor.uid || voSnap.data().status !== 'DELIVERED') {
        throw new Error('Only verified buyers with a delivered order can review this product.');
      }

      const pRef = doc(db, 'products', input.productId);
      const pSnap = await tx.get(pRef);

      tx.set(
        rRef,
        stripUndefined({
          orderItemId: input.orderItemId,
          orderId: input.orderId,
          vendorOrderId: input.vendorOrderId,
          productId: input.productId,
          vendorId: input.vendorId,
          customerId: actor.uid,
          authorName: actor.displayName.slice(0, 100),
          rating: Math.max(1, Math.min(5, Math.round(input.rating))),
          title: input.title ? input.title.slice(0, 120) : undefined,
          comment: input.comment.slice(0, 1200),
          photoUrl: input.photoUrl ? input.photoUrl.slice(0, 500) : undefined,
          status: 'VISIBLE',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Update product rating aggregate in the same transaction
      if (pSnap.exists()) {
        const pd = pSnap.data();
        const oldCount = Number(pd.ratingCount || 0);
        const oldAvg = Number(pd.ratingAvg || 0);
        const nextCount = oldCount + 1;
        const nextAvg = Math.round(((oldAvg * oldCount + input.rating) / nextCount) * 10) / 10;
        tx.update(pRef, {
          ratingAvg: nextAvg,
          ratingCount: nextCount,
          updatedAt: serverTimestamp(),
        });
      }
    });

    return {
      ...input,
      customerId: actor.uid,
      authorName: actor.displayName,
      status: 'VISIBLE',
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
  } catch (err) {
    if (err instanceof Error && (err.message.includes('already submitted') || err.message.includes('verified buyers'))) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchUserNotifications(uid: string): Promise<AppNotification[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'notifications'), where('userId', '==', uid), limit(40))
    );
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          userId: data.userId,
          title: data.title,
          body: data.body,
          type: data.type,
          orderId: data.orderId,
          read: Boolean(data.read),
          createdAtMs: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch {
    return [];
  }
}

export async function markNotificationRead(id: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'notifications', id), { read: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `notifications/${id}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Vendor Portal Actions
// ─────────────────────────────────────────────────────────────────────────────
export async function applyAsVendor(
  actor: UserProfile,
  input: {
    name: string;
    tagline?: string;
    description: string;
    city: string;
    state: string;
    returnPolicy?: string;
    shippingPolicy?: string;
  },
  defaultCommissionBps: number
): Promise<Vendor> {
  const vendorId = makeId('vnd');
  const baseSlug = slugify(input.name) || 'store';
  const slug = `${baseSlug}-${vendorId.slice(-4)}`.slice(0, 100);
  const autoApprove = actor.role === 'ADMIN';

  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'vendors', vendorId),
      stripUndefined({
        id: vendorId,
        ownerUid: actor.uid,
        name: input.name,
        slug,
        tagline: input.tagline || '',
        description: input.description,
        city: input.city,
        state: input.state,
        bannerUrl: '/src/assets/images/hero_naija_market_1796495333206.jpg',
        returnPolicy: input.returnPolicy || 'Returns accepted within 7 days for unused items.',
        shippingPolicy: input.shippingPolicy || 'Orders ship within 1–2 business days nationwide.',
        status: autoApprove ? 'ACTIVE' : 'PENDING',
        commissionBps: defaultCommissionBps,
        payoutVerified: false,
        ratingAvg: 0,
        ratingCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    batch.update(doc(db, 'users', actor.uid), {
      vendorId,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    // Create default shipping zone after vendor exists (satisfies parent exists() Master Gate)
    await setDoc(doc(db, 'vendors', vendorId, 'shippingZones', `${vendorId}_local`), {
      vendorId,
      ownerUid: actor.uid,
      name: `${input.state} Local Dispatch`,
      states: [input.state],
      feeKobo: 250000,
      etaDays: 2,
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(actor, 'VENDOR_APPLICATION_SUBMITTED', 'vendor', vendorId, `Store "${input.name}" created (${autoApprove ? 'ACTIVE' : 'PENDING'}).`);

    return {
      id: vendorId,
      ownerUid: actor.uid,
      name: input.name,
      slug,
      tagline: input.tagline,
      description: input.description,
      city: input.city,
      state: input.state,
      status: autoApprove ? 'ACTIVE' : 'PENDING',
      commissionBps: defaultCommissionBps,
      payoutVerified: false,
      ratingAvg: 0,
      ratingCount: 0,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `vendors/${vendorId}`);
  }
}

export async function updateVendorProfile(
  vendorId: string,
  updates: Partial<Pick<Vendor, 'name' | 'tagline' | 'description' | 'city' | 'state' | 'bannerUrl' | 'returnPolicy' | 'shippingPolicy'>>
): Promise<void> {
  try {
    await updateDoc(
      doc(db, 'vendors', vendorId),
      stripUndefined({
        ...updates,
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `vendors/${vendorId}`);
  }
}

export async function saveVendorPayoutSubaccount(
  actor: UserProfile,
  vendor: Vendor,
  bank: { bankCode: string; bankName: string; accountNumber: string; accountName?: string }
): Promise<{ subaccountCode: string; accountName: string; accountLast4: string }> {
  // Server creates Paystack subaccount and returns ONLY masked last 4 digits (NDPA privacy)
  const resp = await apiClient.createSubaccount({
    businessName: vendor.name,
    bankCode: bank.bankCode,
    bankName: bank.bankName,
    accountNumber: bank.accountNumber,
    accountName: bank.accountName,
    commissionBps: vendor.commissionBps,
  });

  try {
    await updateDoc(doc(db, 'vendors', vendor.id), {
      paystackSubaccountCode: resp.subaccountCode,
      bankName: resp.bankName,
      bankCode: resp.bankCode,
      accountName: resp.accountName,
      accountLast4: resp.accountLast4,
      payoutVerified: true,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(
      actor,
      'VENDOR_SUBACCOUNT_LINKED',
      'vendor',
      vendor.id,
      `Linked ${resp.bankName} ending ••••${resp.accountLast4} (${resp.subaccountCode}).`
    );
    return resp;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `vendors/${vendor.id}`);
  }
}

export async function upsertVendorShippingZone(
  vendor: Vendor,
  input: { id?: string; name: string; states: string[]; feeKobo: number; etaDays: number }
): Promise<void> {
  const zoneId = input.id || makeId('zn');
  const path = `vendors/${vendor.id}/shippingZones/${zoneId}`;
  try {
    await setDoc(doc(db, 'vendors', vendor.id, 'shippingZones', zoneId), {
      vendorId: vendor.id,
      ownerUid: vendor.ownerUid,
      name: input.name,
      states: input.states.slice(0, 37),
      feeKobo: input.feeKobo,
      etaDays: input.etaDays,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteVendorShippingZone(vendorId: string, zoneId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'vendors', vendorId, 'shippingZones', zoneId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `vendors/${vendorId}/shippingZones/${zoneId}`);
  }
}

export async function upsertVendorProduct(
  actor: UserProfile,
  vendor: Vendor,
  category: Category,
  parentCategorySlug: string,
  payoutMode: PayoutMode,
  input: {
    id?: string;
    title: string;
    description: string;
    origin?: string;
    status: Product['status'];
    images: string[];
    variants: Array<{
      variantId?: string;
      sku: string;
      optionLabel: string;
      priceKobo: number;
      quantityAvailable: number;
      lowStockThreshold: number;
    }>;
  }
): Promise<string> {
  if (input.status === 'ACTIVE') {
    if (vendor.status !== 'ACTIVE') {
      throw new Error('Your store must be approved by an admin before publishing active listings.');
    }
    if (payoutMode === 'split' && !vendor.payoutVerified) {
      throw new Error('Connect and verify your Paystack payout bank account before publishing in split payout mode.');
    }
  }

  const productId = input.id || makeId('prd');
  const slug = `${slugify(input.title) || 'product'}-${productId.slice(-4)}`.slice(0, 160);
  const variantIds: string[] = [];

  try {
    const batch = writeBatch(db);
    const prices = input.variants.map((v) => v.priceKobo);

    for (const v of input.variants) {
      const vid = v.variantId || makeId('var');
      variantIds.push(vid);
      const invRef = doc(db, 'inventory', vid);
      const existingInv = v.variantId ? await getDoc(invRef) : null;
      if (existingInv && existingInv.exists()) {
        batch.update(invRef, {
          optionLabel: v.optionLabel,
          priceKobo: v.priceKobo,
          quantityAvailable: v.quantityAvailable,
          lowStockThreshold: v.lowStockThreshold,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(invRef, {
          variantId: vid,
          productId,
          vendorId: vendor.id,
          vendorOwnerUid: vendor.ownerUid,
          sku: v.sku.toUpperCase(),
          optionLabel: v.optionLabel,
          priceKobo: v.priceKobo,
          quantityAvailable: v.quantityAvailable,
          quantityReserved: 0,
          lowStockThreshold: v.lowStockThreshold,
          updatedAt: serverTimestamp(),
        });
      }
    }

    const pRef = doc(db, 'products', productId);
    const existingProd = input.id ? await getDoc(pRef) : null;
    if (existingProd && existingProd.exists()) {
      batch.update(
        pRef,
        stripUndefined({
          categoryId: category.id,
          categorySlug: category.slug,
          parentCategorySlug,
          title: input.title,
          slug: existingProd.data().slug || slug,
          description: input.description,
          origin: input.origin || `${vendor.city}, ${vendor.state}`,
          status: input.status,
          images: input.images,
          minPriceKobo: Math.min(...prices),
          maxPriceKobo: Math.max(...prices),
          variantIds,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      batch.set(
        pRef,
        stripUndefined({
          id: productId,
          vendorId: vendor.id,
          vendorOwnerUid: vendor.ownerUid,
          vendorName: vendor.name,
          vendorSlug: vendor.slug,
          categoryId: category.id,
          categorySlug: category.slug,
          parentCategorySlug,
          title: input.title,
          slug,
          description: input.description,
          origin: input.origin || `${vendor.city}, ${vendor.state}`,
          status: input.status,
          images: input.images,
          imageCrop: 'object-center',
          minPriceKobo: Math.min(...prices),
          maxPriceKobo: Math.max(...prices),
          ratingAvg: 0,
          ratingCount: 0,
          featured: false,
          variantIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    await batch.commit();
    await writeAuditLog(
      actor,
      input.id ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED',
      'product',
      productId,
      `${input.title} (${input.status}) with ${variantIds.length} variant(s).`
    );
    return productId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `products/${productId}`);
  }
}

export async function adjustVariantStock(
  actor: UserProfile,
  variant: InventoryVariant,
  delta: number,
  reason: string
): Promise<number> {
  if (!Number.isInteger(delta) || delta === 0) throw new Error('Enter a non-zero integer adjustment.');
  const path = `inventory/${variant.variantId}`;
  try {
    const nextQty = await runTransaction(db, async (tx) => {
      const ref = doc(db, 'inventory', variant.variantId);
      const snap = await tx.get(ref);
      const curAvail = snap.exists() ? Number(snap.data().quantityAvailable) : variant.quantityAvailable;
      const updated = curAvail + delta;
      if (updated < 0) {
        throw new Error('Stock cannot go below 0 (database non-negative invariant).');
      }
      if (snap.exists()) {
        // NEVER touches quantityReserved
        tx.update(ref, {
          quantityAvailable: updated,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          ...variant,
          quantityAvailable: updated,
          quantityReserved: 0,
          updatedAt: serverTimestamp(),
        });
      }
      return updated;
    });

    await writeAuditLog(
      actor,
      'INVENTORY_ADJUSTED',
      'inventory',
      variant.variantId,
      `SKU ${variant.sku}: ${delta > 0 ? `+${delta}` : delta} → available ${nextQty}. Reason: ${reason}`
    );
    return nextQty;
  } catch (err) {
    if (err instanceof Error && err.message.includes('cannot go below 0')) throw err;
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fetchVendorOrdersForSeller(ownerUid: string, isAdminView = false, vendorId?: string): Promise<VendorOrder[]> {
  try {
    const q = isAdminView && vendorId
      ? query(collection(db, 'vendorOrders'), where('vendorId', '==', vendorId), limit(100))
      : isAdminView
      ? query(collection(db, 'vendorOrders'), limit(100))
      : query(collection(db, 'vendorOrders'), where('vendorOwnerUid', '==', ownerUid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapVendorOrderDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'vendorOrders');
  }
}

export async function fetchVendorLedger(ownerUid: string, isAdminView = false, vendorId?: string): Promise<LedgerEntry[]> {
  try {
    const q = isAdminView && vendorId
      ? query(collection(db, 'ledgerEntries'), where('vendorId', '==', vendorId), limit(120))
      : isAdminView
      ? query(collection(db, 'ledgerEntries'), limit(120))
      : query(collection(db, 'ledgerEntries'), where('vendorOwnerUid', '==', ownerUid), limit(120));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          orderId: data.orderId,
          orderNumber: data.orderNumber,
          vendorOrderId: data.vendorOrderId,
          vendorId: data.vendorId,
          vendorOwnerUid: data.vendorOwnerUid,
          customerId: data.customerId,
          type: data.type,
          amountKobo: Number(data.amountKobo),
          payoutMode: data.payoutMode,
          note: data.note,
          createdAtMs: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'ledgerEntries');
  }
}

export async function advanceVendorOrderStatus(
  actor: UserProfile,
  vo: VendorOrder,
  nextStatus: VendorOrderStatus,
  meta?: { note?: string; courier?: string; trackingCode?: string }
): Promise<void> {
  if (!canTransitionVendorOrder(vo.status, nextStatus)) {
    throw new Error(`Illegal fulfilment transition: ${vo.status} → ${nextStatus}.`);
  }
  if (nextStatus === 'SHIPPED' && (!meta?.courier?.trim() || !meta?.trackingCode?.trim())) {
    throw new Error('Provide courier name and tracking code before marking an order as shipped.');
  }

  try {
    const defaultNotes: Record<VendorOrderStatus, string> = {
      PENDING: 'Order received.',
      CONFIRMED: `${vo.vendorName} accepted and confirmed your order.`,
      PACKED: `Items packed and ready for courier pickup from ${vo.vendorName}.`,
      SHIPPED: `Dispatched via ${meta?.courier || 'courier'} (Tracking: ${meta?.trackingCode || 'N/A'}).`,
      OUT_FOR_DELIVERY: `Courier is out for delivery in ${vo.deliveryCity}, ${vo.deliveryState}.`,
      DELIVERED: 'Package delivered. You can now leave a verified-buyer review.',
      CANCELLED: `Cancelled by ${vo.vendorName}.`,
    };
    const note = (meta?.note?.trim() || defaultNotes[nextStatus]).slice(0, 300);

    await updateDoc(
      doc(db, 'vendorOrders', vo.id),
      stripUndefined({
        status: nextStatus,
        courier: meta?.courier?.trim() || vo.courier,
        trackingCode: meta?.trackingCode?.trim() || vo.trackingCode,
        updatedAt: serverTimestamp(),
      })
    );

    await setDoc(
      doc(db, 'vendorOrders', vo.id, 'shipmentEvents', makeId('sev')),
      stripUndefined({
        vendorOrderId: vo.id,
        orderId: vo.orderId,
        customerId: vo.customerId,
        vendorOwnerUid: vo.vendorOwnerUid,
        status: nextStatus,
        note,
        courier: meta?.courier?.trim() || vo.courier,
        trackingCode: meta?.trackingCode?.trim() || vo.trackingCode,
        createdAt: serverTimestamp(),
      })
    );

    // Sync parent Order status (PROCESSING / COMPLETED)
    try {
      const parentRef = doc(db, 'orders', vo.orderId);
      const parentSnap = await getDoc(parentRef);
      if (parentSnap.exists()) {
        const siblingVos = await fetchVendorOrdersForOrder(vo.orderId, undefined, actor.role === 'ADMIN');
        const nextParentStatus = deriveParentOrderStatus(
          parentSnap.data().status,
          siblingVos.map((s) => (s.id === vo.id ? nextStatus : s.status))
        );
        if (nextParentStatus !== parentSnap.data().status) {
          await updateDoc(parentRef, { status: nextParentStatus, updatedAt: serverTimestamp() });
        }
      }
    } catch {
      // Vendor may not read sibling vendorOrders in multi-vendor checkout; safe best effort
    }

    // Write customer notification + transactional outbox email
    await setDoc(doc(db, 'notifications', makeId('ntf')), {
      userId: vo.customerId,
      title: `${vo.vendorName}: ${nextStatus.replace(/_/g, ' ').toLowerCase()}`,
      body: `Order ${vo.orderNumber} — ${note}`,
      type: 'SHIPMENT',
      orderId: vo.orderId,
      read: false,
      createdAt: serverTimestamp(),
    });

    await setDoc(doc(db, 'outboxEvents', makeId('obx')), {
      type: `SHIPMENT_${nextStatus}`,
      userId: vo.customerId,
      recipientEmail: actor.email,
      subject: `Order ${vo.orderNumber} update: ${nextStatus.replace(/_/g, ' ')}`,
      body: `${vo.vendorName} updated your shipment status to ${nextStatus}: ${note}`,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAtMs: Date.now(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(actor, 'VENDOR_ORDER_STATUS_UPDATED', 'vendorOrder', vo.id, `${vo.status} → ${nextStatus}: ${note}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `vendorOrders/${vo.id}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin Console Queries & Actions
// ─────────────────────────────────────────────────────────────────────────────
export interface AdminBundle {
  users: UserProfile[];
  orders: Order[];
  vendorOrders: VendorOrder[];
  payments: Payment[];
  webhookEvents: WebhookEvent[];
  refunds: Refund[];
  reviews: Review[];
  outboxEvents: OutboxEvent[];
  auditLogs: AuditLog[];
  reservations: StockReservation[];
}

export async function fetchAdminBundle(): Promise<AdminBundle> {
  const [usersS, ordersS, voS, payS, whS, refS, revS, obxS, audS, resS] = await Promise.all([
    getDocs(query(collection(db, 'users'), limit(100))),
    getDocs(query(collection(db, 'orders'), limit(100))),
    getDocs(query(collection(db, 'vendorOrders'), limit(150))),
    getDocs(query(collection(db, 'payments'), limit(100))),
    getDocs(query(collection(db, 'webhookEvents'), limit(100))),
    getDocs(query(collection(db, 'refunds'), limit(100))),
    getDocs(query(collection(db, 'reviews'), limit(100))),
    getDocs(query(collection(db, 'outboxEvents'), limit(100))),
    getDocs(query(collection(db, 'auditLogs'), limit(120))),
    getDocs(query(collection(db, 'stockReservations'), limit(120))),
  ]);

  return {
    users: usersS.docs
      .map((d) => {
        const x = d.data();
        return {
          uid: x.uid,
          email: x.email,
          displayName: x.displayName,
          photoUrl: x.photoUrl,
          role: x.role,
          status: x.status,
          vendorId: x.vendorId,
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as UserProfile;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    orders: ordersS.docs.map((d) => mapOrderDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs),
    vendorOrders: voS.docs.map((d) => mapVendorOrderDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs),
    payments: payS.docs.map((d) => mapPaymentDoc(d.data())).sort((a, b) => b.createdAtMs - a.createdAtMs),
    webhookEvents: whS.docs
      .map((d) => {
        const x = d.data();
        return {
          dedupeKey: x.dedupeKey,
          eventType: x.eventType,
          reference: x.reference,
          customerId: x.customerId,
          signatureHeader: x.signatureHeader,
          signatureValid: Boolean(x.signatureValid),
          status: x.status,
          attempts: Number(x.attempts || 1),
          duplicateHits: Number(x.duplicateHits || 0),
          lastOutcome: x.lastOutcome,
          payload: (x.payload || {}) as Record<string, unknown>,
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as WebhookEvent;
      })
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs),
    refunds: refS.docs
      .map((d) => {
        const x = d.data();
        return {
          idempotencyKey: x.idempotencyKey,
          paymentReference: x.paymentReference,
          orderId: x.orderId,
          orderNumber: x.orderNumber,
          customerId: x.customerId,
          amountKobo: Number(x.amountKobo),
          reason: x.reason,
          status: x.status,
          paystackRefundId: x.paystackRefundId,
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as Refund;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    reviews: revS.docs
      .map((d) => {
        const x = d.data();
        return {
          orderItemId: x.orderItemId,
          orderId: x.orderId,
          vendorOrderId: x.vendorOrderId,
          productId: x.productId,
          vendorId: x.vendorId,
          customerId: x.customerId,
          authorName: x.authorName,
          rating: Number(x.rating),
          title: x.title,
          comment: x.comment,
          photoUrl: x.photoUrl,
          status: x.status,
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as Review;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    outboxEvents: obxS.docs
      .map((d) => {
        const x = d.data();
        return {
          id: d.id,
          type: x.type,
          userId: x.userId,
          recipientEmail: x.recipientEmail,
          subject: x.subject,
          body: x.body,
          status: x.status,
          attempts: Number(x.attempts || 0),
          nextAttemptAtMs: Number(x.nextAttemptAtMs || 0),
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as OutboxEvent;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    auditLogs: audS.docs
      .map((d) => {
        const x = d.data();
        return {
          id: d.id,
          actorUid: x.actorUid,
          actorEmail: x.actorEmail,
          actorRole: x.actorRole,
          action: x.action,
          entityType: x.entityType,
          entityId: x.entityId,
          details: x.details,
          createdAtMs: tsToMs(x.createdAt),
        } as AuditLog;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    reservations: resS.docs
      .map((d) => {
        const x = d.data();
        return {
          id: d.id,
          orderId: x.orderId,
          customerId: x.customerId,
          variantId: x.variantId,
          vendorId: x.vendorId,
          quantity: Number(x.quantity),
          status: x.status,
          expiresAtMs: Number(x.expiresAtMs),
          createdAtMs: tsToMs(x.createdAt),
          updatedAtMs: tsToMs(x.updatedAt),
        } as StockReservation;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
  };
}

export async function adminUpdateVendor(
  actor: UserProfile,
  vendor: Vendor,
  updates: { status?: Vendor['status']; commissionBps?: number }
): Promise<void> {
  const ref = doc(db, 'vendors', vendor.id);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(
      ref,
      stripUndefined({
        id: vendor.id,
        ownerUid: vendor.ownerUid,
        name: vendor.name,
        slug: vendor.slug,
        tagline: vendor.tagline,
        description: vendor.description,
        city: vendor.city,
        state: vendor.state,
        bannerUrl: vendor.bannerUrl,
        returnPolicy: vendor.returnPolicy,
        shippingPolicy: vendor.shippingPolicy,
        status: updates.status || vendor.status,
        commissionBps: updates.commissionBps ?? vendor.commissionBps,
        paystackSubaccountCode: vendor.paystackSubaccountCode,
        bankName: vendor.bankName,
        bankCode: vendor.bankCode,
        accountName: vendor.accountName,
        accountLast4: vendor.accountLast4,
        payoutVerified: vendor.payoutVerified,
        ratingAvg: vendor.ratingAvg,
        ratingCount: vendor.ratingCount,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } else {
    await updateDoc(ref, stripUndefined({ ...updates, updatedAt: serverTimestamp() }));
  }

  // Promote owner role to VENDOR upon approval (keep ADMIN intact)
  if (updates.status === 'ACTIVE' && vendor.ownerUid !== 'seed_platform_curator') {
    const uRef = doc(db, 'users', vendor.ownerUid);
    const uSnap = await getDoc(uRef);
    if (uSnap.exists() && uSnap.data().role === 'CUSTOMER') {
      await updateDoc(uRef, { role: 'VENDOR', updatedAt: serverTimestamp() });
    }
    await setDoc(doc(db, 'notifications', makeId('ntf')), {
      userId: vendor.ownerUid,
      title: `Store approved: ${vendor.name}`,
      body: 'Your vendor application was approved. Add payout bank details to start publishing products.',
      type: 'VENDOR',
      read: false,
      createdAt: serverTimestamp(),
    });
  }

  await writeAuditLog(
    actor,
    'ADMIN_VENDOR_UPDATED',
    'vendor',
    vendor.id,
    `${vendor.name}: ${JSON.stringify(updates)}`
  );
}

export async function adminUpdateUser(
  actor: UserProfile,
  targetUid: string,
  updates: { status?: UserProfile['status']; role?: UserProfile['role'] }
): Promise<void> {
  await updateDoc(doc(db, 'users', targetUid), stripUndefined({ ...updates, updatedAt: serverTimestamp() }));
  await writeAuditLog(actor, 'ADMIN_USER_UPDATED', 'user', targetUid, JSON.stringify(updates));
}

export async function adminUpsertCategory(
  actor: UserProfile,
  input: { id?: string; name: string; parentId?: string; description?: string; sortOrder: number }
): Promise<void> {
  const id = input.id || `cat_${slugify(input.name)}_${Date.now().toString(36).slice(-3)}`;
  const slug = slugify(input.name);
  const ref = doc(db, 'categories', id);
  const snap = await getDoc(ref);
  if (snap.exists()) {
    await updateDoc(
      ref,
      stripUndefined({
        name: input.name,
        slug,
        parentId: input.parentId || undefined,
        description: input.description || '',
        sortOrder: input.sortOrder,
      })
    );
  } else {
    await setDoc(
      ref,
      stripUndefined({
        id,
        name: input.name,
        slug,
        parentId: input.parentId || undefined,
        description: input.description || '',
        sortOrder: input.sortOrder,
        createdAt: serverTimestamp(),
      })
    );
  }
  await writeAuditLog(actor, 'ADMIN_CATEGORY_SAVED', 'category', id, `${input.name} (${slug})`);
}

export async function adminModerateReview(
  actor: UserProfile,
  orderItemId: string,
  status: Review['status']
): Promise<void> {
  await updateDoc(doc(db, 'reviews', orderItemId), { status, updatedAt: serverTimestamp() });
  await writeAuditLog(actor, 'ADMIN_REVIEW_MODERATED', 'review', orderItemId, `Status set to ${status}`);
}

export async function adminUpdatePlatformSettings(
  actor: UserProfile,
  settings: PlatformSettings
): Promise<void> {
  await setDoc(doc(db, 'settings', 'platform'), {
    commissionBps: settings.commissionBps,
    reservationTtlMinutes: settings.reservationTtlMinutes,
    payoutMode: settings.payoutMode,
    catalogSeeded: Boolean(settings.catalogSeeded),
    updatedAt: serverTimestamp(),
  });
  await writeAuditLog(
    actor,
    'ADMIN_SETTINGS_UPDATED',
    'settings',
    'platform',
    `Commission ${(settings.commissionBps / 100).toFixed(1)}%, TTL ${settings.reservationTtlMinutes}m, Mode ${settings.payoutMode}.`
  );
}

export async function adminIssueRefund(
  actor: UserProfile,
  payment: Payment,
  amountKobo: number,
  reason: string
): Promise<void> {
  const idempotencyKey = `rfd_adm_${payment.reference}_${amountKobo}`.slice(0, 120);
  const resp = await apiClient.requestRefund({
    paymentReference: payment.reference,
    amountKobo,
    reason,
    idempotencyKey,
  });

  const ref = doc(db, 'refunds', idempotencyKey);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      idempotencyKey,
      paymentReference: payment.reference,
      orderId: payment.orderId,
      orderNumber: payment.orderNumber,
      customerId: payment.customerId,
      amountKobo,
      reason,
      status: resp.status === 'PROCESSED' ? 'PROCESSED' : 'PROCESSING',
      paystackRefundId: resp.id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    await updateDoc(ref, {
      status: resp.status === 'PROCESSED' ? 'PROCESSED' : 'PROCESSING',
      paystackRefundId: resp.id,
      updatedAt: serverTimestamp(),
    });
  }

  await updateDoc(doc(db, 'orders', payment.orderId), {
    status: resp.status === 'PROCESSED' ? 'REFUNDED' : 'REFUND_PENDING',
    updatedAt: serverTimestamp(),
  });

  await setDoc(doc(db, 'notifications', makeId('ntf')), {
    userId: payment.customerId,
    title: `Refund processed for ${payment.orderNumber}`,
    body: `A refund of ₦${(amountKobo / 100).toLocaleString('en-NG')} has been issued. Reason: ${reason}`,
    type: 'REFUND',
    orderId: payment.orderId,
    read: false,
    createdAt: serverTimestamp(),
  });

  await writeAuditLog(actor, 'ADMIN_REFUND_ISSUED', 'refund', idempotencyKey, `${payment.reference}: ₦${amountKobo / 100} (${resp.status})`);
}

export async function adminRunReleaseExpiredJob(actor: UserProfile): Promise<number> {
  await apiClient.pingJob('release-expired').catch(() => {});
  const now = Date.now();
  const snap = await getDocs(
    query(collection(db, 'stockReservations'), where('status', '==', 'ACTIVE'), limit(100))
  );
  let count = 0;
  for (const d of snap.docs) {
    if (Number(d.data().expiresAtMs) <= now) {
      const released = await releaseSingleReservation(d.id, 'EXPIRED');
      if (released) count++;
    }
  }
  await writeAuditLog(actor, 'JOB_RELEASE_EXPIRED', 'job', 'release-expired', `Released ${count} expired stock hold(s).`);
  return count;
}

export async function adminRunDispatchOutboxJob(actor: UserProfile): Promise<number> {
  await apiClient.pingJob('dispatch-outbox').catch(() => {});
  const snap = await getDocs(
    query(collection(db, 'outboxEvents'), where('status', '==', 'PENDING'), limit(30))
  );
  let sent = 0;
  for (const d of snap.docs) {
    const x = d.data();
    try {
      await apiClient.dispatchEmail({ to: x.recipientEmail, subject: x.subject, body: x.body });
      await updateDoc(d.ref, {
        status: 'SENT',
        attempts: Number(x.attempts || 0) + 1,
        updatedAt: serverTimestamp(),
      });
      sent++;
    } catch {
      await updateDoc(d.ref, {
        status: 'FAILED',
        attempts: Number(x.attempts || 0) + 1,
        nextAttemptAtMs: Date.now() + 5 * 60_000,
        updatedAt: serverTimestamp(),
      });
    }
  }
  await writeAuditLog(actor, 'JOB_DISPATCH_OUTBOX', 'job', 'dispatch-outbox', `Dispatched ${sent} pending outbox notification(s).`);
  return sent;
}

export async function adminRunReconcilePaymentsJob(actor: UserProfile): Promise<number> {
  await apiClient.pingJob('reconcile-payments').catch(() => {});
  const snap = await getDocs(
    query(collection(db, 'payments'), where('status', '==', 'INITIATED'), limit(30))
  );
  let settled = 0;
  for (const d of snap.docs) {
    try {
      const res = await settlePayment(d.id, actor);
      if (res.outcome !== 'pending_provider' && res.outcome !== 'already_processed') settled++;
    } catch {
      // Ignore individual lookup errors for abandoned external references
    }
  }
  await writeAuditLog(actor, 'JOB_RECONCILE_PAYMENTS', 'job', 'reconcile-payments', `Checked ${snap.size} open payment(s), updated ${settled}.`);
  return settled;
}
