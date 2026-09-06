# V2 legacy cohort flows

What happens to an existing user when V2 merges, per stored `User.plan`.

Every claim below cites `file:line` at commit `acda153f`. Where a fact could not
be measured from this checkout it is marked **not seen** — it is not guessed.

Owner question this answers, verbatim: *"theres flows for old people on max,
pro, free, and what the different behaviors are"*.

---

## 0. The one thing to read first: FREE is real AND nobody can use it

Two facts are in tension in the notes, and both are true:

- `FREE` **is** a live value in the `Plan` enum — `prisma/schema.prisma:20`. It
  is written on production today by `deactivatePro`
  (`app/api/stripe/webhook/route.ts:397`) and by `syncPlanFromStripe`'s
  downgrade branch (`lib/plan.ts:904`).
- There **is no free plan** as a product. Every creator row storing `FREE` is
  walled out of the entire app:
  `needsFreePlanUpgrade` returns `plan === "FREE" && !isCoachingAccount`
  (`lib/trial-gate.ts:583-585`), which is OR'd into `needsDecision`
  (`lib/plan.ts:1406-1410`), and `TrialGate` redirects any `needsDecision ===
  true` session to `/pricing/decide` and renders nothing else
  (`components/layout/TrialGate.tsx:82-93,119`).

**Resolution: `FREE` is a terminal *lockout* state, not a tier.** It is the
tombstone every lapsed subscriber lands on. `PLAN_LIMITS.FREE` still carries
`campaigns: 1, postsPerDay: 3` (`lib/plan-features.ts:92-93`), but those numbers
are unreachable — the wall fires before any quota is consulted. The limits row
survives because `PLAN_LIMITS` is `satisfies Record<Plan, PlanLimit>`
(`lib/plan.ts:192`) and the enum value still exists.

Two carve-outs, identical across both walls: `plan === "ADMIN"`
(`lib/plan-expiry.ts:117`) and `isCoachingAccount` (`lib/plan-expiry.ts:118`,
`lib/trial-gate.ts:584`). An operator and an org-side seat are never asked to
buy a plan.

---

## 1. The matrix

| Cohort | Merge day | Stripe, and when | `/pricing/decide` | Copy, and the constant that picks it | If they never decide |
|---|---|---|---|---|---|
| **MAX** (live `sub_…`) | Nothing changes. Full access. | `cancel_at_period_end = true` at the hand-run sweep (`scripts/v2-merge-day-lite-migration.mts:361,457`). Current paid cycle honoured; next charge never happens. | Not walled during the window — `planExpiresAt` is FUTURE so `hasPendingPlanExpiry` is true and `needsExpiredPlanDecision` is false (`lib/plan-expiry.ts:120,157`). Walled **at period end**. | Notice only during the window. At the wall: `FREE_PLAN_RETIRED_HEADLINE` — they arrive via `plan: "FREE"`, and the decide page falls through to the `free` branch (`app/pricing/decide/page.tsx:485,499`). | `customer.subscription.deleted` → `deactivatePro` writes `plan: "FREE"` (`app/api/stripe/webhook/route.ts:397`) → `needsFreePlanUpgrade` walls them permanently. Paying nothing. |
| **PRO** (live `sub_…`) | Identical to MAX. | Identical to MAX. | Identical to MAX. | Identical to MAX. | Identical to MAX. |
| **PRO/MAX, sentinel id** (`admin-override`, `dual-account-max`) — 16 rows | Nothing changes. | **Nothing.** Not a Stripe id; `isRealStripeSubscriptionId` is false (`scripts/v2-merge-day-lite-migration.mts:187-189`) → outcome `skipCompedSentinel` (:339-341). Reported, never called. | Never. No expiry is written. | None. | Nothing. They keep the comp indefinitely. This is deliberate (:139-141). |
| **PRO/MAX, no sub, `trialEndsAt` set** — 113 rows | Trial continues. | Nothing. | Only when the trial ends, via `needsTrialDecision` (`lib/plan.ts:1378-1394`). | `TRIAL_ENDED_HEADLINE`, or the future-tense `trialEndingHeadline()` while `trial.trialExpired === false` (`app/pricing/decide/page.tsx:481-484`). | The trial gate walls them at `/pricing/decide`. |
| **PRO/MAX, no sub, no trial, no expiry** — the 9 orphans | `planExpiresAt` set to `now` (`scripts/v2-merge-day-lite-migration.mts:447`). Walled on their **very next request** — the predicate is `<= now` (`lib/plan-expiry.ts:120`). | Nothing. There is no Stripe object. `plan` is never written (:239-241). | **Immediately**, on merge day. | `FREE_PLAN_RETIRED_HEADLINE` — they are not Catalyst and hold no trial marker, so the decide page's third branch (`app/pricing/decide/page.tsx:485`). | Locked out from merge day until they buy. |
| **FREE** | Already walled, before and after the merge. Not touched by the sweep — outcome `routedFreeToDecide` (`scripts/v2-merge-day-lite-migration.mts:306`). | Nothing. | **Immediately and always**, via `needsFreePlanUpgrade` (`lib/trial-gate.ts:583`). | `FREE_PLAN_RETIRED_HEADLINE` (`app/pricing/decide/page.tsx:485`). | Nothing changes. Terminal state. See §0. |
| **LITE** (native V2 signup) | Nothing. Outcome `alreadyLite` (`scripts/v2-merge-day-lite-migration.mts:305`). | Nothing. | Never, unless they lapse. | n/a | n/a |
| **Creator Catalyst** — 55 memberships | Keeps their **existing PRO/MAX** plan. Sees the advance-warning banner (`components/CommunityFundingBanner.tsx`), driven by `communityFundingEndsAt` (`lib/plan.ts:1504-1505`). | 24 live subs: `cancel_at = 2026-09-15T00:00:00Z` (`scripts/creator-catalyst-winddown.mts:318`). 28 others: direct `planExpiresAt` write, same date. ⛔ **The 100% coupon is never touched** (:16-22). | **At 2026-09-15T00:00:00Z**, when `planExpiresAt <= now` (`lib/plan-expiry.ts:120`). Before that, notice only — `hasPendingPlanExpiry` "MUST NEVER BECOME" a wall (:127). | Before the cutoff: `communityFundingEndingHeadline/Body(endsAt)`, future tense, selected by `communityFundingEndsAt` being a string (`app/pricing/decide/page.tsx:334-336,477-479`). After: `COMMUNITY_FUNDING_ENDED_HEADLINE` / `_BODY` (`app/trial-copy.ts:251,265`), selected by `communityFunded` (`lib/plan.ts:1491`). | Access stops at the cutoff. They sit walled at `/pricing/decide` with the Catalyst copy, paying nothing. |

---

## 2. Why the Catalyst copy survives the plan flip

`communityWindDownMember` keys on `needsDecision`, **not** on `planExpired`
(`lib/plan.ts:1483-1485`). This is load-bearing and easy to break.

Six Catalyst rows hold a `sub_…` id that no longer resolves in Stripe. On every
`GET /api/user/plan`, `syncPlanFromStripe` runs first and writes
`plan: "FREE", planExpiresAt: null` for them (`lib/plan.ts:904`, noted at
:1430-1436). That moves them off the *expiry* wall and onto the *free-plan*
wall — and if the copy keyed on which wall fired, they would be handed
"Ripple no longer has a free plan". They were never on a free plan; they were on
MAX, comped. Asking "is this member being walled **at all**?" is immune to it.

The two states are mutually exclusive by construction:
`communityFunded = member && !pending` (`lib/plan.ts:1491`) and
`communityFundingEndsAt` is non-null only when `pending` (:1504). The membership
read is gated behind `needsDecision || pending` so the hottest endpoint in the
app does not pay for it (:1442-1446, :1479-1487).

---

## 3. The clock

Everything here is one constant: `COMMUNITY_FUNDING_ENDS_AT =
2026-09-15T00:00:00.000Z` (`lib/plan-expiry.ts:74`).

- **First instant of the 15th, not the last.** Fourteen subscriptions renew
  between Sept 7 and Sept 26; five renew on the 15th itself. Cancelling at the
  start ends them before that renewal, so no further invoice exists
  (`lib/plan-expiry.ts:60-72`). Nobody is charged either way — the coupon makes
  every renewal $0.00.
- **UTC, not local.** The banner label renders with `toLocaleDateString(...,
  { timeZone: "UTC" })` on purpose: rendered in a local zone behind UTC the same
  instant would read "Sept 14" in California and "Sept 15" in Berlin
  (`app/trial-copy.ts:297-300`).
- **Boundary.** `needsExpiredPlanDecision` is `<=` and `hasPendingPlanExpiry` is
  `>` on the same column (`lib/plan-expiry.ts:120,157`), so exactly one is true
  at any instant and a row can never be both walled and merely-warned. Pinned by
  `lib/__tests__/plan-expiry.test.ts`.
- **Already past.** A date in the past walls on the next request. That is how
  the 9 orphans are routed — the sweep writes `now` (`scripts/v2-merge-day-lite-migration.mts:447`).

---

## 4. What is NOT wired (read before assuming a lever exists)

- **`LITE` is not in the production `Plan` enum.** Verified read-only against
  `pg_enum` on 2026-07-31: the physical type holds `FREE, PRO, ULTRA, MAX,
  ADMIN`. `ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE'` is written in
  `prisma/migrations/20260730000000_hyper_credits/migration.sql:54-67` and has
  **not** been applied. Writing `plan = 'LITE'` against production today fails
  at the database (`lib/plan.ts:175-182`). *Not re-verified from this checkout —
  I have no production database access.*
- **No LITE price exists in Stripe.** The env vars `STRIPE_LITE_PRICE_MONTHLY` /
  `_YEARLY` are read but the product has to be created by the owner
  (`lib/plan.ts:184-186`). **Not seen** — not verified against the live Stripe
  account.
- **`prisma/manual/20260814120000_v2_all_users_to_lite.sql` must never run.** It
  is marked `⛔ SUPERSEDED — DO NOT RUN THIS FILE, EVER` at line 1 and has never
  been applied. It is kept only as the record of the 2026-08-11 ruling, and
  `prisma/__tests__/v2-all-users-to-lite-migration.test.ts` pins its shape.
- **Both merge-day scripts are hand-run and default to a dry run.** Nothing
  executes them (`scripts/v2-merge-day-lite-migration.mts:158-168`,
  `scripts/creator-catalyst-winddown.mts:62-67`). The real run needs both a flag
  and `V2_MERGE_DAY_ALLOW_STRIPE_CANCEL=1`.

---

## 5. What LITE costs a Catalyst member (measured)

Dropping a Catalyst member to LITE entitlement for the Sept 1–15 window is
**not implemented** — see §6. Measured cost when it is:

| Lost | Authority |
|---|---|
| The whole credit system. LITE is outside it — never metered, never given a balance, must never have a credit check run against it. | `lib/credits/plans.ts:10-26,67` (`CREDIT_METERED_PLANS = ["PRO","MAX"]`) |
| Editing requests (4 credits) — and the composer's `assets` step **disappears entirely**, with no explanation panel. That surface is deleted for LITE *only*; a lapsed trial keeps it precisely so the feature does not vanish silently. | `lib/plan.ts:1626-1639` |
| Boosted posting (0.5 credits per platform). | `lib/plan-entitlement.ts:248-254` |
| Boosted campaigns and VA / managed-creator seats — human fulfilment, `PRO_TIER_PLANS` only. | `lib/plan-entitlement.ts:222,256-260` |
| Posts/day: MAX 100 → 40, PRO 60 → 40. | `lib/plan-features.ts:200,232,242` |

LITE **keeps** the inspiration library, the research agent, AI Video Feedback,
Drive batch import, Discord/Slack auto-feedback and daily view refreshes —
`SOFTWARE_FEATURE_PLANS` admits LITE (`lib/plan-entitlement.ts:266-271`).

A plan-column write also would not stick. For the 24 members holding a live
`sub_…` on a PRO/MAX price, `syncPlanFromStripe` reads
`expectedPlan = user.plan` (`lib/plan.ts:714`) and compare-and-swaps
`plan: planForPriceId(priceId)` (:774-795) on every `GET /api/user/plan`.

---

## 6. The owner decision, and why it is still not shipped

**Owner, on being shown the above: *"Force LITE anyway — I want the cost off my
books"*.** Intent restated by the coordinator: stop giving Catalyst members the
two things that cost Ripple real money — editing (4 credits) and boosted posting
— for the remaining window, without a plan write, without touching Stripe, and
without applying a migration.

The prescribed mechanism was an **effective-plan override** in
`lib/plan-entitlement.ts`. That mechanism is correct in principle and it does
dissolve both blockers in §5. It is **not implementable from this lane**, for a
reason that is about file ownership and mirror structure, not about the ruling.

### `effectivePlan` has three mirrors, and the money paths use the other two

| Resolver | File | Anti-drift sentinel |
|---|---|---|
| `effectivePlan` (canonical) | `lib/plan-entitlement.ts:140` | — |
| `resolveEffectivePlan` | `lib/credits/effective-plan.ts` | `lib/credits/__tests__/effective-plan.test.ts` |
| `effectivePlanForHandoff` | `lib/scheduling/destination.ts:206` | `lib/scheduling/__tests__/destination.test.ts:434` |

The two money gates resolve the plan **themselves**, from the database, through
the *credits* mirror — never from the canonical function:

- **Credit charge:** `isCreditMeteredUser({ ...user, plan: resolveEffectivePlan(user) })`
  — `lib/scheduling/hooks.ts:777`, and `isCreditMeteredPlan(plan)` at :828, :949, :1389.
- **Boosted billing:** `resolveEffectivePlan(user, now)` — `lib/plan/boosted-campaign-billing.ts:1508`.

That is deliberate. `lib/credits/effective-plan.ts:38-45` records the reason:
resolving from the database is the **fail-closed** option, so that no caller can
skip the credit gate by omitting a plan. The same property that makes it safe
makes it unreachable from a caller-side override.

**So an override confined to `lib/plan-entitlement.ts` + `lib/plan.ts` would
change the UI — editing surface hidden, 40 posts/day — while the credit engine
kept metering these 55 accounts at MAX and kept spending.** It would look like
the ruling landed and leave the cost exactly where it is. That is the one
outcome worse than not shipping.

### And the select-parity sentinel fails immediately

`effectivePlan` is pure and synchronous; its module forbids `prisma`
(`lib/plan-entitlement.ts:26-30`). The only in-pattern way it can see a
`BrandMembership` is as a field on `EFFECTIVE_PLAN_SELECT`, the way the trial
budget rides along at :133-137. But
`lib/credits/__tests__/effective-plan.test.ts:64-66` asserts

```
Object.keys(CREDIT_EFFECTIVE_PLAN_SELECT).sort() === Object.keys(EFFECTIVE_PLAN_SELECT).sort()
```

so adding the key turns that suite red, and its own header (:16-18) forbids
resolving that by editing the mirror to match. `lib/credits/**` is out of scope
for this lane, so the red cannot be cleared here.

### The change that WOULD land it (3 files, all outside this lane)

Keep the override out of `EFFECTIVE_PLAN_SELECT` — pass it as an argument, so
both sentinels stay green (the 144-case matrix calls the arity-1 form and is
unaffected):

1. `lib/plan-entitlement.ts` — `effectivePlan(user, opts?: { communityWoundDown?: boolean })`;
   when the flag is set and the resolved tier is PRO/MAX, return `"LITE"`.
2. `lib/credits/effective-plan.ts` — same optional argument on `resolveEffectivePlan`,
   plus the `BrandMembership` existence check in its own DB-resolving overload
   (it already has a Prisma client and is already async).
3. `lib/scheduling/destination.ts` — same on `effectivePlanForHandoff`.

### The four checks, answered from the code

1. **Decide-screen copy is safe.** `communityWindDownMember` keys on
   `needsDecision` (`lib/plan.ts:1483-1485`), and `needsDecision` is
   trial-OR-free-plan-OR-`planExpired` (:1378-1420). A LITE *effective* tier is
   none of those, so the override never sets `needsDecision` and never flips the
   cohort to `FREE_PLAN_RETIRED_HEADLINE`. During the window they are not walled
   at all (correct — the wall is 15 Sept); after it, `planExpired` fires and
   `communityFunded` selects `COMMUNITY_FUNDING_ENDED_*` exactly as today.
2. **The wall is unchanged and the override self-lifts on purchase.** Key it on
   the existing `communityWindDownPending` expression (`lib/plan.ts:1469-1477`),
   not on a fresh date test. That expression requires `hasPendingPlanExpiry`,
   which requires a non-null future `planExpiresAt`. When a member buys a V2
   plan, `applyLivePlanChange` clears `cancel_at`, the webhook writes
   `planExpiresAt: null`, `hasPendingPlanExpiry` goes false and the override
   lifts on the same request. Reusing that constant gets requirement 2 for free.
3. **Exclude the composer surface from the override.** `editingAvailable`
   (`lib/plan.ts:1639`) must keep receiving the **stored** tier, not the
   overridden one. Then the `assets` step stays present and
   `isEditRequestEligiblePlan` (`lib/editor/requests.ts:180`) returns the
   403 + upsell panel that already exists
   (`lib/editor/__tests__/lite-editing-403-upsell.test.ts`). This is the exact
   shape `lib/plan.ts:1626-1631` describes for a lapsed trial: keep the surface,
   explain the refusal. Deleting the step for 55 people mid-window would make a
   feature they used yesterday vanish with no sentence attached.
4. **The posting cap degrades cleanly.** `canCreatePost` refuses at
   `postsToday >= limit` (`lib/plan.ts:388`) with
   `Daily post limit reached (50/40). Try again tomorrow.` Already-created and
   already-scheduled posts are untouched — the check runs only at creation — and
   `remaining` is clamped with `Math.max(0, …)` (:499), so a member mid-day at 50
   is not put into a broken or negative state. The `50/40` string reads oddly but
   is accurate.

### History — this is the third time

2026-08-11: *"everyone needs to be moved to LITE when V2 goes live"*
(`lib/trial-gate.ts:542-545`) → superseded 2026-08-14 by *"transition all of
them to the trial not lite then"*
(`prisma/manual/20260814120000_v2_all_users_to_lite.sql:1-11`).
2026-08-31: *"If they're still subscribed, put them on lite"* → superseded the
same day by *"they should get the decide screen and they shouldn't get charged"*
(`scripts/v2-merge-day-lite-migration.mts:6-27`).

Both earlier reversals turned on the plan **column**. The 2026-09-06 ruling is
different in kind — an entitlement override, coupon and Stripe untouched — and
neither reversal argues against it. What blocks it is §6, and only §6.

No scaffolding for it was committed. An arity change to `effectivePlan` that
nothing passes would be inert code on a money path that reads like a shipped
feature; the three edits above should land together, in one lane that owns all
three files.
