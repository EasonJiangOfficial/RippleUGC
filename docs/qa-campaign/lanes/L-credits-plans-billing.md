# L-credits-plans-billing — 6 findings to fix

B0 / S3 / M3

## Files this lane OWNS (no other lane may touch them)

- `app/api/posts/route.ts`
- `app/api/stripe/webhook/route.ts`
- `app/api/user/plan/route.ts`
- `components/campaigns/wizard/FulfilmentChoice.ts`
- `lib/connected-account/trial-fingerprint.ts`
- `lib/credits/debit.ts`
- `lib/credits/ledger.ts`
- `lib/credits/refund.ts`
- `lib/credits/tx.ts`
- `lib/plan-features.ts`
- `lib/plan.ts`
- `lib/stripe.ts`

## ⛔ REFUTED by Grok — DO NOT FIX THESE

- A Stripe credit-pack top-up credits metadata.credits and never reads what was paid
- The create-time premium-post charge uses the BARE idempotency key, so a charged-then-refunded post re-creates free

---

## 1. [SERIOUS] A recycled trial keeps 27.5 spendable credits, is told nothing, and gets them back on top of the paid allotment if it subscribes

**Symptom:** The trial-fingerprint recycle drops the row to FREE and nulls trialEndsAt without touching the CreditAccount and without sending the held-credits notice deactivatePro sends. The 27.5 credits sit on an account that can no longer hold credits, invisible; the moment that user subscribes to PRO they become spendable again on top of the 90.

**Cause:** lib/connected-account/trial-fingerprint.ts:120-129 — the recycle writes only User columns and never calls notifyHeldCreditsOnUnmeteredPlan, unlike the other path that moves a metered user to an unmetered plan (app/api/stripe/webhook/route.ts:420).

**Invariant:** Every transition that makes a balance unspendable must tell the holder (the rule notifyHeldCreditsOnUnmeteredPlan exists to enforce), and a trial grant is once per account for its lifetime (key credit-trial-grant:<acct>, no window) — a recycled fingerprint that later subscribes should not be spending the burned trial's money.

**Repro:** Lane as above. scripts/qa/infra/qa.sh vitest run -c vitest.qa.config.ts --no-file-parallelism __tests__/qa/credits-plans-billing/cpb-06-recycled-trial-keeps-silent-spendable-credits.test.ts. It creates a MAX trial, calls grantTrialCredits, then performs exactly the write lib/connected-account/trial-fingerprint.ts:120-129 performs (plan FREE, trialEndsAt null, trialDecisionMade true, creatorTrialGrantedAt stamped), then resubscribes to PRO and calls grantCreditsOnPlanActivation. MEASURED: balance 27.5 before and 27.5 after the recycle, notifications 0 → 0; after resubscribing, balance = 117.5 rather than 90.

**Failing test:** __tests__/qa/credits-plans-billing/cpb-06-recycled-trial-keeps-silent-spendable-credits.test.ts

---

## 2. [SERIOUS] A cancelled subscriber is walled by the UI and admitted by the only plan gate on POST /api/posts

**Symptom:** After customer.subscription.deleted the user sits on plan FREE. getPlanStatus answers needsDecision:true, so the UI sends them to /pricing/decide — but canCreatePost, the single plan gate app/api/posts/route.ts:351 calls, answers {allowed:true} with PLAN_LIMITS.free.postsPerDay = 3. A cancelled, non-paying account keeps a working three-posts-a-day tier on the API rail.

**Cause:** lib/plan.ts:288-340 (canCreatePost refuses only on needsTrialDecision and never on needsFreePlanUpgrade / needsExpiredPlanDecision) together with lib/plan-features.ts:93 (PLAN_LIMITS.free.postsPerDay = 3) and the FREE branch deactivatePro writes at app/api/stripe/webhook/route.ts:396-407.

**Invariant:** One predicate decides entitlement. Today the wall and the gate read two different predicates over the same fact, and the gate is the one that actually controls whether a video goes out.

**Repro:** Lane as above. scripts/qa/infra/qa.sh tsx <scratchpad>/qa-hunt/credits-plans-billing/e9-free.mts against the seeded cancelled account qa-user-cancelled (plan FREE, planExpiresAt 2 days in the past, stripeCustomerId cus_qa_cancelled). MEASURED: getPlanStatus → {"plan":"FREE","needsDecision":true,"limits":{"campaigns":1,"postsPerDay":3,"refreshesPerDay":0}}; canCreatePost → {"allowed":true}. Hermetic version: scripts/qa/infra/qa.sh vitest run -c vitest.qa.config.ts --no-file-parallelism __tests__/qa/credits-plans-billing/cpb-07-cancelled-subscriber-still-passes-the-post-gate.test.ts. ⚠️ The HTTP POST /api/posts itself was NOT driven — it needs a real video and a connected account — so the evidence is the gate the route calls, not a published post.

**Failing test:** __tests__/qa/credits-plans-billing/cpb-07-cancelled-subscriber-still-passes-the-post-gate.test.ts

---

## 3. [SERIOUS] GET /api/user/plan awaits an un-timeboxed Stripe call, so a slow Stripe blocks the read the whole UI gates on

**Symptom:** Every GET /api/user/plan for a user with a stripeCustomerId awaits syncPlanFromStripe inline, and the Stripe client is constructed with no timeout and no maxNetworkRetries override. Measured client config: timeout 80000 ms, maxNetworkRetries 2 — a worst case of ~240 s of blocking on the endpoint the creator UI reads to decide what is unlocked.

**Cause:** lib/stripe.ts:10-12 constructs `new Stripe(key, { apiVersion })` with no `timeout` and no `maxNetworkRetries`; app/api/user/plan/route.ts:41 awaits syncPlanFromStripe before returning anything, and lib/plan.ts:681 is the network call.

**Invariant:** A read the UI gates on must have a bounded worst case, and a third-party outage must degrade to the best-known DB plan promptly — which the route already knows how to do (it catches the failure, alerts PLAN_SYNC_FAILED and returns the DB plan). It just has no clock on getting there.

**Repro:** Lane as above, logged in as cancelled@qa.ripple.local (plan FREE, stripeCustomerId cus_qa_cancelled — the branch at lib/plan.ts:663 deliberately falls THROUGH to the active-sub lookup for a FREE user who has a customer id). curl --max-time 30 -b jar http://localhost:3101/api/user/plan → no body in 30 s; /private/tmp/ripple-qa/credits_plans_billing/app.log records `GET /api/user/plan 200 in 3.8min` and `[syncPlanFromStripe] Failed: StripeAPIError: Invalid JSON received from the Stripe API`. Client config measured directly: scripts/qa/infra/qa.sh tsx <scratchpad>/qa-hunt/credits-plans-billing/probe-stripe.mts → `stripe-node version: 20.4.1 / client cfg timeout: 80000 maxNetworkRetries: 2`. ⚠️ HONEST CAVEAT: the SLOWNESS I triggered is harness note H5 — stripe-node's default NodeHttpClient gets an empty body through the QA egress guard while plain fetch and https.request both get 200 from the same stub. I did not reproduce a real Stripe-side slowdown. The DEFECT I am filing is the one I can read at HEAD: no timeout budget on a synchronous third-party call inside a UI-critical GET, with the 240 s bound being arithmetic from the measured client config.

---

## 4. [MINOR] The boosted decision screen credits the free rail with the partner's phone-farm warm-up

**Symptom:** Step 1 of the UGC-deal wizard is where a creator decides between the free rail and the paid boosted rail. The shared paragraph under the heading "NORMAL OR BOOSTED?" states the normal rail's limitation and then, with no connective and in the same paragraph, states the boosted rail's benefit. At 390 px it reads as one continuous claim about automatic posting — that Ripple warms your accounts up on real phones — which is exactly what the sentence before it denies.

**Cause:** lib/plan-features.ts:484-488 — PLAN_RAILS_SUMMARY_NO_CREDITS concatenates the normal-rail sentence with BOOSTED_BENEFIT_HEADLINE and no attribution, and PLAN_RAILS_SUMMARY appends the credit sentence at line 489. components/campaigns/wizard/FulfilmentChoice.tsx renders the whole run as one paragraph above the two rail cards.

**Invariant:** On the screen where a creator chooses between two rails, every sentence says which rail it is about.

**Repro:** Lane journey as above. Open http://localhost:3104/campaigns/new at a 390x844 viewport and read step 1/7 under "NORMAL OR BOOSTED?". The same string is on /pricing/decide (lib/i18n/en/landing/pricing.ts:912). Capture: <scratch>/qa-hunt/journey/shots/c4b-wizard-boosted-60-w1-fulfilment-390.png; transcript c4b-wizard-boosted.log.md screen 60-w1-fulfilment.

---

## 5. [MINOR] refundCredits' replay ack checks neither the amount, the reference, nor that the entry is a REFUND

**Symptom:** A refund call whose idempotency key already exists on the account returns ok:true with THAT entry's amount, whatever it is — a different amount, a different reference, or a completely different entry type. The ledger is unharmed (the per-reference bound still holds) but the number the caller surfaces to the creator is wrong.

**Cause:** lib/credits/refund.ts:162-174 — the guard-1 early ack returns on `existing && existing.creditAccountId === account.id` alone. debitCreditsInTx does the four-field comparison for exactly this situation and fails closed (lib/credits/debit.ts:267-277); refund has no equivalent.

**Invariant:** An idempotency replay must carry an IDENTICAL payload or it fails closed (stated at lib/credits/ledger.ts:159-181 and enforced on the debit path). Refund is the one money path that acks without looking. Reachability: refund keys are namespaced (`:unplaceable-refund`, `edit-request-refund:<id>`), so I found no natural collision — filed MINOR on the asymmetry and on the wrong number, not on a live path.

**Repro:** Lane as above. scripts/qa/infra/qa.sh vitest run -c vitest.qa.config.ts --no-file-parallelism __tests__/qa/credits-plans-billing/cpb-05-refund-replay-acks-any-entry-under-the-key.test.ts. MEASURED, two ways: (a) refund 0.5 under key cpb05-refund, then refund credits:2 under the SAME key → {"ok":true,"duplicate":true,"refundedCredits":0.5} — asked for 2, told 0.5; (b) post an admin ADJUSTMENT of +3 under key cpb05-adjustment, then call refundCredits with credits:1 and that key → {"ok":true,"duplicate":true,"refundedCredits":3} — a refund call acked an ADJUSTMENT for an unrelated reason as this reference's refund.

**Failing test:** __tests__/qa/credits-plans-billing/cpb-05-refund-replay-acks-any-entry-under-the-key.test.ts

---

## 6. [MINOR] debitCredits degrades from a typed refusal to a thrown InsufficientCreditsError under contention

**Symptom:** Two paid actions racing on one account both read the balance before the advisory lock is taken, both pass the typed balance check, and the loser is rejected by the CAS with a THROWN InsufficientCreditsError instead of the {ok:false, reason:"INSUFFICIENT_CREDITS", shortfallCredits} every caller branches on.

**Cause:** lib/credits/debit.ts:232 reads the CreditAccount as the first statement of the transaction, BEFORE postCreditEntryInTx takes pg_advisory_xact_lock (lib/credits/tx.ts:92, taken at lib/credits/ledger.ts:197). The typed check at lib/credits/debit.ts:330 therefore runs on an unlocked read, and the authoritative refusal at lib/credits/ledger.ts:238 is a throw.

**Invariant:** debit.ts's own contract: a refusal is a typed result, an exception means nothing was written and the WHOLE operation should be retried (lib/credits/tx.ts:32-34). Today one refusal reason can arrive as either shape depending on timing, and only the callers with a redundant pre-read are protected.

**Repro:** Lane as above. scripts/qa/infra/qa.sh tsx <scratchpad>/qa-hunt/credits-plans-billing/cd-ledger.mts, section C4: 20 parallel debitCredits of PREMIUM_POST unitCount 1 (0.5 each) against a balance of exactly 5, via Promise.allSettled. MEASURED: ok=10, refused=0, threw=10 — all ten losers were rejected promises carrying InsufficientCreditsError. The money itself is correct: final balance 0, Σ ledger == cached balance, no StaleCreditVersionError escaped. ⚠️ NOT REPRODUCED AT HTTP: 4 concurrent POST /api/editing/requests × 5 rounds against a balance of exactly 4 returned 402/402/402/200 every time and never a 500, because the route's own unlocked pre-read (resolveCreatorEditRequestGate) absorbs it. Filed on the contract, not on a user-visible failure.

---

