# Stripe Connect payouts for pay cycles — implementation plan

Owner ask: brands connect a bank account and RippleUGC pays out the campaign
pay cycles to creators. Replace the greyed-out Wise/PayPal rails
(`PAYOUT_INTEGRATIONS_ENABLED = false`) with **Stripe Connect**, reusing the
existing Stripe integration (`lib/stripe.ts`, billing webhooks).

## 1. Why Stripe Connect (vs Wise/PayPal)
- Already on Stripe for subscriptions + the portfolio $50 checkout; the webhook
  layer already understands `payout.paid`/`payout.failed`
  (`lib/stripe/event-policy.ts`). One payments vendor, not three
  (minimize-tech-stack rule).
- Stripe handles creator KYC/identity and bank collection via **Express**
  connected accounts — we never store creator bank details.
- ⚠️ **CORRECTED 2026-07-25.** This bullet previously also claimed *"and 1099
  tax reporting via Express"*. **That is wrong**, and the error is load-bearing:
  it is the most likely reason no tax-collection or filing code was ever
  written (a repo-wide search for `1099-NEC`/`1099-K`/`W-8BEN`/`1042-S`/
  backup-withholding returns **nothing**). Per Stripe's own docs
  (https://docs.stripe.com/connect/tax-reporting), Stripe issues 1099-Ks only
  where **Stripe** controls pricing or the connected account pays Stripe
  directly; **where the platform controls pricing, the platform is responsible
  for filing.** Ripple controls pricing and takes a fee off the top
  (`lib/escrow/deposits.ts:142-159`), so the filing obligation is Ripple's.
  Stripe *facilitates* e-filing and delivery as a paid service; it does not
  assume the obligation. See `docs/plans/payer-of-record-2026-07.md`.

> **Hardened 2026-06-14 after a Codex payments review** — the data model and
> state machine below are the review's required shape (separate charges &
> transfers, a funding batch, an event ledger, split funding/transfer/payout
> states, an immutable close snapshot). The earlier draft conflated states and
> had double-debit / premature-payout holes; do NOT regress to it.

## 2. Money flow — "separate charges and transfers"
The Stripe Connect charge type is **separate charges and transfers** (one brand
debit to the platform balance, then N per-creator transfers). Money cannot move
brand-bank → creator-bank directly; it transits our platform balance:

```
brand bank --(ACH debit → platform balance)--> RippleUGC Stripe balance
           --(transfers.create per creator)--> creator Express account balance
           --(Stripe payout)--> creator bank
```

**Merchant of record = the platform** (no `on_behalf_of`): the platform balance
bears Stripe fees, refunds, disputes, and ACH returns, and the platform is the
named party on the ACH mandate + statement descriptor. This is a deliberate
Phase-0 decision (vs connected-account MoR) — confirm before any money code.

Three distinct lifecycles, never collapsed into one status:
1. **Funding** (brand debit): a `PayCycleFunding` batch row.
2. **Transfer** (platform → creator account): a `PayoutTransfer` row.
3. **Payout** (creator account → creator bank): tracked from connected-account
   `payout.*` events — a transfer succeeding does NOT mean the creator was paid
   to their bank.

- **Creators** = Express connected accounts (`accounts.create type=express`,
  `capabilities[transfers][requested]=true`). Onboard via **Account Links**
  (hosted; single-use; served in-app, never emailed). Ready to pay when
  `payouts_enabled=true` AND `capabilities.transfers==="active"`.
- **Brands fund** via **ACH Direct Debit**: a `SetupIntent` +
  `us_bank_account` (off_session) collected through **Financial Connections**
  (instant verification), a signed mandate, then a `PaymentIntent` debits the
  brand for the cycle total.
- **We transfer** to each creator's connected account with
  `transfers.create(amount, currency, destination, transfer_group, metadata)`.

## 3. Hard constraints (drive the design)
- **ACH settles T+2 to T+4 business days** and can be **returned up to 60 days**
  (personal accounts; 2 business days for business accounts). So we must NOT
  pay creators from un-settled brand funds. Options, simplest first:
  1. **v1: prefund / pay-after-settle.** Don't transfer to creators until the
     brand's funding PaymentIntent has `status=succeeded` AND funds are
     available (or require card prefund for new brands). Removes most
     clawback engineering.
  2. Later: reserves + risk scoring for instant transfers.
- **Idempotency everywhere** (Stripe `Idempotency-Key` on create calls;
  `transfer_group`/metadata keyed on `payCycleId`+`creatorId` so a retry can't
  double-pay).
- **Platform liability**: Connect ToS, disputes, negative balances. Stripe
  handles KYC/AML, but we own refunds/dispute handling.

## 4. Data model (Prisma, additive) — the FULL money-movement model
Build ALL of this in Phase 1 even though the actions are no-op behind the flag
(Codex: deferring it forces risky migrations once real-money code lands).

- **`ConnectedPayoutAccount`** (per creator): `userId` (unique),
  `stripeAccountId` (unique), `country`, `payoutsEnabled`, `transfersActive`,
  `detailsSubmitted`, `disabledReason`, `requirementsCurrentlyDue String[]`,
  `requirementsPastDue String[]`, `externalAccountLast4`, `payoutScheduleJson`,
  `status` (NOT_STARTED|PENDING|RESTRICTED|READY|DISABLED),
  `lastSyncedEventAt`, timestamps. Enough to EXPLAIN why a creator is blocked
  and to recover from `account.updated`/`payout.failed`.
- **`BrandFundingSource`** (per brand): `brandId` (unique), `stripeCustomerId`,
  `stripePaymentMethodId` (us_bank_account), `bankLast4`, `accountHolderType`,
  `stripeMandateId`, `mandateVersion`, `mandateAcceptedAt`, `mandateAcceptedIp`,
  `status` (PENDING|VERIFYING|ACTIVE|FAILED|DISABLED), timestamps. Stores the
  mandate ID + proof-of-authorization, not just a boolean.
- **`PayCycleFunding`** (ONE per cycle — the missing batch record):
  `payCycleId` (unique — prevents double-debit), `brandId`, `totalAmountCents`,
  `stripePaymentIntentId?` (unique), `idempotencyKey` (unique), `status`
  (PENDING|PAYMENT_PROCESSING|PAYMENT_SUCCEEDED|FUNDS_AVAILABLE|FAILED|
  DISPUTED|REFUNDED), `availableAt?`, timestamps. **PAYMENT_SUCCEEDED is NOT
  FUNDS_AVAILABLE** — for ACH, only advance to FUNDS_AVAILABLE after the
  balance transaction is `available` (a reconciliation check), and only then
  may transfers run.
- **`PayoutTransfer`** (per creator per cycle): `payCycleFundingId`,
  `payCycleId`, `userId`, `amountCents`, `idempotencyKey` (unique),
  `stripeTransferId?` (unique), `transferStatus`
  (PENDING|TRANSFERRED|FAILED|REVERSED), `payoutStatus`
  (UNKNOWN|IN_TRANSIT|PAID|FAILED) driven by connected-account `payout.*`,
  `failureReason`, timestamps. **TRANSFERRED ≠ paid to bank** — the creator-
  facing "paid" only when `payoutStatus=PAID`.
- **`StripeEventLedger`** (dedupe + out-of-order recovery): `stripeEventId`
  (unique), `type`, `processedAt`, `payloadJson`. Every webhook checks-and-
  inserts here FIRST (replay-safe); a reconciliation job resolves events that
  arrived before their row by Stripe object id / `transfer_group` / metadata
  `payCycleId`.
- **Immutable close snapshot**: `PayCycleEntry`/obligation amounts are FROZEN at
  `closePayCycle`; no recomputation once funding starts (Codex: else a re-close
  with changed amounts conflicts with the idempotency key). Adjustments → an
  explicit new cycle, never a mutate.
- Extend `lib/stripe/event-policy.ts` for `account.updated`,
  `payment_intent.succeeded/payment_failed`, `charge.dispute.created`,
  `transfer.created/reversed/failed`, and connected-account `payout.paid/failed`
  — all gated + livemode-checked + deduped via the ledger.

## 5. closePayCycle integration (the trigger)
`closePayCycle` (lib/pay-cycle-service.ts:340) already computes who is owed
what. On close (in one transaction, obligations FROZEN):
1. Create ONE `PayCycleFunding` (unique `payCycleId` → a re-close can't create a
   second batch / double-debit) + one `PayoutTransfer` per eligible creator
   (PENDING, `idempotencyKey=payout:${cycle}:${user}`). Creators without a READY
   `ConnectedPayoutAccount` are recorded but not transferred (roster shows
   "creator must connect payouts").
Then, all on the worker, idempotent + retry-safe, NEVER in the request path,
with **atomic `updateMany WHERE status=<prev>` guards before every Stripe call**
so a webhook replay or concurrent worker can't double-fire:
2. **Fund**: one ACH `PaymentIntent` debit of the brand (Idempotency-Key =
   `funding:${cycle}`). `payment_intent.succeeded` → PAYMENT_SUCCEEDED.
3. **Wait for funds**: a reconciliation check advances PAYMENT_SUCCEEDED →
   FUNDS_AVAILABLE only when the charge's balance transaction is `available`
   (ACH `succeeded` ≠ safe; 60-day return window).
4. **Transfer**: only from FUNDS_AVAILABLE, `transfers.create` per creator
   (Idempotency-Key = the row's key; `stripeTransferId` stored immediately) →
   transferStatus TRANSFERRED. This is NOT "paid".
5. **Payout**: connected-account `payout.paid/failed` events advance
   payoutStatus → only then is the creator "paid to bank".
Every webhook is deduped through `StripeEventLedger` (insert event id first) and
resolves its row by Stripe object id / `transfer_group` / metadata.

## 6. UI
- **Creator**: a "Connect payouts" card (Account Link onboarding → status
  badge: not started / pending verification / ready). Reuses the existing
  settings surfaces.
- **Brand**: replace the greyed Wise/PayPal `PaymentIntegrationsCard` with a
  "Connect bank (ACH)" flow (Financial Connections) + mandate acceptance; show
  funding-source status. Payments roster shows per-creator payout status
  (pending / funded / paid / needs-onboarding).
- Gate everything behind `STRIPE_CONNECT_ENABLED` (default false).

## 7. Phasing
- **Phase 0 (USER — exit criteria before ANY money code):** enable Connect in
  the Stripe dashboard + complete the platform profile (going-live review);
  AND decide: merchant-of-record (platform, no `on_behalf_of`), fee absorption,
  the ACH return-window **reserve/hold policy**, the brand-dispute + creator-
  clawback workflow, and creator-facing payout SLA language.
- **Phase 1a (SHIPPED — this PR, flag OFF, no schema):** the typed Connect
  client `lib/stripe/connect.ts` (Express account create, account link, status
  derivation, idempotency-keyed transfers) + the `STRIPE_CONNECT_ENABLED` gate
  + 13 unit tests. Zero schema, zero runtime impact. A safe foundation that
  carries no deploy/migration risk.
- **Phase 1b (NEXT — with the owner, needs migration review):** the FULL §4
  data model + migration (built/tested against a real DB), creator onboarding
  endpoints (flag-gated → 404 when off), and the webhook handling. **Webhook
  safety (Codex):** strict event scoping, `livemode` checks, signature
  verification, dedupe via `StripeEventLedger`, and NO live Connect account
  creation while the flag is off. Build the full state model even though
  actions are no-op.
- **Phase 2:** brand ACH funding (SetupIntent + Financial Connections + signed
  mandate w/ stored mandate id + evidence) + the funding PaymentIntent +
  PAYMENT_SUCCEEDED → FUNDS_AVAILABLE reconciliation.
- **Phase 3:** wire transfers into closePayCycle (atomic, webhook-driven) +
  roster UI (funding pending / transfer complete / bank payout pending / paid)
  + reconciliation cron. End-to-end in Stripe test mode behind the flag.
- **Phase 4:** go live (after Stripe activation + a real-money test + the
  Phase-0 decisions).

## 8. Fees / margins
- Express: ~$2/mo per actively-paid account + payout fees; ACH debit ~0.8%
  capped ~$5; transfers small per-transfer fee. Decide: platform fee on top vs
  net from creator. Confirm exact current numbers at build time
  (stripe.com/pricing/connect).

## 9. Testing
- Unit: the Connect client (mocked Stripe), onboarding state machine
  (account.updated → ready), closePayCycle → PayoutTransfer creation
  (idempotency: re-close never double-creates), webhook handlers (funded →
  transfer, reversed → mark REVERSED), the settle-before-transfer guard.
- Stripe test mode: connected-account onboarding, ACH test bank numbers
  (000123456789 success / 000222222227 insufficient / 000555555559 dispute),
  transfer flow end-to-end.
- Never a live transfer in tests; all mocked or test-mode.

## 10. Open decisions for the owner (Phase-0 exit criteria)
1. **Merchant of record**: platform (no `on_behalf_of`, recommended) vs
   connected-account — sets statement descriptor, refund/dispute/tax ownership.
2. **Fee absorption**: platform-fee on top vs net-from-creator.
3. **New-brand funding**: ACH-settle-wait (default, safe) vs card prefund (lower
   latency, card-dispute exposure) vs reserve-for-instant.
4. **Reserve / hold policy** for the ACH 60-day return window + first-cycle
   payout holds for new brands (negative-balance protection).
5. **Dispute / clawback workflow**: brand ACH disputes after creators are paid;
   creator recovery terms; account suspension.
6. **Creator payout SLA language**: funding pending → transfer complete → bank
   payout pending → paid to bank → failed.
7. **Minimum payout threshold** + schedule (on cycle close vs batched).
