export type UserRole = 'CUSTOMER' | 'VENDOR' | 'ADMIN';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED';
export type VendorStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';
export type ProductStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
export type ReservationStatus = 'ACTIVE' | 'CONSUMED' | 'RELEASED' | 'EXPIRED';
export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REFUND_PENDING'
  | 'REFUNDED';
export type VendorOrderStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PACKED'
  | 'SHIPPED'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';
export type PaymentStatus = 'INITIATED' | 'SUCCESS' | 'FAILED' | 'FLAGGED';
export type WebhookStatus = 'RECEIVED' | 'PROCESSED' | 'FAILED' | 'IGNORED';
export type RefundStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';
export type LedgerEntryType = 'SALE' | 'DELIVERY' | 'COMMISSION' | 'REFUND';
export type ReviewStatus = 'VISIBLE' | 'HIDDEN';
export type NotificationType = 'ORDER' | 'PAYMENT' | 'SHIPMENT' | 'VENDOR' | 'REFUND' | 'STOCK';
export type OutboxStatus = 'PENDING' | 'SENT' | 'FAILED';
export type PayoutMode = 'split' | 'ledger';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  role: UserRole;
  status: AccountStatus;
  vendorId?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface Address {
  id: string;
  userId: string;
  fullName: string;
  phone: string;
  street: string;
  city: string;
  state: string;
  landmark?: string;
  isDefault: boolean;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface AddressSnapshot {
  fullName: string;
  phone: string;
  street: string;
  city: string;
  state: string;
  landmark?: string;
}

export interface ShippingZone {
  id: string;
  vendorId: string;
  ownerUid: string;
  name: string;
  states: string[];
  feeKobo: number;
  etaDays: number;
  updatedAtMs?: number;
}

export interface Vendor {
  id: string;
  ownerUid: string;
  name: string;
  slug: string;
  tagline?: string;
  description: string;
  city: string;
  state: string;
  logoUrl?: string;
  bannerUrl?: string;
  returnPolicy?: string;
  shippingPolicy?: string;
  status: VendorStatus;
  commissionBps: number;
  paystackSubaccountCode?: string;
  bankName?: string;
  bankCode?: string;
  accountName?: string;
  accountLast4?: string;
  payoutVerified: boolean;
  ratingAvg: number;
  ratingCount: number;
  shippingZones?: ShippingZone[];
  createdAtMs?: number;
  updatedAtMs?: number;
  isSeeded?: boolean;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  parentId?: string;
  description?: string;
  imageUrl?: string;
  sortOrder: number;
  createdAtMs?: number;
}

export interface InventoryVariant {
  variantId: string;
  productId: string;
  vendorId: string;
  vendorOwnerUid: string;
  sku: string;
  optionLabel: string;
  priceKobo: number;
  quantityAvailable: number;
  quantityReserved: number;
  lowStockThreshold: number;
  updatedAtMs?: number;
}

export interface Product {
  id: string;
  vendorId: string;
  vendorOwnerUid: string;
  vendorName: string;
  vendorSlug: string;
  categoryId: string;
  categorySlug: string;
  parentCategorySlug: string;
  title: string;
  slug: string;
  description: string;
  origin?: string;
  status: ProductStatus;
  images: string[];
  imageCrop?: string;
  minPriceKobo: number;
  maxPriceKobo: number;
  ratingAvg: number;
  ratingCount: number;
  featured: boolean;
  variantIds: string[];
  variants?: InventoryVariant[];
  createdAtMs?: number;
  updatedAtMs?: number;
  isSeeded?: boolean;
}

export interface CartLineInput {
  variantId: string;
  productId: string;
  vendorId: string;
  quantity: number;
}

export interface ResolvedCartItem extends CartLineInput {
  product: Product;
  variant: InventoryVariant;
  vendor: Vendor;
  lineTotalKobo: number;
  warning?: 'OUT_OF_STOCK' | 'REDUCED_STOCK' | 'UNAVAILABLE';
}

export interface OrderItemSnapshot {
  orderItemId: string;
  productId: string;
  productSlug: string;
  variantId: string;
  sku: string;
  title: string;
  optionLabel: string;
  imageUrl: string;
  imageCrop?: string;
  unitPriceKobo: number;
  quantity: number;
  lineTotalKobo: number;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  customerEmail: string;
  idempotencyKey: string;
  status: OrderStatus;
  subtotalKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  currency: 'NGN';
  payoutMode: PayoutMode;
  addressSnapshot: AddressSnapshot;
  vendorIds: string[];
  openPaymentRef?: string;
  reservationExpiresAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface VendorOrder {
  id: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  deliveryState: string;
  deliveryCity: string;
  vendorId: string;
  vendorOwnerUid: string;
  vendorName: string;
  vendorSubaccountCode?: string;
  status: VendorOrderStatus;
  subtotalKobo: number;
  deliveryKobo: number;
  commissionBps: number;
  commissionKobo: number;
  vendorShareKobo: number;
  etaDays: number;
  courier?: string;
  trackingCode?: string;
  items: OrderItemSnapshot[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ShipmentEvent {
  id: string;
  vendorOrderId: string;
  orderId: string;
  customerId: string;
  vendorOwnerUid: string;
  status: VendorOrderStatus;
  note: string;
  courier?: string;
  trackingCode?: string;
  createdAtMs: number;
}

export interface StockReservation {
  id: string;
  orderId: string;
  customerId: string;
  variantId: string;
  vendorId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PaymentSplitItem {
  vendorId: string;
  vendorName: string;
  subaccountCode?: string;
  vendorShareKobo: number;
  commissionKobo: number;
}

export interface Payment {
  reference: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  status: PaymentStatus;
  amountKobo: number;
  verifiedAmountKobo?: number;
  currency: 'NGN';
  channel?: string;
  payoutMode: PayoutMode;
  paystackTransactionId?: string;
  authorizationUrl?: string;
  flagReason?: string;
  splitSummary?: PaymentSplitItem[];
  platformCommissionKobo: number;
  paidAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface WebhookEvent {
  dedupeKey: string;
  eventType: string;
  reference: string;
  customerId?: string;
  signatureHeader?: string;
  signatureValid: boolean;
  status: WebhookStatus;
  attempts: number;
  duplicateHits: number;
  lastOutcome: string;
  payload: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface Refund {
  idempotencyKey: string;
  paymentReference: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  amountKobo: number;
  reason: string;
  status: RefundStatus;
  paystackRefundId?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LedgerEntry {
  id: string;
  orderId: string;
  orderNumber: string;
  vendorOrderId: string;
  vendorId: string;
  vendorOwnerUid: string;
  customerId: string;
  type: LedgerEntryType;
  amountKobo: number;
  payoutMode: PayoutMode;
  note: string;
  createdAtMs: number;
}

export interface Review {
  orderItemId: string;
  orderId: string;
  vendorOrderId: string;
  productId: string;
  vendorId: string;
  customerId: string;
  authorName: string;
  rating: number;
  title?: string;
  comment: string;
  photoUrl?: string;
  status: ReviewStatus;
  createdAtMs: number;
  updatedAtMs: number;
  isSeeded?: boolean;
}

export interface AppNotification {
  id: string;
  userId: string;
  title: string;
  body: string;
  type: NotificationType;
  orderId?: string;
  read: boolean;
  createdAtMs: number;
}

export interface OutboxEvent {
  id: string;
  type: string;
  userId: string;
  recipientEmail: string;
  subject: string;
  body: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorRole: UserRole | 'SYSTEM';
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  createdAtMs: number;
}

export interface PlatformSettings {
  commissionBps: number;
  reservationTtlMinutes: number;
  payoutMode: PayoutMode;
  catalogSeeded?: boolean;
  updatedAtMs?: number;
}

export interface ServerConfigInfo {
  mode: 'live_api' | 'test_simulator';
  paystackConfigured: boolean;
  webhookSecretConfigured: boolean;
  enforceIpAllowlist: boolean;
  cloudinaryConfigured: boolean;
  resendConfigured: boolean;
  defaultPayoutMode: PayoutMode;
  defaultCommissionBps: number;
  defaultReservationTtlMinutes: number;
}
