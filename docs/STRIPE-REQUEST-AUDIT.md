# Stripe request audit — every outbound call and every webhook handler

Owner, 2026-09-06, verbatim: *"make sure that all the stripe requests work"*.

**Method and limits.** Read-only, from the code. **No Stripe API call of any
kind was made** — not a read, not in test mode. `.env.local` on this machine
pairs a LOCAL database with **LIVE** Stripe keys, so any request was out of
scope. Production env-var presence was checked with `vercel env ls production`
against `eason-jiangs-projects/ripple-ugc` — **names only, no values pulled**
(`vercel env pull` returns the literal `[SENSITIVE]` placeholder and would have
faked conclusions). No secret appears in this document.

Anything that could not be measured is written **not seen** rather than
inferred. In particular: *whether the price ids sitting in these env vars still
match live Stripe objects is not seen and cannot be settled from the code.*

Base: `acda153fc2721d31225781414c402ed592ba3030`.

---

## 0. The findings that can lose money, worst first

### #1 — CRITICAL. A subscription is granted without ever reading `payment_status`

`app/api/stripe/webhook/route.ts:897-902`, and the identical block at `:931-936`.

A `mode: "subscription"` session completes → the handler calls
`stripe.subscriptions.retrieve(session.subscription)` → `activatePro(...)`
unconditionally. `activatePro` (`:197`) writes `plan`, `stripePriceId`,
`trialDecisionMade: true` **and** calls `grantCreditsOnPlanActivation` (`:294`),
a real credit grant that is spendable on editor payouts.

Neither `session.payment_status === "paid"` nor `subscription.status` is checked
on this path. **Every sibling handler does check**: `customer.subscription.created`
gates on `active|trialing` (`:952-958`), `invoice.paid` gates on the same
(`:1003-1015`), and the credit-top-up lane refuses on
`payment_status !== "paid"`. The plan lane is the only one without the gate.

Failure sequence: a payment method that completes the session before settlement
(bank redirect / async — precisely the case the `async_payment_succeeded`
handler at `:912` exists for) grants the tier **and a month of credits** before
the money lands. `checkout.session.async_payment_failed` is **not handled at
all**, so nothing ever revokes it.

Class: **deliver without taking money.**

### #2 — HIGH. Every `STRIPE_UNMAPPED_PRICE_ID` branch returns *before* the plan write

Three branches raise that alert, and all three abandon the plan write after the
invoice has been paid:

| Branch | Line | What is skipped |
|---|---|---|
| `activatePro` | `app/api/stripe/webhook/route.ts:226-236` | `User.plan` untouched; reached from `checkout.session.completed`, `async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated` and `invoice.paid` — i.e. **every renewal** |
| `syncPlanFromStripe`, active sub | `lib/plan.ts:757-767` | returns `{ success: true }`, so `/api/user/plan` reports the stale DB plan |
| `syncPlanFromStripe`, trialing sub | `lib/plan.ts:850-860` | same |

Because the second and third return **success**, the daily backstop that exists
to heal a missed webhook cannot heal this one.

The mapping is entirely env-driven (`lib/stripe.ts:107-122`, `176-178`).
**`STRIPE_PRICE_LEGACY_LITE` is NOT set on production** while `_PRO` and `_MAX`
are. The moment a Lite price is rotated in the dashboard, every existing Lite
renewal charges successfully and lands here: customer billed, plan silently
unchanged, and later possibly dropped to FREE by a `subscription.deleted`.

Class: **take money, deliver nothing.**

### #3 — HIGH. Three credit-top-up refusal paths capture the charge and never credit

`lib/stripe/credit-topup.ts`: `BAD_METADATA` (`~:245-270`), `PRICE_MISMATCH`
(`~:310-335`, the `packPriceLosesMoney` floor from `lib/credits/pack-floor.ts`),
`CANNOT_HOLD_CREDITS` (`~:390-415`).

All three: money already captured → CRITICAL alert + a `CREDIT_TOPUP_UNCREDITED`
notification to the buyer → `credited: false` → webhook 200s. **No refund is
ever issued**: `refunds.create` appears nowhere in the repo except the tombstone
at `webhook/route.ts:86`. The stance is deliberate (alert first, human refunds),
but the buyer notification is fire-and-forget (`.catch(() => undefined)`,
`~:170`), so a notification failure leaves a silently-uncredited paid charge.

Compounding it: `app/api/credits/topup/route.ts` does **not** call
`resolveCreditHoldability` or `packPriceLosesMoney` before minting the session
(the file's own `ponytail:` note at `~:380` says so). Prevention exists only at
the webhook, i.e. **after** the charge.

Class: **take money, deliver nothing.**

### #4 — MEDIUM-HIGH. `STRIPE_V2_LOYALTY_COUPON_ID` is not set on production

`lib/billing/v2-loyalty.ts:107-111` returns `null` when unset, and the module
states that unset means "the offer is off, everywhere and silently". Both
purchase paths — `app/api/stripe/checkout/route.ts:197` and
`lib/stripe/live-plan-change.ts:~199` — then attach no discount.

Whether `/pricing/decide` is currently advertising 30% off that production
cannot deliver: **not seen.** The module claims display and purchase both funnel
through `v2LoyaltyOffer`, which would make the live effect "invisible offer"
rather than "advertised and not honoured" — but that was not verified against
the live site.

### #5 — MEDIUM. A refunded credit pack degrades into a *plan*-refund alert when one read fails

`app/api/stripe/webhook/route.ts:511-525`. `checkout.sessions.list({payment_intent})`
fails → `console.error` + `return false`, **no `recordAlert`** → the reversal is
reported unmatched → `alertPlatformChargeReversal` (`:659-672`) files
`STRIPE_PLAN_CHARGE_REVERSED`, "review whether paid access should be revoked".

Acting on that alert revokes paid access the customer is still entitled to,
while the refunded pack's credits stay spendable. The comment at `:513` calls
this "FAIL OPEN, LOUDLY" — it is fail-open, but it is only loud in a console.

### #6 — MEDIUM. Referral commission is swallowed inside `invoice.paid`

`app/api/stripe/webhook/route.ts:1017-1029`. The whole conversion block —
`isFirstPaidInvoiceForUser`, the four Stripe reads in `lib/referral/fraud.ts`,
`recordConversion` — is wrapped in `catch { console.error }`. The event then
acks 200 and the ledger row is marked succeeded, so the retry policy can never
re-run it. A transient error at the referred user's **first paid invoice**
permanently loses that referrer's commission; nothing reconciles conversions
afterwards.

Class: **money owed to a third party, silently dropped.**

### #7 — LOW-MEDIUM. Three swallowed Stripe failures

- `lib/stripe/connect-funding.ts:425-428` — `financialConnections.accounts.refresh`
  failure is swallowed and the code proceeds with a **stale** cached balance,
  which then feeds the pre-cycle funds check
  (`components/brand/CycleFundsCheck.tsx`, `app/api/brand/pay-cycles/[id]/funding-preview`).
  A stale-high balance passes a check the live balance would fail.
- `app/api/stripe/portal/route.ts:52` — `.catch(() => create(base))` discards
  the original error entirely; a portal misconfiguration is invisible in logs.
- `lib/stripe/pack-prices.ts:56-61` — documented fail-open, affects only a
  discount badge. Listed for completeness; acceptable.

### #8 — LOW. Escrow disbursement reverts the claim after a *successful* transfer

`lib/escrow/disburse.ts:947-987`. `createTransfer` succeeds → the ledger write
throws → the catch calls `revertClaim` with **no alert**. The money is out the
door with no ledger entry until a retry re-runs. Double-payment is prevented by
the deterministic `transferIdempotencyKey(payCycleId, creatorId)`, so damage is
bounded to a temporarily unbooked payout — but it is counted, not alerted.

### #9 — LOW. `STRIPE_PORTFOLIO_PRICE_ID` is set on production and referenced nowhere

Zero code references (grepped `*.ts` / `*.tsx`). Orphan since the portfolio went
free (`webhook/route.ts:86` tombstone, `lib/portfolio/grant-free.ts`). Harmless
today; a live price id in prod env with no owner is how the next wrong-pack
defect starts.

---

## 1. Env vars: every `STRIPE*` and every price/product/coupon id

Production column is `vercel env ls production`, **names only**.

| Env var | Call sites | Supplies | On production |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | `lib/stripe.ts:7,10`; `app/api/stripe/webhook/route.ts:676`; `lib/escrow/deposits.ts:237`; `lib/referral/stripe-promotion-code.ts:26`; `worker/index.ts:2868,3184` | API key / livemode discriminator | set |
| `STRIPE_WEBHOOK_SECRET` | `app/api/stripe/webhook/route.ts:1128` | platform webhook signing | set |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `app/api/stripe/webhook/route.ts:1129` | Connect webhook signing | set |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `lib/stripe/stripe-browser.ts:101` | browser Stripe.js (ACH connect) | set |
| `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` | `lib/stripe.ts:107,108` → `PLANS.LITE` | Lite price ids | set (23d ago) |
| `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_YEARLY` | `lib/stripe.ts:114,115` → `PLANS.PRO` | Pro price ids | set (66d ago) |
| `STRIPE_PRICE_MAX_MONTHLY` / `_YEARLY` | `lib/stripe.ts:121,122` → `PLANS.MAX` | Max price ids | set (66d ago) |
| `STRIPE_PRICE_LEGACY_PRO` | `lib/stripe.ts:177` | retired Pro price ids (CSV) | set |
| `STRIPE_PRICE_LEGACY_MAX` | `lib/stripe.ts:178` | retired Max price ids (CSV) | set |
| **`STRIPE_PRICE_LEGACY_LITE`** | `lib/stripe.ts:176` | retired Lite price ids (CSV) | ⛔ **NOT SET** — finding #2 |
| **`STRIPE_V2_LOYALTY_COUPON_ID`** | `lib/billing/v2-loyalty.ts:108`, consumed at `app/api/stripe/checkout/route.ts:197`, `lib/stripe/live-plan-change.ts:~199` | 30%-off-first-month coupon | ⛔ **NOT SET** — finding #4 |
| `STRIPE_CREDIT_TOPUP_PRICE_ID` | `lib/stripe/credit-topup.ts:105`; `lib/credits/packs.ts:384`; `app/api/credits/topup/route.ts:132,230` | Starter pack (100 cr) + default | set (4d ago) |
| `STRIPE_CREDIT_PACK_REFILL_PRICE_ID` | `lib/credits/packs.ts:378`; `app/api/credits/topup/route.ts:132`; `lib/stripe/pack-prices.ts:80` | Refill pack | set |
| `STRIPE_CREDIT_PACK_CREATOR_PRICE_ID` | `lib/credits/packs.ts:390` | Creator pack | set |
| `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID` | `lib/credits/packs.ts:396` | Studio pack | set |
| `STRIPE_CREDIT_PACK_AGENCY_PRICE_ID` | `lib/credits/packs.ts:431` | Agency pack | set |
| `STRIPE_FC_BALANCES_ENABLED` | `lib/feature-flags.ts:104` → `lib/stripe/connect-funding.ts:~415` | FC balance pre-check toggle | set |
| `STRIPE_PORTFOLIO_PRICE_ID` | **none** | dead | set (108d ago) — orphan, finding #9 |
| `PAYMENT_MODE` / `NEXT_PUBLIC_PAYMENT_MODE` | `lib/escrow/treasury.ts:277,309`, `lib/payout/*` | livemode coherence guard | set |
| `STRIPE_CONNECT_ENABLED` | removed — flag now in DB site-settings (`lib/feature-flags.ts:88-89`, `lib/site-settings.ts:245`) | — | n/a by design |
| `STRIPE_WARMUP_PRICE_ID`, `STRIPE_WARMUP_YEARLY_PRICE_ID`, `STRIPE_WARMUP_PRICE_LEGACY`, `STRIPE_ULTRA_PRICE_ID`, `STRIPE_ULTRA_YEARLY_PRICE_ID` | tombstoned, `lib/stripe.ts:180-206` | — | not set (correct) |

Referral coupon / promotion-code ids are **from the database**
(`getReferralProgramSettings().stripeCouponId` / `.stripePromotionCodeId`,
`lib/referral/checkout-discount.ts:70-77`), not env.

**Not seen:** Railway worker env (the worker reads `STRIPE_SECRET_KEY` at
`worker/index.ts:2868,3184`); only Vercel was queryable. Preview/Development env
coverage was not listed.

---

## 2. Every outbound Stripe call

`file:line` — what it does — id source — LOUD or SILENT on failure.

### Client construction

| Site | What | Id source | Failure |
|---|---|---|---|
| `lib/stripe.ts:10` | `new Stripe(...)`, `timeout: 20_000`, `maxNetworkRetries: 1` | `STRIPE_SECRET_KEY` | LOUD — throws `"STRIPE_SECRET_KEY is not set"` (`:7`) |

### Plan purchase and subscription lifecycle

| Site | What | Id source | Failure |
|---|---|---|---|
| `app/api/stripe/checkout/route.ts:213` | `checkout.sessions.create` — subscription checkout | `PLANS[tier][interval]` ← env | LOUD — 502 + `STRIPE_CHECKOUT_FAILED` (`:217-233`); missing price id → 503 + CRITICAL `STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED` (`:160-172`) |
| `lib/stripe/live-plan-change.ts:139` | `subscriptions.retrieve` | none | LOUD — only `resource_missing` → null |
| `lib/stripe/live-plan-change.ts:204` | `subscriptions.update` — in-place tier/interval swap, `create_prorations`, `cancel_at: null`, idempotency key `stripe-checkout-upgrade:<sub>:<item>:<price>:<minute>` | env price id + loyalty coupon | LOUD |
| `lib/stripe-customer.ts:49` | `customers.retrieve` | none | LOUD unless `resource_missing` |
| `lib/stripe-customer.ts:63` | `customers.create`, key `stripe-customer:<userId>:<prev>` | none | LOUD |
| `app/api/stripe/portal/route.ts:50-53` | `billingPortal.sessions.create` ×2 (flow_data, then bare retry) | none | **PARTLY SILENT** — first error swallowed with no log (#7) |
| `lib/plan.ts:~747` | `subscriptions.list({status:"active"})` — plan sync backstop | none | LOUD — caller alerts `PLAN_SYNC_FAILED`, returns DB plan |
| `lib/plan.ts:~838` | `subscriptions.list({status:"trialing"})` | none | LOUD (same) |
| `lib/stripe/reconcile.ts:131` | `subscriptions.retrieve` — daily 05:00 sweep | none | per-user WARN `STRIPE_RECONCILIATION_FETCH_FAILED`, then `continue` |

### Credit packs

| Site | What | Id source | Failure |
|---|---|---|---|
| `app/api/credits/topup/route.ts:266` | `checkout.sessions.create` — one-time pack, `metadata.credits` stamped server-side, no `adjustable_quantity` | `process.env[pack.priceEnvVar]` (`:132`), else `STRIPE_CREDIT_TOPUP_PRICE_ID` | LOUD — 502 + `STRIPE_CHECKOUT_FAILED`; unconfigured → 503 + CRITICAL (`:230-247`) |
| `lib/stripe/pack-prices.ts:52` | `prices.retrieve` — display-only unit_amount for the discount badge | `pack.priceEnvVar` | **SILENT by design** — bare `catch {}` (`:56-61`), pack still sold without a badge |

### Referral

| Site | What | Id source | Failure |
|---|---|---|---|
| `lib/referral/stripe-promotion-code.ts:44` | `promotionCodes.create` | coupon **from DB** | **SILENT** — non-duplicate error logs + `return null` (`:116-122`); checkout silently falls back |
| `lib/referral/stripe-promotion-code.ts:59` | `promotionCodes.list` | DB coupon | SILENT (same wrapper) |
| `lib/referral/fraud.ts:114` | `customers.retrieve` (+ default PM) | none | throws into `invoice.paid`, which swallows it (#6) |
| `lib/referral/fraud.ts:125` | `paymentMethods.list` | none | same |
| `lib/referral/fraud.ts:151` | `invoicePayments.list` | none | same |
| `lib/referral/fraud.ts:164` | `paymentIntents.retrieve` | none | same |
| `lib/referral/withdraw.ts:233` | `transfers.create` — pay a referral commission | amount from DB | LOUD — definite-not-created → FAILED + release; indeterminate → held PROCESSING + ERROR `REFERRAL_WITHDRAWAL_INDETERMINATE_HELD` |
| `worker/referral-withdrawal-reconcile.ts:32` | `transfers.list` by transfer_group | none | LOUD |
| `worker/referral-withdrawal-reconcile.ts:104` | `transfers.retrieve` | none | LOUD |

### Connect — creator accounts and payouts

| Site | What | Failure |
|---|---|---|
| `lib/stripe/connect.ts:175,177` | `accounts.create` — Express, country allowlisted at `:164` | LOUD |
| `lib/stripe/connect.ts:193` | `accountLinks.create` | LOUD |
| `lib/stripe/connect.ts:206` | `accounts.retrieve` | LOUD |
| `lib/stripe/connect.ts:226` | `transfers.create` — platform → creator, deterministic key | LOUD here; callers differ |
| `lib/escrow/disburse.ts:947` | `createTransfer` for an escrow pay cycle | **MIXED** — `:975-987` counts and reverts with no alert (#8) |
| `lib/stripe/connect-payouts-worker.ts:1347` | `paymentIntents.create` — ACH debit of the brand's bank (`confirm`, `off_session`, mandate) | LOUD — classified, indeterminate held + alert |
| `…:1510` | `paymentIntents.retrieve` — confirm a failure is real | LOUD — `.catch(()=>null)` then ERROR + HOLD (fails closed) |
| `…:1561, :1731, :1928` | `charges.retrieve` — charge→PI for refund/dispute matching | LOUD — deliberately unwrapped, 500 → Stripe retries (`:1585`) |
| `…:1593` | `paymentIntents.retrieve` — orphan-funding detection on dispute | LOUD (deliberate) |
| `…:1919` | `balanceTransactions.retrieve` | LOUD |
| `…:2042` | `paymentIntents.search` by `metadata.payCycleId` | tolerant — not-found → null, next pass retries |
| `…:2261` | `paymentIntents.retrieve` (expand latest_charge.balance_transaction) | LOUD |
| `…:2494` | `transfers.list` by transfer_group (≤20 pages) | LOUD — an incomplete scan is explicitly not "no transfer" |
| `…:2801, :3921` | `accounts.retrieve` | LOUD |
| `…:3506` | `balanceTransactions.list` (connected acct) | LOUD |
| `…:3571` | `payouts.retrieve` (stripeAccount) | LOUD — non-terminal → no-op |
| `…:4208` | `payouts.list` (stripeAccount, paginated) | LOUD |

### Connect — brand bank funding source

| Site | What | Failure |
|---|---|---|
| `lib/stripe/connect-funding.ts:77` | `paymentMethods.retrieve` | LOUD |
| `lib/stripe/connect-funding.ts:96` | `customers.create` for a brand | LOUD |
| `lib/stripe/connect-funding.ts:127` | `setupIntents.create` — ACH mandate + Financial Connections | LOUD |
| `lib/stripe/connect-funding.ts:163` | `setupIntents.retrieve` (+ ownership assertions `:172,186`) | LOUD |
| `lib/stripe/connect-funding.ts:212` | `mandates.retrieve` | LOUD |
| `lib/stripe/connect-funding.ts:338` | `paymentMethods.detach` | LOUD except `resource_missing`-class |
| `lib/stripe/connect-funding.ts:422` | `financialConnections.accounts.refresh` | **SILENT** — `catch {}` (`:425-428`), stale snapshot used (#7) |
| `lib/stripe/connect-funding.ts:430` | `financialConnections.accounts.retrieve` | LOUD |

### Escrow and treasury

| Site | What | Failure |
|---|---|---|
| `lib/escrow/deposits.ts:368` | `paymentIntents.create` — card deposit, key `escrow-deposit-pi:<id>` | LOUD — row → FAILED + rethrow (`:335-347`) |
| `lib/escrow/deposits.ts:417` | `paymentIntents.create` — ACH deposit off saved mandate | LOUD |
| `lib/escrow/deposits.ts:355` | `paymentIntents.retrieve` — client_secret on replay | LOUD |
| `lib/escrow/deposits.ts:1025` | `charges.retrieve` | LOUD |
| `lib/escrow/treasury.ts:73` | `balance.retrieve` — pre-dispatch platform balance check | LOUD — `{ok:false, reason:"PROVIDER_ERROR"}`, blocks the send |
| `worker/escrow-reconcile.ts:547` | `balance.retrieve` — daily drift sweep | LOUD (heartbeat + alert), read-only |

### Outbound calls made from inside the webhook

| Site | What | Failure |
|---|---|---|
| `app/api/stripe/webhook/route.ts:448` | `subscriptions.retrieve` (`retrieveLiveSubscriptionOrNull`) | LOUD — `resource_missing` → null, else 500 → retry |
| `…:511` | `checkout.sessions.list({payment_intent})` | **SILENT-ish** — `console.error` + `return false`, no alert (#5) |
| `…:779` | `charges.retrieve` for a dispute with a bare charge id | LOUD — 500 → retry |
| `…:899, :933, :985` | `subscriptions.retrieve` | LOUD |
| `…:1152` | `webhooks.constructEvent` | LOUD — 400 + `STRIPE_WEBHOOK_INVALID_SIGNATURE`; no secret → 500 + CRITICAL `STRIPE_WEBHOOK_SECRET_MISSING` (`:1136-1147`) |

---

## 3. Webhook handlers

One endpoint: `app/api/stripe/webhook/route.ts`.

**Signature verification** — present, both secrets, before any dispatch
(`:1150-1170`). **Livemode cross-check** `:1172`. **Idempotency** — two ledgers:
`StripeEventLedger` for Connect types (`:1207-1240`) and a `StripeEvent` upsert
for everything (`:1259-1290`); both short-circuit only on a previously
*succeeded* row. Per-type retry policy in `lib/stripe/event-policy.ts`.

| Event | Line | Side effect | Policy |
|---|---|---|---|
| `checkout.session.completed` | `:873-903` | portfolio payment / credit top-up / `activatePro` | retry-on-failure — **see #1** |
| `checkout.session.async_payment_succeeded` | `:912-937` | same three | retry-on-failure — **see #1** |
| `customer.subscription.created` | `:945-960` | `activatePro` if `active|trialing` | retry-on-failure |
| `invoice.paid` | `:962-1030` | `activatePro` + referral conversion | retry-on-failure; referral half swallowed (#6) |
| `customer.subscription.updated` | `:1032-1066` | deactivate on canceled/unpaid; re-retrieve then activate on active/trialing; `past_due` no-op | retry-on-failure |
| `customer.subscription.deleted` | `:1068-1072` | `deactivatePro` → FREE | retry-on-failure |
| `customer.subscription.trial_will_end` | `:1082` | deliberate no-op | ack-on-failure |
| `invoice.payment_failed` | `:1084-1105` | dunning email via idempotent outbox | retry-on-failure |
| `charge.refunded` | `:797-830` | funding → escrow → credit-pack → platform alert | retry-on-failure; alert-only, no auto-revoke |
| `charge.dispute.created` | `:743-790` | same cascade | retry-on-failure |
| `charge.dispute.closed` | `:836-847` | funding dispute resolution alert | retry-on-failure |
| `payment_intent.processing` / `.succeeded` / `.payment_failed` | `:706-741` | escrow + pay-cycle funding lifecycle | retry-on-failure |
| `transfer.created` / `.reversed` / `.updated` | `:849-866` | payout transfer + referral + escrow reversal | retry-on-failure |
| `payout.paid` / `payout.failed` | `:868-886` | connected-account payout status | retry-on-failure |
| `account.updated` | `:691-699` | Connect account sync + re-arm INELIGIBLE transfers | retry-on-failure |
| anything else | default | 200 ack, no side effect | ack-on-failure |

**Unhandled but relevant** — all silently 200:
`checkout.session.async_payment_failed` (**the counterpart to #1**),
`charge.dispute.funds_withdrawn` / `funds_reinstated`,
`invoice.payment_action_required`, `customer.subscription.paused` / `resumed`,
`radar.early_fraud_warning.created`.

---

## 4. What could not be measured

- Whether the price ids in any plan or pack env var still match live Stripe
  objects — **not seen**, no Stripe reads were permitted.
- Whether today's repricing to $282 / $698 / $1,656 created **new** price ids
  that were written back into `STRIPE_CREDIT_PACK_*_PRICE_ID`. Those vars read
  "4d ago" in `vercel env ls`, i.e. **not updated today**. Stripe prices are
  immutable on `unit_amount` (`lib/stripe/pack-prices.ts` says so itself), so a
  reprice must have minted new ids. **This is the single highest-value thing to
  check by hand in the dashboard before launch** — if it is wrong, checkout is
  still selling the 4-day-old prices.
- Railway worker env, and Preview/Development env coverage — **not seen**.
- Whether `/pricing/decide` currently advertises the loyalty discount (#4) —
  **not seen**.
