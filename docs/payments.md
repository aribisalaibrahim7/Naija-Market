# Naija Market — Payments, Webhooks & Dynamic Split Architecture

## Integer Kobo Arithmetic
- Every monetary figure (`priceKobo`, `subtotalKobo`, `deliveryKobo`, `totalKobo`, `commissionKobo`, `vendorShareKobo`) is stored and processed strictly as non-negative integer **kobo** (`1 NGN = 100 kobo`).
- Commission is calculated in basis points on item subtotals (`Math.floor((subtotalKobo * commissionBps) / 10_000)`), rounded down so the accounting invariant strictly holds:
  `sum(vendorShareKobo) + platformCommissionKobo === totalKobo`.
- Delivery fees belong 100% to the fulfilling vendor.

## Payout Modes (`PAYOUT_MODE`)
1. **`split` (default)**: Single Paystack transaction initialized with a dynamic flat split payload (`type: "flat"`, `currency: "NGN"`, `bearer_type: "account"`, `subaccounts: [{ subaccount: "ACCT_...", share: vendorShareKobo }]`). Each vendor must have an `ACTIVE` store and verified payout subaccount before publishing live listings. Immutable `SALE`, `DELIVERY`, and `COMMISSION` ledger entries are also written on settlement.
2. **`ledger`**: Collects the full payment into the platform Paystack account and appends immutable `SALE`, `DELIVERY`, and `COMMISSION` ledger entries per vendor order for manual settlement.

## Paystack Webhook Security (`POST /api/v1/payments/webhook`)
- Mounted with `express.raw({ type: 'application/json' })` **before** `express.json()` so signatures are computed over exact untouched raw bytes.
- Supports Paystack's modern `Paystack-Signature` header (`t=<unix>,v1=<keyId>:<hmac_sha512>`) using `HMAC-SHA512(t + "." + rawBody, whsec_secret)`:
  - Enforces ±300 second timestamp replay tolerance.
  - Supports comma-separated rotating webhook secrets in `PAYSTACK_WEBHOOK_SECRET`.
  - Uses `crypto.timingSafeEqual` for constant-time comparison.
- Falls back to legacy `X-Paystack-Signature` (`HMAC-SHA512(rawBody, PAYSTACK_SECRET_KEY)`) when `Paystack-Signature` is absent.
- Optional official Paystack IP allowlist (`PAYSTACK_ENFORCE_IP_ALLOWLIST=true`): `52.31.139.75`, `52.49.173.169`, `52.214.14.220`.

## Single Idempotent Settlement (`settlePayment(reference)`)
- Shared across webhook delivery, browser confirmation polling, admin re-verification, scheduled reconciliation, and webhook replay.
- External Paystack `GET /transaction/verify/:reference` calls execute **outside** database transactions.
- Verifies exact `amount === expectedAmountKobo` and `currency === 'NGN'`; mismatches quarantine the payment as `FLAGGED` without marking the order `PAID`.
- Decision table:
  - `PENDING_PAYMENT`: consume active reservations, decrement `quantityReserved`, mark order `PAID`, append ledger entries, enqueue notification & outbox email.
  - `EXPIRED`: attempt to re-reserve from `quantityAvailable` in sorted `variantId` order; if available, consume and mark `PAID`; if depleted, mark `REFUND_PENDING` and queue an idempotent automatic refund.
  - `CANCELLED`: mark `REFUND_PENDING` and queue an idempotent automatic refund.
  - Already `PAID` / `PROCESSING` / `COMPLETED`: second successful reference automatically queues an idempotent duplicate-payment refund without modifying stock.

## NDPA 2023 Data Minimization
- Vendor 10-digit NUBAN bank account numbers are sent directly to Paystack's account resolution and subaccount endpoints on the server and are never persisted in Firestore. Only `paystackSubaccountCode`, `bankName`, `bankCode`, `accountName`, and masked `accountLast4` are stored.
