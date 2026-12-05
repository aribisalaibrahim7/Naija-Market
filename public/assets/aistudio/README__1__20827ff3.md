<div align="center">

# Naija Market

**A multi-vendor e-commerce marketplace for Nigerian sellers and shoppers**

*One marketplace. Many stores. Payments you can trust.*

![Status](https://img.shields.io/badge/status-planning-blue)
![Next.js](https://img.shields.io/badge/Next.js-App_Router-black?logo=nextdotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Prisma-336791?logo=postgresql&logoColor=white)
![Paystack](https://img.shields.io/badge/Paystack-test_mode_demo-0ba4db)

[Live demo](https://your-project.vercel.app) · [Source code](https://github.com/your-username/naija-market) · [Architecture](#system-architecture) · [Payment safety](#technical-challenge-payment-verification-and-inventory-consistency)

</div>

Naija Market lets independent vendors open a store, list products, manage stock and get paid without building their own website. Customers shop across many vendors in one cart and pay once with Paystack. The hard part, and the focus of this project, is getting money and stock exactly right: a customer is never charged twice and a product is never sold beyond available stock, even when webhooks are retried, buttons are double-clicked or two people want the last unit.

> **Status:** Planning. This README is the project brief and build plan. Update the status badge and the [roadmap](#roadmap) as features ship. The public demo runs in Paystack **test mode**; going live requires a verified Paystack business account.

## Table of contents

- [Project brief](#project-brief)
- [Core features](#core-features)
- [Tech stack and trade-offs](#tech-stack-and-trade-offs)
- [System architecture](#system-architecture)
- [Project structure](#project-structure)
- [Data model](#data-model)
- [API design](#api-design)
- [Technical challenge: payment verification and inventory consistency](#technical-challenge-payment-verification-and-inventory-consistency)
- [Marketplace flows](#marketplace-flows)
- [Admin dashboard](#admin-dashboard)
- [Security and privacy](#security-and-privacy)
- [Roadmap](#roadmap)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Deployment](#deployment)
- [Case study and visuals](#case-study-and-visuals)
- [Contributing and license](#contributing-and-license)

---

## Project brief

### The problem

Small businesses and independent vendors need a way to sell products, manage inventory, receive payments and reach customers without building an individual online store each.

| Obstacle | Effect |
|---|---|
| No storefront of their own | Small vendors lack the budget or skills to build and maintain an online store. |
| Hard to be found | Individual shops have no shared audience, and customers can't compare sellers in one place. |
| Manual stock and orders | Inventory kept in notebooks or chat threads causes overselling and missed orders. |
| Payment trust | Customers worry about paying strangers; vendors worry about fake transfers. |
| Opaque delivery | Customers can't see where an order is or when it will arrive. |

### The solution

Naija Market is a multi-vendor marketplace where:

- **Vendors open a store quickly.** Register, get approved, add products with photos, set stock and delivery fees.
- **Customers shop many vendors and pay once.** One cart across vendors, one Paystack payment, and each vendor's share is settled automatically.
- **Stock and payments stay consistent.** Stock is reserved at checkout, payments are confirmed by signed webhooks and every state change is idempotent.
- **Orders are fulfilled and tracked.** Vendors update order status; customers follow a delivery timeline and get notifications.
- **Trust is built in.** Verified-buyer reviews and ratings, plus admin oversight of vendors and transactions.

### Who it's for

- **Customers:** browse many vendors, pay once, track every delivery.
- **Vendors:** small businesses and independent sellers who need a store, stock control and payments without building a site.
- **Admins:** platform operators who approve vendors, watch transactions and resolve problems.

### Goals

| Goal | Target |
|---|---|
| Correct money | A customer is never charged twice for one order; every successful payment reconciles to exactly one order |
| Correct stock | No product is sold beyond available stock, even under concurrent checkouts, enforced by the database itself |
| Vendor-ready | A new vendor goes from sign-up to a first listing quickly, with dashboards for products, stock and orders |
| Fast on mobile | Mobile-first with optimised images; Lighthouse performance of 90+ on mobile |
| Accessible | WCAG 2.1 AA as the working standard |
| Showcase-ready | Live demo with sample products, documented repository with schema and setup, visuals and an order-tracking GIF |

### Scope

- **In scope (MVP):** everything under [Core features](#core-features).
- **Out of scope for now:** pay on delivery, discount codes, returns and dispute workflows (basic cancel and refund only), live logistics-API integration (vendors update status manually), multi-currency, native mobile apps, buyer-seller chat.

---

## Core features

| Feature | What it delivers | Key tech |
|---|---|---|
| **Customer and vendor authentication** | Email/password and Google sign-in, email verification, password reset; roles `CUSTOMER`, `VENDOR`, `ADMIN` | Auth.js with the Prisma adapter |
| **Vendor registration and store management** | Apply to sell, store profile (name, logo, banner, policies), delivery zones and fees, payout bank details, admin approval | Cloudinary, Paystack subaccounts |
| **Product listings, categories, search and filters** | Products with variants and images, category tree, full-text search, filters (category, price, rating, in stock, vendor) and sorting | PostgreSQL full-text search |
| **Shopping cart and checkout** | Persistent cart across vendors, server-validated prices and stock, Nigerian delivery addresses, per-vendor delivery fees | Server-side cart and pricing |
| **Paystack payment integration** | One payment per checkout, hosted checkout, verified webhooks, automatic vendor split, refunds | Paystack API |
| **Inventory and order management** | Stock levels, low-stock alerts, per-vendor order queue, status updates | PostgreSQL transactions |
| **Delivery tracking and notifications** | Per-vendor shipment timeline; in-app and email notifications on every status change (SMS optional) | Transactional outbox, Resend |
| **Admin dashboard** | Approve or suspend vendors, manage customers, categories, transactions, refunds and reviews; webhook log with replay | Role-guarded, audit-logged |
| **Customer reviews and ratings** | Verified-buyer reviews with star ratings and optional photos, moderation, rating summaries | One review per purchased item |

---

## Tech stack and trade-offs

| Layer | Technology | Why | Trade-off to manage |
|---|---|---|---|
| Frontend | Next.js (App Router), TypeScript | Server-rendered, SEO-friendly catalogue pages; one codebase for UI and API; typed end to end | Cached pages can show stale price or stock, so both are always re-checked on the server at cart and checkout |
| Backend | Next.js API (Route Handlers under `/api/v1`) on the Node.js runtime, with a service layer | Shared types and Zod schemas with the UI; no separate service to host; Node.js for `crypto`, Prisma and Paystack calls | Serverless time limits and cold starts: keep handlers short and never make network calls inside a database transaction |
| Database | PostgreSQL | Orders, payments, products, vendors and inventory need reliable relationships and transactional consistency (see below) | Needs migrations and hand-written SQL for constraints Prisma can't express |
| ORM | Prisma ORM 7 | Type-safe queries and migrations; the schema doubles as documentation | CHECK constraints, partial indexes and full-text search live in raw SQL. Prisma 8 was still a release candidate when this was written, so pin version 7 |
| Authentication | Auth.js (v5, `next-auth@beta`) | Credentials and OAuth sign-in, Prisma adapter, route protection | Auth.js is now in maintenance mode under the Better Auth team (security fixes only). Keep auth behind `server/auth` so a later move is contained. Credentials sign-in uses JWT sessions, so re-check role and status in the database for sensitive actions |
| Payments | Paystack | Nigerian-first: cards, bank transfer and USSD; hosted checkout keeps card data off our servers; signed webhooks; split payments and refunds | Bank transfer and USSD finish asynchronously, so the webhook, not the browser redirect, is the source of truth; test and live modes are separate |
| Media storage | Cloudinary | Direct signed uploads; on-the-fly resizing and `f_auto,q_auto` delivery keep images light on mobile data | Usage-based pricing and lock-in: store only public IDs |
| Hosting | Vercel (app) plus a managed PostgreSQL provider (Neon, Supabase or similar) | Git-push deploys and preview URLs | Hobby is for non-commercial use and cron is limited to once a day; use pooled connections and keep regions close together |

### Why PostgreSQL over MongoDB

Orders, payments, products, vendors and inventory require reliable relationships and transactional consistency. MongoDB does support multi-document transactions, but PostgreSQL makes integrity the default, so the database itself rejects invalid states and a bug in application code can't silently oversell:

- **Foreign keys** keep orders, payments and line items consistent.
- **CHECK constraints** make negative stock impossible.
- **Unique and partial unique indexes** turn "no duplicates" into a database guarantee.
- **ACID transactions** let stock, order and payment change together or not at all.
- **Row-level locking with atomic conditional updates** serialises contested stock safely.
- **SQL** handles search, aggregates and reporting without extra tooling.

### Payments and payouts

The customer pays once per checkout: one Paystack transaction in NGN, with the amount in kobo (1 naira = 100 kobo). How vendors get their money is a design choice:

| Option | How it works | Pros | Cons |
|---|---|---|---|
| **A. Paystack dynamic split (default)** | Each vendor has a Paystack subaccount. At initialisation the order carries a split: each vendor's share (items plus delivery, minus commission) goes to their subaccount and the platform keeps the commission | Customer pays once; no custody of vendor funds; no payout code to build | Vendors are paid whether or not delivery succeeds; refunds after settlement need care; check Paystack's limit on subaccounts per split |
| B. Platform holds funds, ledger and payouts | All money lands in the platform account; a ledger tracks each vendor's balance; payouts happen after delivery | Escrow-style protection; full control of timing | More code and compliance; needs transfer access on the Paystack account |

Option A is the default (`PAYOUT_MODE=split`). A vendor can't publish products until their payout details are verified and a subaccount exists. `PAYOUT_MODE=ledger` skips the split and records vendor balances only, which is handy for demos and as a base for Option B. Either way, `LedgerEntry` rows record sales, commission and refunds, and the split shares plus the platform commission must always add up to the order total.

### Suggested supporting libraries

| Purpose | Library |
|---|---|
| UI | Tailwind CSS, shadcn/ui, `next-cloudinary` |
| Validation and forms | Zod, React Hook Form |
| Email and SMS | Resend; Termii or Africa's Talking for optional SMS |
| Rate limiting | Upstash Ratelimit or Vercel firewall rules |
| Tests | Vitest, Playwright, Testcontainers (real PostgreSQL), MSW (mock Paystack) |

---

## System architecture

```mermaid
flowchart LR
    subgraph Clients["Browsers"]
        C["Customer"]
        V["Vendor"]
        A["Admin"]
    end

    subgraph Vercel["Vercel (Next.js on Node.js)"]
        UI["App Router UI<br/>server and client components"]
        API["Route Handlers<br/>/api/v1/*"]
        SVC["Service layer<br/>orders, inventory, payments, notifications"]
        JOBS["Job endpoints<br/>expiry sweeper, reconciliation, outbox"]
    end

    DB[("PostgreSQL<br/>via Prisma")]
    PS["Paystack<br/>checkout, verify, refunds, webhooks"]
    CL["Cloudinary<br/>images"]
    MAIL["Email and SMS<br/>Resend, optional SMS"]

    C --> UI
    V --> UI
    A --> UI
    UI --> API
    API --> SVC
    SVC --> DB
    SVC -->|"initialize, verify, refund"| PS
    PS -->|"signed webhooks"| API
    UI -->|"signed uploads"| CL
    SVC --> MAIL
    JOBS --> SVC
```

### Key design decisions

1. **Money is integer kobo.** Totals are computed on the server from database prices; the client and Paystack metadata are never trusted for amounts.
2. **Reserve first, charge second.** Stock is reserved atomically before the customer is sent to pay.
3. **One settlement function, many callers.** The webhook, the browser callback and the reconciliation job all call the same idempotent `settlePayment(reference)`.
4. **The database is the last line of defence.** CHECK and unique constraints make overselling and duplicates impossible even if application code has a bug.
5. **No network calls inside database transactions.** Paystack is called before or after a transaction, never during one.
6. **Transactional outbox.** Notifications are written in the same transaction as the state change and sent afterwards.
7. **Orders split by vendor.** One customer `Order` and one `VendorOrder` per vendor, so each vendor fulfils and tracks independently.
8. **Thin route handlers.** Handlers validate, authorise and delegate to the service layer.

---

## Project structure

```text
naija-market/
├── .github/
│   └── workflows/ci.yml            # lint, typecheck, unit and integration tests on every PR
├── prisma/
│   ├── schema.prisma               # models and enums
│   ├── migrations/                 # includes hand-written SQL: CHECK constraints, partial indexes, full-text search
│   └── seed.ts                     # vendors, categories, about 60 sample products, demo accounts
├── prisma.config.ts                # connection string and migrations path (Prisma 7)
├── src/
│   ├── app/
│   │   ├── (storefront)/           # homepage, search, categories, product, store pages, cart, checkout
│   │   │   ├── search/
│   │   │   ├── c/[category]/
│   │   │   ├── p/[slug]/
│   │   │   ├── stores/[slug]/
│   │   │   ├── cart/
│   │   │   └── checkout/           # address, review, pay, confirm
│   │   ├── (account)/account/      # orders, tracking, reviews, addresses, settings
│   │   ├── (auth)/                 # login, register, verify email, reset password
│   │   ├── (vendor)/vendor/        # onboarding, dashboard, products, inventory, orders, earnings, store settings
│   │   ├── (admin)/admin/          # vendors, customers, orders, transactions, refunds, reviews, webhooks, settings
│   │   └── api/
│   │       ├── auth/[...nextauth]/ # Auth.js handlers
│   │       └── v1/
│   │           ├── products/  vendors/  cart/  orders/  admin/
│   │           ├── payments/       # initialize, verify, webhook
│   │           ├── categories/  uploads/  notifications/
│   │           ├── internal/jobs/  # secured: release-expired, reconcile-payments, dispatch-outbox
│   │           └── health/
│   ├── server/                     # server-only domain logic
│   │   ├── services/
│   │   │   ├── catalog.ts          # search and filters
│   │   │   ├── orders.ts           # create, cancel, state transitions
│   │   │   ├── inventory.ts        # reserve, commit, release, adjust
│   │   │   ├── payments.ts         # initialize, settlePayment, refund
│   │   │   ├── vendors.ts
│   │   │   ├── reviews.ts
│   │   │   └── notifications.ts    # outbox and dispatch
│   │   ├── paystack/               # API client, signature verification, types
│   │   ├── auth/                   # Auth.js config, role and ownership guards
│   │   ├── jobs/                   # sweeper, reconciliation, outbox dispatcher
│   │   └── db.ts                   # Prisma client with the pg driver adapter
│   ├── components/                 # UI components
│   ├── lib/                        # shared: money (kobo and naira), Zod schemas, Nigerian states
│   └── proxy.ts                    # optimistic route guards (middleware.ts on Next.js 15 and earlier)
├── tests/
│   ├── unit/
│   ├── integration/                # real PostgreSQL: concurrency and webhook replay
│   └── e2e/                        # Playwright with Paystack test mode
├── docs/
│   ├── architecture.md
│   ├── payments.md
│   └── screenshots/
├── docker-compose.yml              # local PostgreSQL
├── .env.example
└── README.md
```

**Conventions**

- Route groups such as `(storefront)`, `(vendor)` and `(admin)` organise code without changing URLs.
- All business rules live in `server/services`; handlers and pages only call them.
- `proxy.ts` does optimistic redirects only. Real authorisation happens in the service layer on every request.
- Constraints Prisma can't express live in hand-edited migrations (`prisma migrate dev --create-only`).

---

## Data model

```mermaid
erDiagram
    USER ||--o| VENDOR : "may own"
    USER ||--o{ ADDRESS : has
    USER ||--o| CART : has
    VENDOR ||--o{ PRODUCT : lists
    VENDOR ||--o{ SHIPPING_ZONE : defines
    CATEGORY ||--o{ PRODUCT : groups
    CATEGORY ||--o{ CATEGORY : "parent of"
    PRODUCT ||--|{ VARIANT : has
    PRODUCT ||--o{ PRODUCT_IMAGE : shows
    VARIANT ||--|| INVENTORY : tracks
    CART ||--o{ CART_ITEM : holds
    VARIANT ||--o{ CART_ITEM : "added as"
    USER ||--o{ ORDER : places
    ORDER ||--|{ VENDOR_ORDER : "split into"
    VENDOR ||--o{ VENDOR_ORDER : fulfils
    VENDOR_ORDER ||--|{ ORDER_ITEM : contains
    VARIANT ||--o{ ORDER_ITEM : "sold as"
    VENDOR_ORDER ||--o{ SHIPMENT_EVENT : tracks
    ORDER ||--o{ PAYMENT : "paid by"
    ORDER ||--o{ STOCK_RESERVATION : holds
    VARIANT ||--o{ STOCK_RESERVATION : reserves
    PAYMENT ||--o{ REFUND : "refunded by"
    ORDER_ITEM ||--o| REVIEW : "reviewed in"
    PRODUCT ||--o{ REVIEW : receives
    USER ||--o{ NOTIFICATION : receives
```

All money is stored as integers in kobo (`Int`; use `BigInt` for aggregate columns that can exceed about 21 million naira). Timestamps are UTC and shown in `Africa/Lagos`.

| Model | Purpose | Key fields and constraints |
|---|---|---|
| `User`, `Account`, `VerificationToken` | Customers, vendors and admins (Auth.js adapter tables) | `email` unique, `role`, `status`, `passwordHash` |
| `Vendor`, `ShippingZone` | A store and its delivery fees | `slug` unique, `status` (`PENDING`, `ACTIVE`, `SUSPENDED`), `paystackSubaccountCode`, last four digits of the account only, optional `commissionBps`; zones have `states`, `feeKobo`, `etaDays` |
| `Category` | Category tree | `parentId`, `slug` unique |
| `Product`, `Variant`, `ProductImage` | Listings and sellable units (every product has at least one variant) | product `status` (`DRAFT`, `ACTIVE`, `ARCHIVED`), `ratingAvg`, `ratingCount`, `searchVector` (GIN); variant `sku` unique, `priceKobo` |
| `Inventory` | Stock per variant | `quantityAvailable`, `quantityReserved`, `lowStockThreshold`; both CHECK >= 0 |
| `StockReservation` | Hold on stock for an unpaid order | `status` (`ACTIVE`, `CONSUMED`, `RELEASED`, `EXPIRED`), `expiresAt`; unique (`orderId`, `variantId`) |
| `Cart`, `CartItem`, `Address` | Persistent cart and delivery addresses | cart item unique (`cartId`, `variantId`); address has a Nigerian `state` and a +234 `phone` |
| `Order` | One checkout | `orderNumber` unique, `status`, `subtotalKobo`, `deliveryKobo`, `totalKobo`, address snapshot; **unique (`customerId`, `idempotencyKey`)** |
| `VendorOrder`, `OrderItem`, `ShipmentEvent` | Each vendor's part of an order, its lines (with price snapshots) and its tracking timeline | status (`PENDING` to `DELIVERED`), `commissionKobo`, `courier`, `trackingCode` |
| `Payment` | One Paystack transaction attempt | **`reference` unique**, `status` (`INITIATED`, `SUCCESS`, `FAILED`, `FLAGGED`), `amountKobo`, `currency`, `paystackTransactionId`; at most one open attempt per order |
| `WebhookEvent` | Inbox of received webhooks | **`dedupeKey` unique**, `eventType`, `payload` JSON, `status` (`RECEIVED`, `PROCESSED`, `FAILED`, `IGNORED`), `attempts` |
| `Refund` | Refund requests and results | `paymentId`, `amountKobo`, `reason`, `status`, **unique `idempotencyKey`** |
| `Review` | Verified-buyer review | **unique `orderItemId`**, `rating` CHECK 1 to 5, `status` (`VISIBLE`, `HIDDEN`) |
| `LedgerEntry` | Record of sales, commission and refunds | `orderId`, `vendorId`, `type`, `amountKobo` |
| `Notification`, `OutboxEvent` | In-app notifications and reliable email and SMS delivery | outbox has `type`, `payload`, `status`, `attempts`, `nextAttemptAt` |
| `AuditLog`, `PlatformSetting` | Admin actions; commission rate and stock-hold time | |

**Constraints Prisma can't express** (hand-written SQL in a migration, shown with Prisma's default names):

```sql
-- Stock can never go negative, whatever the application does
ALTER TABLE "Inventory"
  ADD CONSTRAINT inventory_available_nonneg CHECK ("quantityAvailable" >= 0),
  ADD CONSTRAINT inventory_reserved_nonneg  CHECK ("quantityReserved"  >= 0);

-- At most one open payment attempt per order
CREATE UNIQUE INDEX payment_one_open_attempt
  ON "Payment" ("orderId") WHERE "status" = 'INITIATED';

-- Ratings are 1 to 5
ALTER TABLE "Review" ADD CONSTRAINT review_rating_range CHECK ("rating" BETWEEN 1 AND 5);

-- Full-text search over product title and description
ALTER TABLE "Product" ADD COLUMN "searchVector" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("title", '') || ' ' || coalesce("description", ''))) STORED;
CREATE INDEX product_search_idx ON "Product" USING GIN ("searchVector");
```

---

## API design

**Conventions**

- Base path `/api/v1`, JSON in and out. Auth.js keeps its own endpoints under `/api/auth/*`.
- Every handler resolves the session on the server, checks the role, and scopes every query to the signed-in user or vendor, so one vendor can never touch another's data.
- Request bodies and query strings are validated with Zod; money fields are integer kobo and named `...Kobo`.
- Errors use one shape: `{ "error": { "code": "OUT_OF_STOCK", "message": "...", "details": [] } }` with the right HTTP status.
- Lists use cursor pagination: `?limit=20&cursor=...`.
- `POST /orders` requires an `Idempotency-Key` header (a UUID created when the checkout page loads).
- Rate limits apply to sign-in, checkout, reviews and uploads.

The six core groups from the brief are `products`, `vendors`, `cart`, `orders`, `payments` and `admin`; the rest support them.

| Group | Method and path | Purpose | Access |
|---|---|---|---|
| products | `GET /products` | Search, filter and sort (`q`, `category`, `minPrice`, `maxPrice`, `rating`, `inStock`, `vendor`, `sort`, `cursor`) | Public |
| products | `GET /products/:slug` | Details with variants, images and rating summary | Public |
| products | `GET, POST /products/:id/reviews` | List reviews; create one (verified buyer, delivered item only) | Public, Customer |
| products | `GET /categories` | Category tree | Public |
| vendors | `POST /vendors` | Apply to sell (store created as `PENDING`) | Customer |
| vendors | `GET /vendors/:slug` | Public store page data | Public |
| vendors | `GET, PATCH /vendors/me` | Own store profile, policies and payout details | Vendor |
| vendors | `GET, POST /vendors/me/products`, `PATCH, DELETE /vendors/me/products/:id` | Product management | Vendor |
| vendors | `PATCH /vendors/me/inventory/:variantId` | Adjust stock (audited) | Vendor |
| vendors | `GET, POST, PATCH /vendors/me/shipping-zones` | Delivery zones and fees | Vendor |
| vendors | `GET /vendors/me/orders`, `GET /vendors/me/orders/:id` | Orders for the vendor's store | Vendor |
| vendors | `PATCH /vendors/me/orders/:id/status` | Advance fulfilment status; adds a shipment event and notifies the customer | Vendor |
| vendors | `GET /vendors/me/analytics` | Sales, orders and low-stock summary | Vendor |
| vendors | `POST /uploads/sign` | Signed Cloudinary upload parameters | Vendor, Customer |
| cart | `GET /cart` | Cart with live prices and stock warnings | Customer |
| cart | `POST /cart/items`, `PATCH, DELETE /cart/items/:id` | Change cart items | Customer |
| cart | `POST /cart/merge` | Merge a guest cart after sign-in | Customer |
| orders | `POST /orders` | Checkout: validate the cart, reserve stock, create the order (idempotent) | Customer |
| orders | `GET /orders`, `GET /orders/:id` | Order history and details | Customer |
| orders | `GET /orders/:id/tracking` | Per-vendor shipment timelines | Customer |
| orders | `POST /orders/:id/cancel` | Cancel before dispatch; releases stock and refunds if paid | Customer |
| orders | `GET /notifications`, `PATCH /notifications/:id/read` | In-app notifications | Signed in |
| payments | `POST /payments/initialize` | Create (or reuse) the open payment attempt for an order and call Paystack | Customer |
| payments | `GET /payments/verify?reference=` | Browser-callback verification (idempotent) | Customer |
| payments | `POST /payments/webhook` | Paystack webhooks (signature verified) | Paystack only |
| admin | `GET /admin/vendors`, `PATCH /admin/vendors/:id` | Review, approve, suspend, set commission | Admin |
| admin | `GET /admin/customers`, `PATCH /admin/customers/:id` | Search and suspend customers | Admin |
| admin | `GET /admin/orders`, `GET /admin/transactions` | Orders and payments | Admin |
| admin | `POST /admin/transactions/:id/refund`, `POST /admin/transactions/:id/reverify` | Refund (idempotent); re-check with Paystack and settle if paid | Admin |
| admin | `GET /admin/webhook-events`, `POST /admin/webhook-events/:id/replay` | Inspect and replay webhooks | Admin |
| admin | `GET, POST, PATCH /admin/categories`; `PATCH /admin/reviews/:id` | Catalogue and review moderation | Admin |
| admin | `GET /admin/reports/overview`; `GET, PATCH /admin/settings` | Reports; commission and stock-hold time | Admin |
| system | `GET /internal/jobs/release-expired`, `/reconcile-payments`, `/dispatch-outbox` | Scheduled jobs, secured with `CRON_SECRET` (GET for Vercel Cron compatibility) | Scheduler |
| system | `GET /health` | Health check | Public |

---

## Technical challenge: payment verification and inventory consistency

**Requirement:** a customer must not be charged twice, and a product must not be sold beyond available stock, even with retried webhooks, double-clicks, parallel tabs and a contested last unit. This is delivered with verified Paystack webhooks, database transactions and idempotency checks.

### Guarantees

1. **No overselling.** Stock is reserved atomically before payment, and the database rejects negative stock.
2. **No double charge.** One open payment attempt per order; any extra successful payment is detected and refunded automatically.
3. **Exactly-once settlement.** Webhook, callback and reconciliation call the same idempotent function, so a state change happens once no matter how many times it is triggered.
4. **Verified inputs only.** Webhooks need a valid signature, and amount and currency are checked against our own records and Paystack's Verify API before any value is given.
5. **Recoverable.** Late, lost or out-of-order events are repaired by Paystack's retries, our reconciliation job and admin replay.

### Checkout and payment flow

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant W as Web app
    participant API as Route Handlers
    participant DB as PostgreSQL
    participant PS as Paystack

    C->>W: Click Pay
    W->>API: POST /orders (Idempotency-Key)
    API->>DB: Transaction: reserve stock, create order and reservations
    DB-->>API: Order PENDING_PAYMENT (or 409 out of stock)
    W->>API: POST /payments/initialize (orderId)
    API->>DB: Create payment attempt INITIATED with a unique reference
    API->>PS: Initialize transaction (reference, amount in kobo, split)
    PS-->>API: authorization_url
    API-->>W: authorization_url
    W->>PS: Redirect to Paystack checkout
    C->>PS: Pays (card, transfer or USSD)
    par Webhook path
        PS->>API: POST /payments/webhook (charge.success, signed)
        API->>API: Verify signature, store event, call settlePayment
    and Callback path
        PS->>W: Redirect to /checkout/confirm?reference=...
        W->>API: GET /payments/verify?reference=...
        API->>API: Call settlePayment
    end
    API->>PS: Verify transaction (inside settlePayment)
    API->>DB: One transaction: claim payment, commit stock, mark order PAID
    API-->>W: Order PAID
```

### State machines

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT: checkout, stock reserved
    PENDING_PAYMENT --> PAID: payment verified
    PENDING_PAYMENT --> EXPIRED: hold expired, stock released
    PENDING_PAYMENT --> CANCELLED: customer cancels, stock released
    EXPIRED --> PAID: late payment, stock re-reserved
    EXPIRED --> REFUND_PENDING: late payment, stock gone
    CANCELLED --> REFUND_PENDING: payment arrived after cancel
    PAID --> PROCESSING: vendor confirms
    PAID --> REFUND_PENDING: cancelled before dispatch
    PROCESSING --> COMPLETED: all vendor orders delivered
    REFUND_PENDING --> REFUNDED: refund processed
    COMPLETED --> [*]
    REFUNDED --> [*]
```

Each vendor's part of the order has its own fulfilment states. Every transition writes a `ShipmentEvent` and an outbox notification, and illegal transitions are rejected by a transition table.

```mermaid
stateDiagram-v2
    [*] --> PENDING: order paid
    PENDING --> CONFIRMED: vendor accepts
    CONFIRMED --> PACKED
    PACKED --> SHIPPED: courier and tracking code added
    SHIPPED --> OUT_FOR_DELIVERY
    OUT_FOR_DELIVERY --> DELIVERED
    PENDING --> CANCELLED
    CONFIRMED --> CANCELLED
    DELIVERED --> [*]
    CANCELLED --> [*]
```

### Stock: reserve, commit, release

Stock has two counters per variant: `quantityAvailable` (sellable now) and `quantityReserved` (held for unpaid orders). Every change is one guarded SQL statement.

| Operation | When | Effect |
|---|---|---|
| Reserve | Checkout (`POST /orders`) | `available -= q`, `reserved += q`, only if `available >= q`; reservation `ACTIVE` with `expiresAt` |
| Commit | Payment verified | `reserved -= q`; reservation `CONSUMED` (only if it was `ACTIVE`) |
| Release | Cancel, failed payment or expired hold | `reserved -= q`, `available += q`; reservation `RELEASED` or `EXPIRED` (only if it was `ACTIVE`, so it happens once) |
| Adjust | Vendor restocks or corrects | `available += n`, audited; never touches `reserved` |

```ts
// src/server/services/inventory.ts (sketch)
export async function reserveStock(tx: Tx, orderId: string, items: LineItem[], expiresAt: Date) {
  // Always touch rows in the same order so concurrent checkouts can't deadlock
  for (const { variantId, quantity } of [...items].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    const { count } = await tx.inventory.updateMany({
      where: { variantId, quantityAvailable: { gte: quantity } },          // the guard
      data: {
        quantityAvailable: { decrement: quantity },
        quantityReserved: { increment: quantity },
      },
    });
    if (count === 0) throw new OutOfStockError(variantId);                  // rolls back the whole transaction
    await tx.stockReservation.create({ data: { orderId, variantId, quantity, expiresAt } });
  }
}
```

- **Isolation:** the PostgreSQL default (READ COMMITTED) plus atomic conditional updates is enough. SERIALIZABLE isn't needed and would add retry loops.
- **Expired holds** are released lazily (before any stock read or reservation for the affected variants) and by a sweeper job: daily Vercel Cron on Hobby, or an external scheduler such as GitHub Actions every 10 minutes. The status flip from `ACTIVE` is the lock, so a hold is released exactly once even if two sweepers race.
- **Safety net:** even if this code had a bug, the CHECK constraints make a negative balance impossible.

### Settlement: one function, many callers

The webhook is only a trigger. The truth comes from Paystack's Verify API and our own records.

```ts
// src/server/services/payments.ts (sketch)
export async function settlePayment(reference: string): Promise<SettleResult> {
  const payment = await db.payment.findUnique({ where: { reference }, include: { order: true } });
  if (!payment) return { outcome: "unknown_reference" };
  if (payment.status !== "INITIATED") return { outcome: "already_processed" };   // cheap exit for duplicates

  const verified = await paystack.verifyTransaction(reference);                  // network call, outside any DB transaction
  if (verified.status !== "success") return recordNotSuccessful(payment, verified);
  if (verified.amount !== payment.amountKobo || verified.currency !== payment.currency) {
    return flagPayment(payment, "AMOUNT_MISMATCH", verified);                    // no value given; admin alerted
  }

  return db.$transaction(
    async (trx) => {
      const claimed = await trx.payment.updateMany({
        where: { id: payment.id, status: "INITIATED" },                          // compare-and-set
        data: { status: "SUCCESS", paidAt: new Date(verified.paid_at), paystackTransactionId: String(verified.id) },
      });
      if (claimed.count === 0) return { outcome: "already_processed" };          // lost the race: someone else settled it

      return fulfilOrRefund(trx, payment, verified);                             // see the decision table below
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 },
  );
}
```

`fulfilOrRefund` runs inside the same transaction and decides what a successful payment means for the order:

| Order state when the payment is claimed | Action |
|---|---|
| `PENDING_PAYMENT` with `ACTIVE` reservations | Commit stock, mark `PAID`, create vendor orders, ledger entries and outbox notifications |
| `EXPIRED` (hold lapsed) | Try to reserve and commit stock again; if it works mark `PAID`, otherwise `REFUND_PENDING` with a refund |
| `CANCELLED` | `REFUND_PENDING` with a refund |
| Already `PAID` (a second successful payment for the same order) | Leave the order alone, create a refund for this payment, alert the admin |

Refunds are executed after the transaction through the outbox, and Paystack's `refund.pending`, `refund.processing`, `refund.processed` and `refund.failed` events update the `Refund` row.

### Webhook handling (`POST /payments/webhook`)

1. **Run on the Node.js runtime and read the raw body first** (`await request.text()`). Never parse and re-serialise JSON before checking the signature.
2. **Verify the signature.** Prefer the `Paystack-Signature` header (`t=<unix time>,v1=<key id>:<signature>`): reject if the timestamp is more than 300 seconds off, compute HMAC-SHA512 over `t`, a dot and the raw body with the `whsec_` webhook signing secret, and compare with every `v1` using `crypto.timingSafeEqual`. Accept a list of secrets so rotation works. Until Paystack's new header is active on your account, fall back to the older, deprecated `X-Paystack-Signature` (HMAC-SHA512 of the raw body keyed with the secret key). Invalid means `401`.
3. **Optionally allowlist** Paystack's three published webhook IPs as defence in depth. The signature stays the primary control.
4. **Store the event first.** Insert a `WebhookEvent` with a unique `dedupeKey` (event name plus `data.id`, or a hash of the raw body). If it already exists and is `PROCESSED`, return `200` immediately.
5. **Dispatch by event name.** `charge.success` calls `settlePayment(data.reference)`; `refund.*` events update refunds; anything else is marked `IGNORED`.
6. **Acknowledge correctly.** Return `200` once the event is processed or deliberately quarantined (amount mismatch, unknown reference, so retrying won't help). Return `5xx` only for transient failures, so Paystack retries (in live mode every 3 minutes for the first 4 tries, then hourly for up to 72 hours).
7. **Expect duplicates.** Paystack's own docs note that resending events isn't idempotent, so every handler must tolerate repeats.
8. **Reconcile.** A job re-verifies `INITIATED` payments older than a few minutes, and the admin dashboard offers re-verify and webhook replay. The confirm page also polls `GET /payments/verify` briefly, because bank transfer and USSD payments can complete after the customer returns.

### Scenarios and protections

| Scenario | Protection | Outcome |
|---|---|---|
| Two customers buy the last unit at the same moment | Guarded conditional `UPDATE` plus CHECK constraint | One reservation succeeds; the other gets `409 OUT_OF_STOCK` before paying |
| Customer double-clicks Pay or the request is retried | `Idempotency-Key` with unique (`customerId`, `idempotencyKey`); one open payment attempt per order | One order, one stock hold, the same checkout link |
| Retried `initialize` call after a timeout | The same `reference` is reused; Paystack references must be unique per transaction | No second transaction is created |
| Same webhook delivered many times, some in parallel | Unique `dedupeKey`; compare-and-set on `Payment.status` | One settlement, stock committed once, one set of notifications |
| Webhook and browser callback race | Both call `settlePayment` | Whichever claims first settles; the other is a no-op |
| Webhook arrives first, or the customer never returns (transfer, USSD) | Webhook is the source of truth | Order is paid; the confirm page just displays the result |
| Forged or tampered webhook, or a replay of an old one | Signature plus timestamp window | `401`, nothing processed |
| Amount or currency differs from our record | Check against Verify API and the stored amount | Payment `FLAGGED`, no value given, admin alerted |
| Customer pays after the hold expired | Re-reserve inside the settlement transaction | `PAID` if stock exists, otherwise automatic refund |
| Customer pays twice for one order (two tabs) | Order already `PAID`; refund keyed by `idempotencyKey` | Second payment refunded once, automatically |
| Paystack or the database is down during a webhook | `5xx` response, reconciliation job | Paystack retries; stuck payments are re-verified |
| Server crashes mid-settlement | Single transaction | Everything rolls back; payment stays `INITIATED`; the retry succeeds |
| Vendor edits price or stock during checkout | Price snapshot on `OrderItem`; stock already reserved | The customer pays what they were shown |
| Customer cancels after paying | State machine, stock release, refund | `REFUND_PENDING`, then `REFUNDED` |

### Acceptance tests (definition of done)

- [ ] 50 parallel checkouts for a variant with 5 units create exactly 5 orders; the rest receive `OUT_OF_STOCK`; counters never go negative and always reconcile.
- [ ] Posting the same signed `charge.success` payload 10 times, sequentially and in parallel, yields one `SUCCESS` payment, one `PAID` order, one stock commit and one set of notifications.
- [ ] A callback and a webhook racing each other settle exactly once.
- [ ] A bad signature, a stale timestamp and a tampered body are each rejected with `401`.
- [ ] An amount or currency mismatch flags the payment and gives no value.
- [ ] A payment after hold expiry re-reserves when stock exists and refunds when it doesn't.
- [ ] A second successful payment for an already paid order is refunded automatically, once.
- [ ] Killing the process between claiming a payment and committing leaves no partial state.
- [ ] Setting stock below zero directly in SQL is rejected by the CHECK constraint.
- [ ] Split shares plus the platform commission always equal the order total.
- [ ] Playwright covers the happy path with Paystack test cards, including a replayed webhook.

---

## Marketplace flows

- **Vendor onboarding.** Sign up, apply with store details, admin approves, vendor adds payout bank details (verified through Paystack), a subaccount is created, then products can be published.
- **Catalogue and search.** Full-text search with `tsvector` and a GIN index, plus filters (category with its children, price range, rating, in stock, vendor) and sorting. Results use keyset pagination. Product pages are server-rendered with metadata and `Product` structured data, and are revalidated when a vendor edits them.
- **Cart and checkout.** The cart holds variant IDs and quantities only, never prices. Guests keep a local cart that merges at sign-in. Checkout collects a Nigerian address (state dropdown, +234 phone), computes a delivery fee per vendor from their zones, shows a per-vendor summary and then hands off to Paystack.
- **Fulfilment, tracking and notifications.** Vendors move each order through the fulfilment states and may add a courier and tracking code. Each step adds a timeline event and queues an in-app and email notification through the outbox (SMS optional). Customers watch one timeline per vendor.
- **Reviews and ratings.** Allowed only after an item is `DELIVERED`, one review per purchased item. Product rating aggregates update in the same transaction, and admins can hide abusive reviews.

---

## Admin dashboard

- **Access:** `/admin`, guarded by role in the proxy (optimistic) and in every service call (authoritative).
- **Vendors:** review applications, approve, suspend, override commission.
- **Customers and orders:** search accounts, suspend, inspect orders and shipment timelines.
- **Transactions:** payments, refunds, flagged payments, re-verify, and a webhook log with replay.
- **Catalogue and moderation:** manage categories; hide or restore reviews.
- **Reports and settings:** gross sales, orders, top vendors and low-stock trends; commission rate and stock-hold time.
- **Audit:** every admin action and every payment state change is written to `AuditLog`.

---

## Security and privacy

- **Payments:** the Paystack secret key and webhook signing secret live only in server environment variables and are never logged. Card data never touches our servers because checkout is hosted by Paystack.
- **Webhooks:** signature and timestamp verification on the raw body, constant-time comparison, optional IP allowlist, idempotent processing.
- **Authorisation:** enforced in the service layer (not database RLS). Every query is scoped by the session's user, vendor or role, and ownership is checked to prevent access to other people's orders or stores.
- **Authentication:** Argon2id or bcrypt password hashing, email verification, rate-limited sign-in, and a database check of role and account status on sensitive actions because JWT sessions can't be revoked instantly.
- **Money correctness:** integer kobo, server-computed totals, price snapshots on order items.
- **Input and uploads:** Zod validation everywhere; Cloudinary uploads use server-signed parameters with format and size limits.
- **Abuse controls:** rate limits on sign-in, checkout, reviews and uploads; quantity limits per order; admin approval of vendors.
- **Headers:** CSP, `X-Content-Type-Options` and `Referrer-Policy` in `next.config.ts`.
- **Privacy:** collect the minimum personal data (names, phone numbers and addresses are personal data), keep only the last four digits of vendor account numbers, and review the Nigeria Data Protection Act (NDPA) 2023 requirements before a public launch.
- **Demo safety:** the public demo uses Paystack test keys and shows a visible "Test mode" banner.

---

## Roadmap

| Phase | Focus | Done when |
|---|---|---|
| 0. Foundations | Repo, Next.js and TypeScript, PostgreSQL with Prisma 7, Auth.js, CI, first Vercel deploy | A signed-in page runs on Vercel through CI |
| 1. Catalogue | Vendor application and approval, stores, products and variants, Cloudinary uploads, categories, search and filters, product pages | A vendor lists a product and a visitor finds it by search |
| 2. Cart and orders | Cart, addresses, delivery fees, order creation with stock reservation, hold expiry | Parallel checkouts for the last unit reserve it exactly once |
| 3. Payments | Paystack initialize, verify, signed webhook, settlement, refunds, splits, reconciliation, concurrency tests | Every [acceptance test](#acceptance-tests-definition-of-done) passes |
| 4. Fulfilment | Vendor order queue, status transitions, shipment timeline, notifications, low-stock alerts | A status change updates the customer's timeline and sends a notification |
| 5. Reviews, admin and polish | Reviews and ratings, admin dashboard and webhook log, seed data, accessibility and performance pass, docs, visuals | Public demo and documented repository are ready to share |

Phase 3 is the portfolio centrepiece, so protect time for it.

**Future ideas:** hold-until-delivered payouts (ledger plus Paystack Transfers), pay on delivery, returns and disputes, logistics-API tracking, discount codes, vendor replies to reviews, SMS notifications, moving auth to Better Auth.

---

## Getting started

**Prerequisites:** Node.js (current LTS), pnpm, Docker (for local PostgreSQL), a Paystack account (test keys), a Cloudinary account, a tunnel tool such as ngrok or cloudflared for webhooks, and optionally a Resend account.

```bash
git clone https://github.com/your-username/naija-market.git
cd naija-market
pnpm install
cp .env.example .env.local        # fill in the values below
docker compose up -d db           # local PostgreSQL
pnpm db:migrate                   # apply migrations (including the hand-written SQL)
pnpm db:seed                      # vendors, categories, sample products, demo accounts
pnpm dev                          # http://localhost:3000
```

**Prisma notes**

- Pin Prisma 7 (`prisma@7` and `@prisma/client@7`). `@latest` on npm now points at Prisma 8, which was still a release candidate when this plan was written.
- Prisma 7 needs a driver adapter (`@prisma/adapter-pg`), reads the connection string from `prisma.config.ts` rather than `schema.prisma`, and generates the client into an explicit `output` folder.
- Prisma Accelerate was retired on 1 December 2026. Use your provider's pooled connection string at runtime and the direct connection for migrations.

**Environment variables (`.env.example`)**

```bash
# Database
DATABASE_URL=                       # pooled connection (runtime)
DIRECT_URL=                         # direct connection (migrations)

# Auth.js
AUTH_SECRET=                        # generate with: openssl rand -base64 32
AUTH_GOOGLE_ID=
AUTH_GOOGLE_SECRET=

# Paystack (test keys for development and the public demo)
PAYSTACK_SECRET_KEY=
PAYSTACK_WEBHOOK_SECRET=            # whsec_... from Developers > API configuration
PAYOUT_MODE=split                   # split or ledger

# Cloudinary
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=

# Email (optional)
RESEND_API_KEY=
EMAIL_FROM=

# App
NEXT_PUBLIC_APP_URL=http://localhost:3000
RESERVATION_TTL_MINUTES=30          # how long unpaid orders hold stock
PLATFORM_COMMISSION_BPS=1000        # basis points; 1000 = 10%
CRON_SECRET=                        # protects /api/v1/internal/jobs/*
SEED_PASSWORD=                      # password for the seeded demo accounts
```

**Testing webhooks locally**

1. Start a tunnel to port 3000 and copy its HTTPS URL.
2. In the Paystack Dashboard (test mode), under **Developers > API configuration**, save `https://<tunnel>/api/v1/payments/webhook` as the test webhook URL and generate a webhook signing secret. Put it in `PAYSTACK_WEBHOOK_SECRET`.
3. Pay with Paystack's test card details from their docs and watch the event arrive in **Admin > Webhooks**.
4. Tunnel URLs change on restart, so update the test webhook URL when that happens.

**Scripts**

| Command | What it does |
|---|---|
| `pnpm dev` | Start the development server |
| `pnpm build` and `pnpm start` | Production build and server |
| `pnpm lint` and `pnpm typecheck` | Static checks |
| `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | Unit tests, real-PostgreSQL integration tests, Playwright end-to-end tests |
| `pnpm db:migrate` and `pnpm db:deploy` | `prisma migrate dev` locally and `prisma migrate deploy` in CI or production |
| `pnpm db:seed` and `pnpm db:studio` | Seed demo data; open Prisma Studio |

---

## Testing

| Level | Tools | What it proves |
|---|---|---|
| Unit | Vitest | Money maths and split totals, state-machine transitions, signature verification, price snapshots |
| Integration | Vitest and a real PostgreSQL container | Concurrent reservations, webhook replay and races, late-payment and duplicate-payment paths, CHECK and unique constraints. Concurrency semantics can't be mocked, so these use the real database and Paystack is faked |
| End to end | Playwright | Browse, add to cart, pay with test cards, vendor fulfils, customer tracks, review; a replayed webhook changes nothing |
| Quality gates | GitHub Actions | Lint, typecheck, unit and integration tests on every pull request; Lighthouse on preview deployments |

A test helper signs payloads exactly like Paystack (`Paystack-Signature` with a timestamp and `whsec_` secret) so webhook tests exercise the real verification code.

---

## Deployment

1. **Database:** create a managed PostgreSQL (Neon, Supabase or similar) in a region near your Vercel functions. Keep a pooled connection string for runtime and a direct one for migrations. Run `pnpm db:deploy` from CI before promoting a release.
2. **Vercel:** import the GitHub repository, add the environment variables (secrets stay server-only), set `CRON_SECRET` and add the job schedules in `vercel.json`.
3. **Paystack:** set the webhook URL to `https://<your-domain>/api/v1/payments/webhook` and generate a webhook signing secret for each mode. Use test keys for the demo.
4. **Cloudinary:** create an upload preset restricted to images with a maximum file size.
5. **Seed and smoke test:** seed the demo database, then place an order with a Paystack test card and confirm the webhook, stock and tracking all update.
6. **Know the limits:** Vercel's Hobby plan is for non-commercial use and runs cron jobs at most once a day, so the stock-hold sweeper uses lazy release plus a daily job, or an external scheduler. A real store taking live payments is commercial use and needs a paid plan and a verified Paystack business account.

---

## Case study and visuals

- **Live demo:** deploy on Vercel with sample products, vendors and demo accounts (Paystack test mode), and link it at the top of this README.
- **Source code:** publish this repository with the Prisma schema, migrations, `docs/payments.md` and the setup instructions above.

| Visual | What it shows | File |
|---|---|---|
| Marketplace homepage | Featured products, categories, search | `docs/screenshots/home.png` |
| Product details | Variants, price, stock, vendor, reviews | `docs/screenshots/product.png` |
| Checkout | Address, per-vendor delivery fees, Paystack payment | `docs/screenshots/checkout.png` |
| Vendor dashboard | Orders queue, stock levels, sales summary | `docs/screenshots/vendor-dashboard.png` |
| Order tracking (GIF) | See storyboard below | `docs/screenshots/order-tracking.gif` |
| Payment safety (optional GIF) | Webhook replayed several times, one order and one stock change | `docs/screenshots/webhook-replay.gif` |

**Order tracking GIF storyboard:** (1) place an order from two vendors and pay with a test card; (2) the order shows *Paid* with one timeline per vendor; (3) in the vendor dashboard, move one vendor's order to *Packed*, *Shipped*, *Out for delivery*, *Delivered*; (4) the customer's timeline and notification bell update after each step.

**Payment safety GIF storyboard:** (1) buy the last unit of a product; (2) in the admin webhook log, replay the `charge.success` event several times; (3) show a single order, a single stock decrement and the replays marked as duplicates.

<!-- Add images here once captured:
![Marketplace homepage](docs/screenshots/home.png)
![Product details](docs/screenshots/product.png)
![Checkout](docs/screenshots/checkout.png)
![Vendor dashboard](docs/screenshots/vendor-dashboard.png)
![Order tracking](docs/screenshots/order-tracking.gif)
-->

**What this project demonstrates**

- Transactional integrity: stock reservations, atomic conditional updates and database constraints.
- A secure payment integration: signed webhooks, server-side verification, idempotency, refunds and reconciliation.
- Multi-vendor domain modelling: orders split per vendor, commissions and payment splits.
- Role-based access control across customers, vendors and admins.
- Production habits: transactional outbox, scheduled jobs, audit logs and concurrency tests.

---

## Contributing and license

Contributions are welcome. Open an issue to discuss a change, branch from `main`, and make sure `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:integration` pass before opening a pull request.

Released under the [MIT License](LICENSE). Built by [Your Name](https://github.com/your-username).
