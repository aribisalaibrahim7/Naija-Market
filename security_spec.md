# Naija Market — Firestore Security Specification (Phase 0 TDD)

## 1. Core Data Invariants
1. **Non-Negative Inventory**: For every `/inventory/{variantId}` document, `quantityAvailable` and `quantityReserved` are integers `>= 0`. Negative stock is rejected by the rules engine regardless of client code.
2. **Stock Conservation on Customer Reservation/Release**: A customer reserving stock can only decrease `quantityAvailable` and increase `quantityReserved` by the exact same positive integer `q` (`available + reserved` remains identical). A customer committing stock after payment can only decrease `quantityReserved` (`quantityAvailable` unchanged).
3. **Price Immutability for Customers**: Customers can never create `inventory` docs or modify `priceKobo`, `sku`, `vendorId`, or `vendorOwnerUid`.
4. **Role & Status Integrity**: Users cannot self-assign `ADMIN` or `VENDOR` roles during registration (except the verified bootstrapped admin email `ibmtecksolution@gmail.com`), and cannot alter their own `role` or `status` on update.
5. **PII Isolation**: User profiles (`/users/{userId}`), saved Nigerian addresses (`/users/{userId}/addresses/{addressId}`), cart items, orders, and notifications are readable and queryable only by the owning user or a verified admin. Vendor payout records store only `accountLast4` (4 digits) — never full account numbers.
6. **Verified-Buyer Reviews**: Every `/reviews/{orderItemId}` requires `rating` integer in `[1, 5]`, `customerId == request.auth.uid`, and an existing `DELIVERED` parent `vendorOrder` owned by the caller.
7. **Idempotency Locks**: `/orderIdempotency/{keyId}`, `/stockReservations/{orderId_variantId}`, `/payments/{reference}`, `/webhookEvents/{dedupeKey}`, and `/refunds/{idempotencyKey}` use deterministic IDs so duplicates fail atomically.
8. **Terminal State Locking**: Once an order reaches `COMPLETED` or `REFUNDED`, a vendorOrder reaches `DELIVERED` or `CANCELLED`, or a payment reaches `SUCCESS`, non-admin clients cannot rewrite those terminal states.
9. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps must equal server `request.time`.
10. **Path Variable Hardening**: Every single-document operation validates document IDs via `^[a-zA-Z0-9_\-]+$` with max length 128.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Privilege Escalation on Signup**: `POST /users/{uid}` with `{ role: "ADMIN", status: "ACTIVE", ... }` by a non-admin email → `PERMISSION_DENIED`.
2. **Self-Promotion Shadow Update**: `PATCH /users/{uid}` with `{ displayName: "Ada", role: "ADMIN" }` → `PERMISSION_DENIED`.
3. **Negative Stock Injection**: `PATCH /inventory/var_1` with `{ quantityAvailable: -5 }` → `PERMISSION_DENIED`.
4. **Price Tampering During Reservation**: Customer `PATCH /inventory/var_1` changing `priceKobo: 100` while reserving → `PERMISSION_DENIED`.
5. **Ghost Field / Shadow Key Attack**: `POST /vendors/v_1` including extra undeclared field `{ isVerified: true }` → `PERMISSION_DENIED`.
6. **Cross-Tenant Order Read (PII Leak)**: User B calling `GET /orders/{orderOfUserA}` or `LIST /orders` without `customerId == uidB` → `PERMISSION_DENIED`.
7. **Vendor Cross-Store Tampering**: Vendor A updating `/products/{productOfVendorB}` or `/vendorOrders/{orderOfVendorB}` → `PERMISSION_DENIED`.
8. **Review Rating Out of Bounds**: `POST /reviews/item_1` with `{ rating: 6 }` or `{ rating: 0 }` → `PERMISSION_DENIED`.
9. **Unverified Buyer Review**: `POST /reviews/item_fake` referencing a `vendorOrderId` that is still `PENDING` or belongs to another user → `PERMISSION_DENIED`.
10. **Email Spoofing Admin Bypass**: Token with `email: "ibmtecksolution@gmail.com"` and `email_verified: false` accessing `/admin` collections → `PERMISSION_DENIED`.
11. **Terminal State Rollback**: Customer modifying a `DELIVERED` `/vendorOrders/{id}` back to `CANCELLED` or a `SUCCESS` `/payments/{ref}` back to `INITIATED` → `PERMISSION_DENIED`.
12. **ID Poisoning & Client Timestamp Forgery**: `POST /orders/{200-char-junk-id}` or supplying a backdated `createdAt` != `request.time` → `PERMISSION_DENIED`.
