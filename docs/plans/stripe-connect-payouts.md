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
- Stripe handles creator KYC/identity, bank collection, and 1099 tax reporting
  via **Express** connected accounts — we never store creator bank details.

## 2. Money flow (the non-negotiable shape)
Money cannot move brand-bank → creator-bank directly; it transits our platform
balance:

```
brand bank --(ACH debit via Financial Connections)--> RippleUGC Stripe balance
           --(transfers.create)--> creator Express account
           --(auto payout)--> creator bank
```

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

## 4. Data model (Prisma, additive)
- `ConnectedPayoutAccount` (per creator/user): `userId`, `stripeAccountId`,
  `payoutsEnabled`, `transfersActive`, `detailsSubmitted`, `country`,
  `disabledReason`, timestamps. Unique on `userId`.
- `BrandFundingSource` (per brand org): `brandId`, `stripeCustomerId`,
  `stripePaymentMethodId` (us_bank_account), `bankLast4`, `mandateAcceptedAt`,
  `status`, timestamps.
- `PayoutTransfer` (per creator per cycle): `payCycleId`, `userId`,
  `stripeTransferId?`, `stripePaymentIntentId?` (the brand-funding charge),
  `amountCents`, `status` (PENDING|FUNDING|FUNDED|PAID|FAILED|REVERSED),
  `idempotencyKey` (unique), `failureReason`, timestamps. Drives reconciliation
  + the roster UI.
- Extend `Stripe event-policy` to handle `account.updated`,
  `payment_intent.succeeded/payment_failed`, `transfer.created/reversed`,
  `charge.dispute.created`.

## 5. closePayCycle integration (the trigger)
`closePayCycle` (lib/pay-cycle-service.ts:340) already computes who is owed
what. After close, for each creator entry:
1. Skip creators without an active `ConnectedPayoutAccount` (surface "creator
   must connect payouts" in the roster).
2. Create/record a `PayoutTransfer` (status PENDING, idempotencyKey =
   `${payCycleId}:${userId}`).
3. Fund: one ACH `PaymentIntent` debit of the brand for the cycle total
   (status FUNDING). On `payment_intent.succeeded` → mark FUNDED.
4. On FUNDED, `transfers.create` per creator (status PAID on success). Driven
   by the webhook, NOT inline, so settlement timing is respected.
All money moves run on the worker (idempotent, retry-safe), never in the
request path.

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
- **Phase 0 (USER, parallel):** enable Connect in the Stripe dashboard +
  complete the platform profile (going-live review); decide who absorbs fees;
  approve the ACH-settle-before-transfer model.
- **Phase 1 (this PR — test-mode foundation, flagged OFF):** schema + a typed
  Stripe Connect client (`lib/stripe/connect.ts`) + creator onboarding
  endpoints (create account, account link, status) + the `account.updated`
  webhook handling + `PayoutTransfer` plumbing in a NO-OP/disabled state +
  extensive unit tests. Zero prod impact (flag off).
- **Phase 2:** brand ACH funding (SetupIntent + Financial Connections +
  mandate) + the funding PaymentIntent.
- **Phase 3:** wire transfers into closePayCycle (webhook-driven) + roster UI +
  reconciliation cron. Enable behind the flag in test mode end-to-end.
- **Phase 4:** go live (after Stripe activation + real-money test).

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

## 10. Open decisions for the owner
1. Fee absorption (platform-fee vs net-from-creator).
2. New-brand funding: ACH-settle-wait (default, safe) vs card prefund vs
   reserve for instant.
3. Minimum payout threshold + payout schedule (immediate on cycle close vs
   batched).
