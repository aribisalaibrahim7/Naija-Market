import { z } from 'zod';
import { NIGERIAN_STATES, normalizeNigerianPhone, NG_PHONE_REGEX } from './nigerian-states.ts';

export const safeIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid identifier format');

export const addressSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter recipient full name').max(120),
  phone: z
    .string()
    .trim()
    .transform(normalizeNigerianPhone)
    .refine((val) => NG_PHONE_REGEX.test(val), 'Enter a valid Nigerian phone number (+2348012345678)'),
  street: z.string().trim().min(3, 'Enter street address').max(200),
  city: z.string().trim().min(2, 'Enter city or LGA').max(80),
  state: z.enum(NIGERIAN_STATES, { message: 'Select a valid Nigerian state' }),
  landmark: z.string().trim().max(160).optional().default(''),
  isDefault: z.boolean().optional().default(false),
});

export const vendorApplicationSchema = z.object({
  name: z.string().trim().min(2, 'Store name must be at least 2 characters').max(100),
  tagline: z.string().trim().max(180).optional().default(''),
  description: z.string().trim().min(10, 'Describe what your store sells').max(1500),
  city: z.string().trim().min(2, 'Enter city').max(80),
  state: z.enum(NIGERIAN_STATES, { message: 'Select a Nigerian state' }),
  returnPolicy: z.string().trim().max(600).optional().default('Returns accepted within 7 days for unused items in original packaging.'),
  shippingPolicy: z.string().trim().max(600).optional().default('Orders ship within 1–2 business days via verified Nigerian couriers.'),
});

export const payoutBankSchema = z.object({
  bankCode: z.string().trim().min(2).max(20),
  bankName: z.string().trim().min(2).max(100),
  accountNumber: z
    .string()
    .trim()
    .regex(/^[0-9]{10}$/, 'Nigerian NUBAN account numbers must be exactly 10 digits'),
  accountName: z.string().trim().min(2).max(120).optional(),
});

export const shippingZoneSchema = z.object({
  name: z.string().trim().min(2).max(80),
  states: z.array(z.string().min(2).max(60)).min(1, 'Select at least one state').max(37),
  feeKobo: z.number().int().min(0).max(50_000_000),
  etaDays: z.number().int().min(1).max(30),
});

export const productVariantInputSchema = z.object({
  variantId: safeIdSchema.optional(),
  sku: z.string().trim().min(2).max(64),
  optionLabel: z.string().trim().min(1).max(80),
  priceKobo: z.number().int().min(100, 'Minimum price is ₦1').max(500_000_000),
  quantityAvailable: z.number().int().min(0).max(100_000),
  lowStockThreshold: z.number().int().min(0).max(1000).default(5),
});

export const productInputSchema = z.object({
  title: z.string().trim().min(2).max(160),
  categoryId: safeIdSchema,
  description: z.string().trim().min(10).max(3000),
  origin: z.string().trim().max(80).optional().default('Lagos, Nigeria'),
  status: z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']).default('DRAFT'),
  images: z.array(z.string().min(1).max(500)).min(1).max(8),
  variants: z.array(productVariantInputSchema).min(1).max(12),
});

export const reviewInputSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(120).optional().default(''),
  comment: z.string().trim().min(3, 'Write a brief review (at least 3 characters)').max(1200),
  photoUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine(
      (v) => !v || v.startsWith('https://') || v.startsWith('/src/assets/'),
      'Photo URL must use HTTPS'
    ),
});

export const initializePaymentSchema = z.object({
  orderId: safeIdSchema,
  orderNumber: z.string().min(4).max(40),
  reference: safeIdSchema,
  email: z.string().email().max(254),
  amountKobo: z.number().int().min(100).max(500_000_000),
  currency: z.literal('NGN').default('NGN'),
  payoutMode: z.enum(['split', 'ledger']).default('split'),
  callbackUrl: z.string().url().max(500).optional(),
  splits: z
    .array(
      z.object({
        vendorId: safeIdSchema,
        vendorName: z.string().min(1).max(100),
        subaccountCode: z.string().max(80).optional(),
        subtotalKobo: z.number().int().min(0),
        deliveryKobo: z.number().int().min(0),
        commissionBps: z.number().int().min(0).max(5000),
        vendorShareKobo: z.number().int().min(0),
        commissionKobo: z.number().int().min(0),
      })
    )
    .min(1)
    .max(10),
});

export const refundRequestSchema = z.object({
  paymentReference: safeIdSchema,
  amountKobo: z.number().int().min(100).max(500_000_000),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: safeIdSchema,
});

export const simulatorCompleteSchema = z.object({
  reference: safeIdSchema,
  channel: z.enum(['card', 'bank_transfer', 'ussd']).default('card'),
  scenario: z
    .enum([
      'normal',
      'amount_mismatch',
      'currency_mismatch',
      'failed',
      'bad_signature',
      'stale_timestamp',
      'tampered_body',
    ])
    .default('normal'),
  amountOverrideKobo: z.number().int().min(100).optional(),
  currencyOverride: z.string().min(3).max(6).optional(),
});

export const platformSettingsSchema = z.object({
  commissionBps: z.number().int().min(0).max(5000),
  reservationTtlMinutes: z.number().int().min(1).max(240),
  payoutMode: z.enum(['split', 'ledger']),
});

export function isSafeAssetUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('/src/assets/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
