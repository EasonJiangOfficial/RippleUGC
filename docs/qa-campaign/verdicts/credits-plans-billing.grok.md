I'll treat each finding as unproven and try to refute it from the code. First I'll load the review rules and the named files.Using Codegraph to read the named billing and credits paths, then I'll try to break each claim.The first pass missed several named files. I'll pull the GRANT-FIRST gate, top-up webhook, and the other claimed sites next.Codegraph missed several named sites. I'll read those files at the claimed lines.Next I’ll check boost-time charging, the trial top-up button, and the remaining named gates.I read the named files. I tried to break each claim. Here is one verdict each.

---

## 1. Mid-period extras never charged — **REFUTED**

Claimed severity SERIOUS is too high. The key mismatch is real. The free-extras leak is not.

**Guard:** extras are billed at boost time, and a first paid grant cannot already hold extras.

`boostCampaign` charges extras in the same transaction as the flip. It does **not** use GRANT-FIRST. It uses the containing `billingCycleKey`:

```572:589:lib/plan/boosted-campaign-billing.ts
      if (quote.chargeCredits > 0) {
        const debit = await debitCreditsInTx(tx, {
          // ...
          idempotencyKey: boostedCampaignChargeKey(campaign.id, cycleKey),
          cycleKey,
```

A new PRO/MAX subscriber who then boosts a 2nd/3rd campaign is charged that day.

They also cannot already be holding extras when the first grant lands:

- Trial cap is 1. The HTTP route passes `creditMetered: !trialFunded`, not `isCreditMeteredUser` (`app/api/campaigns/[id]/boost/route.ts:136-165`).
- PRO includes 1. MAX includes 3 (`lib/plan/boosted-campaigns.ts:324-329`).

A converting trialist with 1 boosted campaign sits inside the inclusion. Included campaigns are free by design. GRANT-FIRST deferring the **sweep** does not skip a boost-time debit that already used the same containing `cycleKey`.

Two readings: case 3 in `activationCycleKey` (lines 188-193) really does write the **next** key, and GRANT-FIRST (lines 1514-1532) really looks up the **containing** key. That is a stale-grant check, not a 27-day free extra-campaign path.

---

## 2. Webhook credits metadata, ignores amount paid — **REFUTED**

Claimed severity SERIOUS is too high. This is leftover operator-config risk, not a code mix-up of two packs.

**Guard:** both halves are resolved from one pack row at session create. The webhook only trusts that server-stamped metadata.

```248:279:app/api/credits/topup/route.ts
  const packCredits = picked.kind === "RESOLVED" ? picked.credits : CREDIT_TOPUP_PACK_CREDITS;
  const packPriceId = picked.kind === "RESOLVED" ? picked.priceId : (defaultPriceId as string);
  // ...
      line_items: [{ price: packPriceId, quantity: 1 }],
      metadata: {
        kind: CREDIT_TOPUP_KIND,
        userId: user.id,
        credits: String(packCredits),
      },
```

`resolvePack` (lines 128-137) refuses an unknown token and 503s an unconfigured pack. It does not fall through to another pack’s price. That old Studio→Starter bug is what this function exists to stop.

Checking `session.amount_total` against `credits * CREDIT_CENTS` would also be wrong now. Packs have volume discounts (`packSavingPercent`, `lib/credits/packs.ts:302-309`). Stripe is the price source. `cash-value.ts:32-38` already says the repo cannot verify Stripe pack prices, and that a credit’s $1 face value is **not** a pack-sale invariant.

A mis-set `STRIPE_CREDIT_PACK_*_PRICE_ID` can still sell the wrong dollar amount for that pack’s credit count. That is env config, not the webhook picking a different pack.

---

## 3. Trial short of credits, Buy button says plan doesn’t use credits — **CONFIRMED**

Claimed severity SERIOUS is right (false sentence to the user, and the only button on that card is a dead end).

A trial **is** credit-metered (`isCreditMeteredUser` → `isCreditMeteredPlan`, `lib/credits/plans.ts:194-244`). It can be short. The panel grows the Buy button on `INSUFFICIENT_CREDITS`:

```373:382:components/editing/PostEditRequestPanel.tsx
              {blockedOnCredits && onBuyCredits && (
                <Button
                  // ...
                  Buy top-up credits
```

`startCreditTopup` preflights `GET /api/credits/packs` and maps **any** `purchasable: false` to one sentence:

```73:75:components/credits/start-topup.ts
    if (!body?.purchasable) {
      return { ok: false, error: "Your plan doesn't use credits." };
    }
```

The packs route sets `purchasable: false` for a trial on purpose (owner: do not sell credits on trial):

```86:92:app/api/credits/packs/route.ts
  const purchasable = !trialFunded && (creditMetered || plan === "ADMIN");
  if (!purchasable) {
    return NextResponse.json({ purchasable, packs: [] } satisfies CreditPacksResponse);
```

The 402 body has numbers only, no `upgradeRequired` / `nextHref` (`app/api/editing/requests/route.ts:263-269`), so `planRefusalAction` returns null. The comment at `PostEditRequestSection.tsx:340-342` is false: a trialist **does** see this button.

The honest refusal already exists on `POST /api/credits/topup` (`trialFunded` → upgrade copy + `upgradeHref`, lines 185-194). The button never gets there.

Same dead-end button is also on the composer assets step (`ComposerAssetsStep.tsx:394-403`).

---

## 4. Create-time charge uses the bare key after refund — **REFUTED**

Claimed severity SERIOUS is too high. The hunter already said reachability was not proven. I also could not find a live create path that reuses a post id.

**Guard:** recharge-after-refund is owned by `recordScheduledPostPublishable`, which **does** use the ledger-derived `@r…` key.

```1409:1414:lib/scheduling/hooks.ts
    // ⛳ NOT `scheduledPostChargeKey(postId)` UNCONDITIONALLY — see
    // `scheduledPostChargeState`. After a refund the original key is still
    // claimed on the append-only ledger, and `debitCredits` replay-acks a
    // claimed key without moving money, so re-charging under it would report
    // success and bill nothing.
    idempotencyKey: charge.idempotencyKey,
```

`recordScheduledPostsCreated` (line 861) uses the bare key on purpose: a retried **create** of the same new id must ack, not charge twice (`hooks.ts:184-186`). New rows get a fresh cuid. After a refund, the live seam is publishable/reconcile, not create.

Two readings: the two call sites are asymmetric. That is the design, not a missing `@r` on first create. Filing SERIOUS on “one refactor away” is speculative.

---

## 5. Recycled trial keeps 27.5, silent, then stacks on PRO — **REFUTED**

Claimed severity SERIOUS is too high.

The recycle write is only User columns. That part is true:

```121:130:lib/connected-account/trial-fingerprint.ts
  await prisma.user.update({
    where: { id: userId },
    data: {
      plan: "FREE",
      trialEndsAt: null,
      trialDecisionMade: true,
      creatorTrialGrantedAt: new Date(),
      ...(clearGrantSentinel ? { stripeSubscriptionId: null } : {}),
    },
  });
```

**Guard 1 — notify is for paid leftovers, not a burned trial.** `notifyHeldCreditsOnUnmeteredPlan` says so in its first sentence: *“their paid-for credits”* (`lib/stripe/held-credits-notify.ts:2-6`). `deactivatePro` calls it after a **paid** cancel (`webhook/route.ts:420`). Trial credits were never bought. Telling a recycler “upgrade to spend them” would advertise the leftover.

**Guard 2 — stacking 27.5 + allotment is the documented convert rule**, not a recycle-only leak:

```56:70:lib/credits/activation.ts
 * A converting trialist gets the FULL allotment of the plan they just bought —
 * the 27.5-credit trial grant is NOT subtracted.
```

Hiding the number on FREE is Q8 (`app/api/credits/balance/route.ts:116-132`). Same as any other unmetered row.

---

## 6. Cancelled user: UI walls, POST /api/posts admits — **CONFIRMED**

Claimed severity SERIOUS is right (access-control). The owner line “there is no longer a free plan” is the rule the UI already implements and the API gate does not.

`canCreatePost` refuses only `needsTrialDecision`:

```325:343:lib/plan.ts
  if (needsTrialDecision(user)) {
    return { allowed: false, reason: trialEndedReason() };
  }
  const limit = PLAN_LIMITS[plan].postsPerDay;
  // ...
  return { allowed: true };
```

`deactivatePro` writes `plan: "FREE"` and `trialEndsAt: null` (`webhook/route.ts:396-407`). `needsTrialDecision` is then false (`!trialEndsAt`, `lib/trial-gate.ts:422`). The user falls through to `PLAN_LIMITS.free.postsPerDay = 3` (`lib/plan-features.ts:91-93`).

The UI wall is a **different** predicate. `getPlanStatus` ORs in `needsFreePlanUpgrade` (`lib/plan.ts:1339-1343`). That function is `plan === "FREE" && !isCoachingAccount` (`lib/trial-gate.ts:583-585`). `TrialGate` sends `needsDecision: true` to `/pricing/decide`.

The trial-gate docblock already names this hole and says it is why `needsFreePlanUpgrade` exists (`lib/trial-gate.ts:569-575`). That wall was applied to `getPlanStatus`, not to `canCreatePost`. `POST /api/posts` only calls `canCreatePost` (`app/api/posts/route.ts:351-354`).

`TrialGate` is client-only. A direct `POST /api/posts` still goes through.

---

## 7. refundCredits replay ignores payload — **CONFIRMED**

Claimed severity MINOR is right. I found no live key collision.

```162:174:lib/credits/refund.ts
  const existing = await tx.creditLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing && existing.creditAccountId === account.id) {
    return {
      ok: true,
      duplicate: true,
      refundedCredits: existing.amountCredits.toNumber(),
```

No check of amount, `refType`/`refId`, or `type === "REFUND"`. Debit does the four-field compare and fails closed (`lib/credits/debit.ts:267-277`). The ledger rule is the same (`lib/credits/ledger.ts:159-181`).

Refund keys are namespaced (`:unplaceable-refund`, `edit-request-refund:<id>`). Guard 2 (per-reference bound) still stops a second **write**. The only damage is a wrong `refundedCredits` on a colliding replay, which `cancel.ts:186` and `requests.ts:2833` then print.

---

## 8. Debit throws InsufficientCreditsError under a race — **CONFIRMED**

Claimed severity MINOR is about right. The money path stays consistent (the write is refused). The user can see a 500 instead of a 402.

`debitCreditsInTx` reads the account first:

```232:239:lib/credits/debit.ts
  const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  const balanceCredits = account?.balanceCredits.toNumber() ?? 0;
```

The advisory lock is taken later, inside `postCreditEntryInTx` (`lib/credits/ledger.ts:197`, `lib/credits/tx.ts:82-85`: *“MUST be the first statement… a lock taken after the read it is meant to protect is as broken as no lock at all”*).

The typed shortfall is the unlocked read (`debit.ts:330-343`). The locked re-read then throws:

```238:242:lib/credits/ledger.ts
  if (newBalance.isNegative()) {
    throw new InsufficientCreditsError(
      account.balanceCredits.toNumber(),
      Math.abs(input.amountCredits),
    );
```

`debitCredits` does not catch that. `createEditRequest` only branches on `if (!debit.ok)` (`lib/editor/requests.ts:893`). The editing route has no `catch`. `POST /api/posts` only special-cases `ScheduleCreditsRefusedError`, which is thrown from `!debit.ok`, not from this exception.

Two paid actions on one account, both needing the last credits, can produce this. A retry after the 500 would then hit the typed 402.

---

## 9. GET /api/user/plan waits on unbounded Stripe — **CONFIRMED**

Claimed severity SERIOUS is a bit low. This read is what the creator UI waits on. `TrialGate` shows a spinner with no timeout until it returns (`components/layout/TrialGate.tsx:96-97`). That is closer to BLOCKER for the gated app, not just a slow API.

```10:12:lib/stripe.ts
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: "2026-02-25.clover",
    });
```

Installed stripe-node `20.4.1` defaults: `timeout` 80000 ms, `maxNetworkRetries` 2 (`node_modules/stripe/cjs/stripe.core.js:18,77-78`). Worst case is three 80s attempts.

```41:56:app/api/user/plan/route.ts
  const sync = await syncPlanFromStripe(userId!);
  if (!sync.success) {
    await recordAlert({ /* PLAN_SYNC_FAILED */ });
  }
  const status = await getPlanStatus(userId!);
```

The catch path is real. It only runs **after** the Stripe call fails. There is no clock that forces that failure. `syncPlanFromStripe` hits `stripe.subscriptions.list` whenever `stripeCustomerId` is set (`lib/plan.ts:678-685`). `deactivatePro` does not clear `stripeCustomerId`, so a cancelled account takes this path on every plan read.

---

## Additional defects (same files, not in the nine)

1. **`POST /api/posts/batch-plan` has the same cancelled-FREE hole as finding 6.** It only asks `needsTrialDecision` (`app/api/posts/batch-plan/route.ts:1297-1301`), then allocates FREE’s 3/day cap. Same missing `needsFreePlanUpgrade`.

2. **Stale trial comments that still say the trial is not metered.** These contradict live code and will mislead the next edit:
   - `lib/credits/debit.ts:35-39` (*“THE TRIAL IS NOT METERED”* / *“grantTrialCredits was deleted”*)
   - `lib/editor/creator-session.ts:51-52` (*“creditMetered is false for a trial”*)
   - `lib/plan/boosted-campaign-billing.ts:284-288` and `529-532` (still say `debitCreditsInTx` no-ops a trial charge)
   - `lib/stripe/credit-topup.ts:104-105` (result union still lists trial-funded as cannot-hold)

3. **GRANT-FIRST’s grandfathering note is stale** (`lib/plan/boosted-campaign-billing.ts:1539-1540`: *“a trial account never holds a CreditAccount”*). The 2026-08-31 note under it already admits that is false. Left as written, it describes a shield that no longer exists.

I did not change any files. Sift Q is not authenticated on this machine, so nothing was filed there.
