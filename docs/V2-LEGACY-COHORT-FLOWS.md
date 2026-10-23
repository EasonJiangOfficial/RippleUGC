# V2 legacy cohort flows — the Creator Catalyst wind-down

Creator Catalyst funded its members' Ripple subscriptions on a 100% coupon. That
partnership has ended. The members are wound down to a paid-or-leave decision at
`COMMUNITY_FUNDING_ENDS_AT` = **2026-09-15T00:00:00.000Z** (`lib/plan-expiry.ts`).

## The ruling

Owner, 2026-09-06, verbatim, after being shown that forcing LITE strips editing,
boosted posting and the VA seats and cuts posting 100/60 → 40:

> **"Force LITE anyway — I want the cost off my books"**

The intent is **cost**: stop giving members editing (4 credits each) and boosted
posting free while they sit on a 100% coupon, for the remaining window.

## It is an OVERRIDE, not a database write

`LITE` is not in production's `Plan` enum — the `ALTER TYPE` lives in the
**unapplied** `20260730000000_hyper_credits` migration — and `syncPlanFromStripe`
rewrites `User.plan` from the Stripe price on every `GET /api/user/plan`. Writing
`plan = 'LITE'` would fail on the first and be erased by the second. Nothing in
this change touches the database, Stripe, or a migration.

## The gate — reused, not reinvented

`communityWindDownPending` (`lib/credits/effective-plan.ts`) — the existing
`getPlanStatus` predicate, lifted into a worker-loadable module. Three conditions:

1. `now < COMMUNITY_FUNDING_ENDS_AT` — after the cutoff their access has genuinely
   ended and `needsExpiredPlanDecision` is the wall. Two reasons for one refusal
   is how a wind-down becomes unremovable.
2. `hasPendingPlanExpiry` — an end is **scheduled**. Every writer of
   `planExpiresAt` sources it from `subscription.cancel_at`, so **the moment a
   member buys a V2 plan** `applyLivePlanChange` clears `cancel_at`, the webhook
   nulls the column, and the override lifts **on the same request**. It also
   carries the ADMIN and coaching-account carve-outs.
3. `planExpiresAt <= COMMUNITY_FUNDING_ENDS_AT` — separates the cohort (their date
   is written **at** the constant) from an ordinary subscriber who cancelled with
   a period end months out.

Plus a `BrandMembership` existence check against `COMMUNITY_FUNDED_BRAND_ID`
(`hasCatalystMembership`, `take: 1`), gated behind the pure half so a healthy row
never pays for it.

## The shape — an optional argument on all three resolvers

`applyCommunityWindDown(plan, opts)` (`lib/plan-entitlement.ts`) is the single
expression of the rule: flag set **and** resolved tier is `PRO` or `MAX` ⇒
`"LITE"`. It can only ever move a tier down — `FREE` stays terminal, `ADMIN`
passes through, `LITE` is already there.

| resolver | file | new signature |
|---|---|---|
| `effectivePlan` | `lib/plan-entitlement.ts` | `(user, opts?)` |
| `resolveEffectivePlan` | `lib/credits/effective-plan.ts` | `(user, now?, opts?)` |
| `effectivePlanForHandoff` | `lib/scheduling/destination.ts` | `(user, opts?)` |

An **argument**, not a key in `EFFECTIVE_PLAN_SELECT`: the select is shared by ~30
reads on the hottest endpoints and is mirrored key-for-key by the other two under
two 144-case drift sentinels, which call the arity-1 form. Both sentinels are
untouched and green.

## Where it is enforced

**The credit engine, not just the UI.** `lib/scheduling/hooks.ts` (777, 828, 949,
1389) and `worker/index.ts` resolve the plan from the database themselves:

- `loadEffectivePlan` applies the override, so those fallbacks meter at LITE.
  `isCreditMeteredPlan("LITE")` is false ⇒ no debit path is entered at all.
- `resolvePublishDestination` applies it **after** `resolvePublishRouting`, so a
  **threaded** `intent.plan` of MAX (both Vercel post routes thread the arity-1
  `effectivePlan`) cannot smuggle a post onto the ~$0.53 partner rail. The charge
  follows automatically: every charge site in `hooks.ts` opens with
  `if (destination !== "EXTERNAL_SHEET") return`.
- `canCreatePost` / `remainingPostsToday` ⇒ posting cap **40**.
- `requirePlanAccess` / `redirectIfMissingAccess` ⇒ the VA / managed-creator
  seats and the PRO+ feature set.
- `getPlanStatus` ⇒ the whole client payload.

## What deliberately does NOT move

| surface | stays on | why |
|---|---|---|
| `editingAvailable` (composer `assets` step) | **stored tier** | Deleting the surface makes a feature they used yesterday vanish with no explanation. The lapsed-trial shape the code prescribes is to keep it present and let `isEditRequestEligiblePlan` return its existing 403 + upsell (`lib/editor/editing-surface.ts`). |
| `needsReconcile` / campaign cap | **stored tier** | LITE's cap is 3. Keying the reconcile wall off the override would block the app and demand 55 members archive campaigns. That is not cost. |
| `canCreateCampaign` / `getCampaignLimit` | **stored tier** | Same reason; the payload's `campaigns` limit is sourced from the stored tier so it matches the gate. |
| `needsDecision` | **untouched** | Every input reads raw `user.plan`. A LITE *effective* tier is not a trial, not the free plan and not `planExpired`, so the "your community was covering this" copy on /pricing/decide is unchanged. |
| the 2026-09-15 wall | **untouched** | Not a line of `lib/plan-expiry.ts` changed. |

Posting degrades cleanly: `canCreatePost` refuses at `postsToday >= limit`, a
creation-time meter only. Already-scheduled posts are untouched and `remaining`
is clamped at 0, so a member mid-day at 50 simply cannot create a 51st.

## ⛔ NOT CLOSED — the editing chokepoint is in a file this change did not own

`lib/editor/creator-session.ts:94` is the single place every editing entrypoint
(`POST /api/editing/requests`, `…/upload-url`, `…/posts/[id]/edit-request`)
resolves its plan:

```ts
const plan = effectivePlan(user);
```

It calls the arity-1 form, so a wound-down member still reaches
`isEditRequestEligiblePlan` as **MAX** and editing (4 credits each) is still
granted. The one-line fix, using what this change already exports:

```ts
// select: { ...EFFECTIVE_PLAN_SELECT, planExpiresAt: true, isCoachingAccount: true }
const plan = effectivePlan(user, {
  communityWoundDown:
    communityWindDownPending(user) && (await hasCatalystMembership(userId!)),
});
```

Until that lands, boosted posting and the posting cap are off the books and
editing is not.

## When this can be deleted

Once no user row both holds a Catalyst `BrandMembership` and is still walled by
`needsExpiredPlanDecision` — a month or two after the cutoff. Delete
`applyCommunityWindDown`, `EffectivePlanOptions`, the three optional arguments,
`communityWindDownPending` / `hasCatalystMembership` / `isCommunityWoundDown`,
and this file. The gate self-disarms on the clock in the meantime: after
2026-09-15 every entry point is a date comparison and takes no query at all.
