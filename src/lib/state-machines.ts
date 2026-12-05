import type { OrderStatus, PaymentStatus, VendorOrderStatus, VendorStatus, RefundStatus, WebhookStatus } from './types.ts';

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'EXPIRED', 'CANCELLED'],
  EXPIRED: ['PAID', 'REFUND_PENDING'],
  CANCELLED: ['REFUND_PENDING'],
  PAID: ['PROCESSING', 'REFUND_PENDING', 'COMPLETED'],
  PROCESSING: ['COMPLETED', 'REFUND_PENDING'],
  REFUND_PENDING: ['REFUNDED'],
  COMPLETED: [],
  REFUNDED: [],
};

export const VENDOR_ORDER_TRANSITIONS: Record<VendorOrderStatus, readonly VendorOrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PACKED', 'CANCELLED'],
  PACKED: ['SHIPPED'],
  SHIPPED: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export const FULFILMENT_STEPS: readonly VendorOrderStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PACKED',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionVendorOrder(from: VendorOrderStatus, to: VendorOrderStatus): boolean {
  return VENDOR_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export function getNextVendorFulfilmentAction(status: VendorOrderStatus): { next: VendorOrderStatus; label: string; requiresTracking?: boolean } | null {
  switch (status) {
    case 'PENDING':
      return { next: 'CONFIRMED', label: 'Confirm order' };
    case 'CONFIRMED':
      return { next: 'PACKED', label: 'Mark as packed' };
    case 'PACKED':
      return { next: 'SHIPPED', label: 'Dispatch shipment', requiresTracking: true };
    case 'SHIPPED':
      return { next: 'OUT_FOR_DELIVERY', label: 'Out for delivery' };
    case 'OUT_FOR_DELIVERY':
      return { next: 'DELIVERED', label: 'Mark delivered' };
    default:
      return null;
  }
}

export function deriveParentOrderStatus(
  current: OrderStatus,
  vendorStatuses: VendorOrderStatus[]
): OrderStatus {
  if (vendorStatuses.length === 0) return current;
  if (current === 'PENDING_PAYMENT' || current === 'EXPIRED' || current === 'CANCELLED' || current === 'REFUNDED' || current === 'REFUND_PENDING') {
    return current;
  }
  const active = vendorStatuses.filter((s) => s !== 'CANCELLED');
  if (active.length === 0) return 'REFUND_PENDING';
  if (active.every((s) => s === 'DELIVERED')) return 'COMPLETED';
  if (active.some((s) => s !== 'PENDING')) return 'PROCESSING';
  return 'PAID';
}

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Awaiting payment',
  PAID: 'Paid',
  PROCESSING: 'Processing',
  COMPLETED: 'Completed',
  EXPIRED: 'Hold expired',
  CANCELLED: 'Cancelled',
  REFUND_PENDING: 'Refund pending',
  REFUNDED: 'Refunded',
};

export const VENDOR_ORDER_STATUS_LABEL: Record<VendorOrderStatus, string> = {
  PENDING: 'Pending confirmation',
  CONFIRMED: 'Confirmed',
  PACKED: 'Packed',
  SHIPPED: 'Shipped',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  INITIATED: 'Initiated',
  SUCCESS: 'Verified paid',
  FAILED: 'Failed',
  FLAGGED: 'Flagged mismatch',
};

export const VENDOR_STATUS_LABEL: Record<VendorStatus, string> = {
  PENDING: 'Pending review',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
};

export const REFUND_STATUS_LABEL: Record<RefundStatus, string> = {
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  PROCESSED: 'Processed',
  FAILED: 'Failed',
};

export const WEBHOOK_STATUS_LABEL: Record<WebhookStatus, string> = {
  RECEIVED: 'Received',
  PROCESSED: 'Processed',
  FAILED: 'Failed',
  IGNORED: 'Ignored',
};

export function getStatusTextClass(
  status: string
): string {
  switch (status) {
    case 'PAID':
    case 'SUCCESS':
    case 'DELIVERED':
    case 'COMPLETED':
    case 'ACTIVE':
    case 'PROCESSED':
    case 'VISIBLE':
    case 'SENT':
    case 'CONSUMED':
      return 'text-[#15803D]';
    case 'PENDING_PAYMENT':
    case 'PENDING':
    case 'INITIATED':
    case 'PROCESSING':
    case 'CONFIRMED':
    case 'PACKED':
    case 'SHIPPED':
    case 'OUT_FOR_DELIVERY':
    case 'REFUND_PENDING':
    case 'RECEIVED':
      return 'text-[#B45309]';
    case 'FAILED':
    case 'FLAGGED':
    case 'SUSPENDED':
    case 'CANCELLED':
    case 'EXPIRED':
    case 'HIDDEN':
      return 'text-[#B91C1C]';
    default:
      return 'text-[#57534E]';
  }
}
