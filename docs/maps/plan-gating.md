# Feature Plan Gating — Lite vs Pro vs Max (+ the Free / Ultra / Admin non-products)

> **Tiers SOLD (owner, 2026-07-31): LITE / PRO / MAX. There is no $0 tier on
> sale.** FREE still appears throughout this document because it is a real
> INTERNAL state — spec Q17: a "computed terminal state (lapsed trial /
> coaching / Stripe lapse), **NOT a purchasable tier**" — and every limit lookup
> must still resolve for it. It must never appear on a pricing surface.
> `SOLD_TIERS` / `SoldTier` (lib/pricing-display.ts) make that a compile error.
> ADMIN is operator-granted and ULTRA is a DB tombstone; neither is sold either.
>
> Prices: **Lite $49/mo ($490/yr) · Pro $149/mo ($1,490/yr) · Max $349/mo
> ($3,490/yr)**. Annual is **2 months free** (pay 10, get 12) — a RULE, applied
> uniformly by `annualise()` in lib/pricing-display.ts, not three literals.
> No existing user is migrated or re-billed; retired Stripe price ids keep
> resolving to their original tier via `STRIPE_PRICE_LEGACY_*`.
> ⬅️ PRO was $129 here until 2026-08-08; the owner moved it to $149 in the
> pricing-ladder change (*"im willing to increase price to 149 and 349"*).
>
> ## ⚠️ THERE ARE TWO FULFILMENT RAILS. READ THIS BEFORE THE MATRIX.
> **API RAIL** — Post-for-Me. Scheduling + auto-posting to every platform, on
> EVERY plan including LITE, bounded only by `PLAN_LIMITS[plan].postsPerDay`
> (40 / 60 / 100) and costing **ZERO credits**: the `POST` action was REMOVED
> from rate-table v2, not zeroed (`lib/credits/rates.ts`), so no top-up can
> raise that cap at any price.
> **PREMIUM RAIL** — the partner's phone farm (warm the account up, then post by
> hand). Opt-in per post, PRO/MAX only (`lib/plan/publish-routing.ts`), 2 credits
> a post. Credits buy exactly two things: this rail and editing.
> `PLAN_RAILS_SUMMARY` (lib/plan-features.ts) is the one sentence every pricing
> surface renders; a guard (`lib/__tests__/pricing-two-rails-honesty.test.ts`)
> pins that all three do.

**Source of truth for limits: `lib/plan-features.ts` (`PLAN_LIMITS`, lower-case
keys) — this is CANONICAL.** `lib/plan.ts` RE-EXPORTS those exact numbers under
upper-case plan keys (adding only ADMIN=unlimited); it never redefines them, so
the marketed and enforced limits can't drift. A test
(`lib/__tests__/plan-limits-agree.test.ts`) pins that the two modules agree.

**The `Plan` union is written down ONCE, in `lib/plan-tiers.ts`.** `lib/plan.ts`,
`lib/plan-features.ts`, `lib/creator/onboarding-roadmap-shared.ts` and
`lib/stripe.ts` all alias it. It asserts equivalence with Prisma's generated
`Plan` in BOTH directions at compile time, so adding a value to `enum Plan` in
`schema.prisma` fails the build in one file that names the missing tier. Before
this, four hand-maintained copies existed and one (`lib/stripe.ts`) had already
silently drifted — it was missing `LITE`.
The canonical numbers are exactly what's MARKETED on the landing pricing cards
(`app/page.tsx`), the post-trial decision page (`app/pricing/decide`), and the
competitor table — we deliver precisely what the pricing page promises. Display
prices: `lib/pricing-display.ts` (`PRICING`) — display only; the real charge
comes from the Stripe price IDs in `lib/stripe.ts`.

## Tier matrix
⬅️ **REWRITTEN 2026-08-08 against `lib/plan-features.ts`.** The previous version
predated the pricing ladder and was wrong in NINE places: Pro's price, all three
campaign caps, all three posts/day caps, the credit allotments, the ULTRA
column (the tier was deleted by spec Q17), the auto-warmup row (the product was
deleted, and `warmupsPerDay` no longer exists as a field), the "still
provisional" warning (resolved), and three feature rows that were widened to PRO
in 2026-08 but still read ❌ here.

| Capability | FREE (internal) | LITE ($49/mo) | PRO ($149/mo) | MAX ($349/mo) | ADMIN |
|---|---|---|---|---|---|
| Campaigns | 1 | unlimited | unlimited | unlimited | unlimited |
| API posts / day¹ (credit-free) | 3 | 40 | 60 | 100 | unlimited |
| View refreshes / day | **0** | **1**⁸ | 3 | 5 | unlimited |
| Credits / month (premium rail + editing) | ❌ | **❌**⁴ | 90 | 190 | ❌ |
| Boosted campaigns included | 0 | 0 | 1 | 3 | 0 |
| Planner runway (open slots / campaign)⁷ | 30 | 30 | 30 | **120** | 120 |
| Inspiration page | ❌ | ✅⁸ | ✅ | ✅ | ✅ |
| Research agent (Inspiration "AI Ask") | ❌ | **❌**¹⁰ | **❌**¹⁰ | ✅ | ✅ |
| Inspiration scraper / search / trending | ❌ | ✅⁸ | ✅ | ✅ | ✅ |
| Google Drive batch import | ❌ | ✅⁸ | ✅ | ✅ | ✅ |
| Discord/Slack auto-feedback | ❌ | ✅⁸ | ✅³ | ✅ | ✅ |
| AI Video Feedback (Sapient) | ❌ | ✅⁸ | ✅³ | ✅ | ✅ |
| Creator portfolio website | ✅ | ✅ | ✅ | ✅ | ✅ |
| Editing marketplace (`EditRequest`) | ❌ | ❌⁹ | ✅ | ✅ | ❌ |
| Premium (phone-farm) rail reachable? | ❌ | ❌ | ✅ opt-in | ✅ opt-in | ❌ |

✅ **LITE's caps are NO LONGER PROVISIONAL.** Owner, 2026-08-08, verbatim: *"for
lite keep it at 40 posts a day on api posting for pro do 60 and for max do
100"*. `LITE_LIMITS_ARE_PROVISIONAL` is `false`. The one field on that row still
without an owner number is `refreshesPerDay` — raised from 0 to **1** on
2026-08-15 (see footnote ⁸), still an agent-chosen provider-cost decision and
still flagged individually in the per-field notes in `lib/plan-features.ts`.

⚠️ **THE AUTO-WARMUP ROW IS GONE, NOT MOVED.** `PLAN_LIMITS[plan].warmupsPerDay`
was deleted from `PlanLimit` on 2026-08-08 along with the in-app warmup product
(bot engine 2026-07-12; flag, queue, routes and counter 2026-08-08). "Warmup"
now means the PARTNER'S phone farm, which is billed per post on the credit rail
and bundled per boosted campaign — neither is a per-day counter. Do not re-add
one.

Also: **`LITE` is not yet in the production database's `Plan` enum** (verified
read-only against `pg_enum`, 2026-07-30) — it exists in `schema.prisma` and in
`prisma/migrations/20260730000000_hyper_credits/migration.sql`
(`ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE' BEFORE 'PRO'`) on the
unmerged V2 branch only. **Nothing can be assigned to LITE until that migration
deploys** — including a Stripe webhook resolving a LITE price id, which would
throw at the database. Ship the migration before creating the LITE prices in
Stripe.

² *(footnote retired — it explained ULTRA's `warmupsPerDay`, and both the tier
and the field are gone.)*

³ ⬅️ **CORRECTED.** This footnote used to read "Discord/Slack auto-feedback is
`isMaxTierPlan` (MAX+), not Pro." That has been false since 2026-08: the owner
directed that PRO and MAX carry the same feature access, and THREE gates were
widened to PRO-or-above in one commit — the Inspiration research agent
(`requireProUser` on `/api/inspiration/ask(/[id])`), AI Video Feedback
(`isProTierPlan`, `lib/sapient/access.ts`) and Discord/Slack auto-feedback (the
setup route AND the sessionless send path). ⛔ **ONLY TWO OF THE THREE ARE STILL
✅ FOR PRO.** The research agent was pulled back to MAX on 2026-08-31 by explicit
owner direction — see footnote ¹⁰. AI Video Feedback and Discord/Slack
auto-feedback are unchanged.
`lib/__tests__/plan-pro-max-feature-parity.test.ts` walks the tree to keep them
that way.

¹⁰ ⬅️ **THE 2026-08-31 NARROWING, AND THE TRIAL WIDENING. Two owner rulings on
one day.** Verbatim: *"Allow the new pro plan to have the inspiration page but
don't allow them to have the ripple agent"* and *"Trial gets max feature set"*.

The research agent (Inspiration "AI Ask") is now **MAX / ADMIN / active-trial
only**. LITE moves with PRO because the cheaper tier cannot keep a feature the
tier above it is denied. This is a REMOVAL from two paying tiers — PRO held it
from 2026-08 and LITE from 2026-08-15 — which is why it is recorded rather than
quietly re-written: `lib/plan/max-benefits.ts` carries a `research-agent` entry
whose `takenFrom` is `"pro-and-lite-2026-08-31"`, not `"nothing"`.

**NOTHING ELSE MOVED.** LITE and PRO keep the entire inspiration library (page,
scraper, search, trending, niches), Drive batch import, AI Video Feedback,
Discord/Slack auto-feedback and their view refreshes — all still
`requireSoftwareFeatureUser()`. And per the third ruling — *"For submitting help
and asking for help, they should just be like a general. They just do it on the
support page and also have the help or help agent... in the corner"* — the
corner help bot (`components/help/HelpWidget.tsx`, mounted app-wide by
`components/layout/AppLayout.tsx`) and `/support` are available on **every**
plan, FREE included. A LITE or PRO user asking for help is not being sold an
upgrade.

The trial half deletes the trial-funded exclusion everywhere: an active trial
resolves to MAX, so it gets the research agent too. Pinned by
`lib/__tests__/plan-access-guards-edge-cases.test.ts` and
`lib/__tests__/lite-matrix-matches-gates.test.ts`.

⁴ LITE is **outside** the credit system entirely (spec Q8) — its ❌ is not a
zero balance. `isCreditMeteredPlan("LITE")` is false and
`monthlyCreditAllotment("LITE")` returns `null`, never `0`.

⁸ ⬅️ **THE 2026-08-15 LITE UNLOCK, AND THE RULE BEHIND IT.** Owner, verbatim:
*"make sure the lite plan has the inspiration library and basically all the
features unlocked except the boosted campaigns and posting"*; asked whether that
covered the AI features that cost real money per use, *"Yes — give LITE
everything except boosted"*; asked whether LITE may request an edit given
editing costs 4 credits and LITE can never hold credits, *"No — credit-metered
things stay PRO+."*

**The line is SOFTWARE vs CREDIT-METERED SERVICE.** Software features are on
every sold tier. Credit-metered ones (editing, premium posting) are unreachable
for LITE not because a gate refuses them but because LITE has no credit balance
at all. Human fulfilment (boosted campaigns, the VA seats) stays PRO+ on the
owner's own basis for excluding boosted — it is a person doing work.

Mechanically this did **not** widen `PRO_TIER_PLANS`. A new tier set and a new
pair of predicates were added beside it — `SOFTWARE_FEATURE_PLANS`,
`isSoftwareFeaturePlan`, `isSoftwareFeatureEligible` (`lib/plan-entitlement.ts`)
— plus the route guard `requireSoftwareFeatureUser()` (`lib/plan.ts`). Widening
the shared PRO helper would have silently unlocked the VA seats along with
everything else. `lib/__tests__/lite-matrix-matches-gates.test.ts` scans the
route sources and fails the build if this table's claims and the shipped guards
disagree in either direction.

⚠️ **THE TRIAL PARAGRAPH HERE IS SUPERSEDED (2026-08-31).** It used to read:
*"The trial is unaffected. `isSoftwareFeatureEligible` refuses a trial-funded
account exactly as `isProTierFeatureEligible` does, so the free trial gains
nothing here."* The owner deleted that exclusion outright — *"Trial gets max
feature set"* — so an active trial now resolves to **MAX everywhere**, including
the research agent. See footnote ¹⁰. The trial's SIZE is unchanged: five videos
with auto-posting, auto-warmup and auto-editing (owner, 2026-08-14).

**LITE's view-refresh cap (1/day) is enforced from `PLAN_LIMITS.LITE.refreshesPerDay`,
not from SiteSettings.** PRO/MAX read `maxProRefreshes`/`maxMaxRefreshes` so an
operator can tune them live; there is no `maxLiteRefreshes` column and adding one
is a schema change. The constant is therefore both the marketed and the enforced
number. 1/3/5 keeps the ladder intact — refresh is the one unlocked feature with
a real per-use provider cost (metered RapidAPI budget, guards fail open), so the
entry tier gets the smallest non-zero step rather than parity.

⁹ **Editing stays ❌ for LITE — but it is now SHOWN, not hidden (2026-08-15).**
Owner: *"make sure lite auto-editing in any of the flows is greyed out and shows
that they need to upgrade and allows them to skip it"*. This REVERSES the
2026-08-08 instruction that produced `EDITING_SURFACE_HIDDEN_PLANS = ["LITE"]`
(`lib/editor/editing-surface.ts`), which is now an empty list. In every flow that
offers auto-editing — the composer's `assets` step, the planner-row slideout, the
batch/bulk plan flow and the `/auto-edit` page — LITE now sees the control
present and DISABLED, with the reason in plain words (an edit costs
`EDIT_REQUEST_CREDIT_COST` credits and the plan includes none), an upgrade link,
and a working way to skip and finish the flow. `isEditRequestEligiblePlan`
(PRO/MAX/ADMIN) is untouched and `POST /api/editing/requests` still 403s LITE —
only the PRESENTATION changed.

⁵ *(footnote retired — it recorded ULTRA's metering status.)*

⁶ *(footnote retired — superseded by the TWO RAILS block at the top. Spec Q4's
"the Sheet replaces auto-posting for PRO/MAX" was overturned by the 2026-08-08
ladder: the premium rail is now OPT-IN PER POST, not per tier, and the API rail
stays the default on every plan. See `lib/plan/publish-routing.ts`.)*

⁷ **Planner runway** — the per-campaign cap on accumulated EMPTY, unfilled
planner drafts (`ensureDailyRows`, `lib/posts/ensure-daily-rows.ts`). It was a
flat 30 for every tier, sized as "ten days at 3/day"; MAX/ADMIN now get 120 and
**every other tier keeps exactly the 30 it had** (`PLANNER_RUNWAY_ROWS_BASE`).
It is one of MAX's NON-METERED, NON-PURCHASABLE entitlements — see
`lib/plan/max-benefits.ts`, which is the enumerable registry of all of them, and
its guard, which proves each is server-enforced, has no credit price, and took
nothing from a lower tier.

¹ A "post" = **1 across all platforms**. Cross-posting one video to
IG + TikTok + YouTube + Facebook is ONE post toward the daily limit
(counts `ScheduledPost` rows created today, not `PostTarget` rows).
Facebook (added via Post-for-Me) has no separate tier row — it inherits
the same posts/day cap as every other platform.

## Gating method by feature
| Feature | Route(s) | Gate |
|---|---|---|
| Inspiration page + scraper/search/trending/niches | `/api/inspiration/*` (except ask) | ⬅️ **`requireSoftwareFeatureUser()` since 2026-08-15 → LITE\|PRO\|MAX\|ADMIN, trial EXCLUDED.** See footnote ⁸ |
| **Research agent (AI Ask)** | `/api/inspiration/ask`, `/api/inspiration/ask/[id]`, `/api/inspiration/ask/proposal/[id]` | ⬅️ **`requireResearchAgentUser()` since 2026-08-31 (`lib/plan.ts`) → `RESEARCH_AGENT_PLANS = ["MAX","ADMIN"]` + an ACTIVE TRIAL, which resolves to MAX.** LITE and PRO are refused. It was `requireMaxUser()`, then `requireProUser()`, then `requireSoftwareFeatureUser()` (2026-08-15); see footnote ¹⁰. ⛔ Do NOT name `requireMaxUser`/`MAX_TIER_PLANS` as the gate — they are a tombstone. The client reads the new `researchAgentAvailable` boolean off `GET /api/user/plan` and `GET /api/user/profile` |
| Campaign create | `canCreateCampaign()` | ⬅️ per-plan campaign cap — **`Infinity` on every SOLD tier since 2026-08-08**, so only FREE (cap 1, the lapsed-trial state) is still gated. Counts only **non-archived**, non-joined campaigns |
| Post create | `canCreatePost()` | ⬅️ per-plan **API** posts/day cap (free 3, lite 40, pro 60, max 100), counted per video. Not credit-metered on any tier |
| Premium (phone-farm) post | `resolvePublishRouting()` (`lib/plan/publish-routing.ts`) + `lib/scheduling/hooks.ts` | PRO/MAX only AND opt-in per post; debits 2 credits (`PREMIUM_POST`) |
| Planner runway | `ensureDailyRows()` | `plannerRunwayRows(effectivePlan(owner))` — MAX/ADMIN 120, every other tier 30 |
| View refreshes | `app/api/dashboard`, `app/api/campaigns/[id]/refresh-views`, `lib/refresh-cap.ts` | per-plan refresh cap (free **0**, ⬅️ **lite 1 since 2026-08-15**, pro 3, max 5). **The bypass is `User.adminRole === "ADMIN"`, NOT `plan === "ADMIN"`** — the old plan-shaped check silently never fired (`lib/refresh-cap.ts:48-58`). Both entry points now run a `MAX / PRO / LITE / else-0` ladder; PRO and MAX read SiteSettings, **LITE reads `PLAN_LIMITS.LITE.refreshesPerDay` directly** (no `maxLiteRefreshes` column exists), so any tier outside the ladder still lands on 0. ⚠️ This spends metered RapidAPI provider budget, so every step up is a REAL cost, not a free differentiator — which is why LITE got 1 and not 3 (footnote ⁸) |
| **Google Drive batch import** | `/api/videos/from-drive-batch`, `/api/videos/from-drive-folder`, `/api/drive/folders`, `/api/oauth/google-drive`, `POST /api/campaigns/[id]/drive-watch` | ⬅️ **`requireSoftwareFeatureUser()` since 2026-08-15** (was `requireProUser()`). The worker's per-tick owner re-check (`lib/drive/plan-gate.ts`) moved to `isSoftwareFeaturePlan` in the SAME commit — move one without the other and the poller pauses a folder the route just created |
| Single Drive URL (per-post source) | `/api/videos/from-drive` | session-only — equivalent to uploading one video; NOT the Pro batch feature |
| Reference video (Inspiration picker) | `/api/posts/[id]/reference-video` (+ `/from-url`) | `requireSoftwareFeatureUser()` (2026-08-15; was `requireProUser()`) |
| Inspiration page (server) | `app/inspiration/page.tsx` | client-greyed preview for FREE and trial-funded only; every `/api/inspiration/*` is `requireSoftwareFeatureUser()` (API is the real gate). The client reads `softwareFeaturesAvailable` off `GET /api/user/plan`, never a re-derived tier check |

## Downgrade reconcile (soft archive) — forced choose-what-to-keep
When a creator's EFFECTIVE plan drops below their ACTIVE campaign count (a
trial-end downgrade to Free/Pro, or a Stripe downgrade), they have more
campaigns than the new cap allows. Resolution (see `lib/campaign-archive.ts`):
- `getPlanStatus()` returns `needsReconcile: true` when `activeCampaigns >
  planLimit`. The client **`ReconcileGate`** (mounted inside `TrialGate` in
  `AppLayout`) reads this and force-redirects to **`/reconcile`**, blocking the
  rest of the app until resolved (mirrors the trial-decision gate).
- On `/reconcile` the creator picks which campaigns to KEEP (up to the cap);
  `POST /api/campaigns/reconcile` archives the rest (`archivedAt` set,
  `archiveReason = "DOWNGRADE"`). Server-authoritative — can't keep more than
  the cap or archive a foreign id.
- **Archived = soft + reversible**: data preserved (posts/accounts/payments),
  excluded from the active campaign count + every plan gate (`archivedAt: null`
  filter in `canCreateCampaign`/`getCampaignLimit`/`getPlanStatus` + the
  campaigns/dashboard lists), hidden from normal lists, and **cannot accept new
  posts** (the posts / posts-draft / drive-batch routes reject `archivedAt != null`).
- **Re-upgrade auto-restore**: `restoreCampaignsOnUpgrade()` (called from the
  webhook `activatePro` + the `syncPlanFromStripe` heal path, best-effort/non-fatal)
  un-archives DOWNGRADE-archived campaigns newest-first, up to the new headroom.
  MANUAL archives are left alone.

## Trial (7 days) — forced pricing decision, NO auto-downgrade
- New users are created with **`plan: "MAX"`** + `trialEndsAt: now + 7 days`
  (full Max access, no card required).
- Trial end does NOT auto-downgrade or charge. `User.trialDecisionMade`
  tracks resolution.
- Expired-trial users (`needsTrialDecision()` in `lib/trial-gate.ts`) are
  force-redirected by `TrialGate` to **`/pricing/decide`**, which offers THREE
  cards (the three sold tiers) plus a text DECLINE link:
  - **Keep Max** → `POST /api/pricing/decision/max` → Stripe checkout (Max).
  - **Continue with Pro** → `POST /api/pricing/decision/pro` → checkout (Pro).
  - **Continue with Lite** → `POST /api/pricing/decision/lite` → checkout (Lite).
  - **Decline** ("No thanks — I don't want a plan right now") →
    `POST /api/pricing/decision/free` → `plan=FREE`, `trialDecisionMade=true`,
    auto-warmup disabled, any Stripe sub cancelled.
    ⚠️ The `/free` route is **not** a product any more, it is the DECLINE path.
    It stays because FREE is the internal no-subscription state and because
    `TrialGate` blocks the entire app until a decision is recorded — deleting it
    would trap a user who does not want to pay. It must never be re-pointed at
    LITE ("auto-enrol the decliner"): the owner's decision is that nobody is
    auto-charged.
- The webhook + `syncPlanFromStripe()` set `plan` to LITE, PRO **or** MAX based
  on the subscription's price id via `planForPriceId()` (lib/stripe.ts), which
  returns `SellablePlan | null`. **PRO and MAX are matched BEFORE LITE** so a
  duplicated/mis-pasted price id resolves to the higher tier rather than
  silently demoting a paying subscriber.

## How to Gate
- **PRO+MAX (paid):** API `requireProUser()`, page `redirectIfNotPro()`. ⚠️ Since
  2026-08-15 this set gates only what LITE genuinely cannot have — the VA seats.
  Software features use `requireSoftwareFeatureUser()`; see footnote ⁸.
  Tier set: `PRO_TIER_PLANS` = **PRO, MAX, ADMIN** (ULTRA was removed with the
  tier — the doc previously still listed it). **LITE and FREE are NOT in it** —
  LITE is denied every Pro feature.
  ⚠️ **This is why every Pro-gated row is `lite: false` in `PLAN_FEATURES`.**
  LITE is a PAID tier that `requireProUser()` refuses, which is unusual and
  deliberate (spec Q8 keeps LITE on the old Post-for-Me quota path). If LITE is
  ever meant to get Drive batch import or the inspiration scraper, the change is
  **add LITE to `PRO_TIER_PLANS`** — an entitlement decision — and only then
  flip the marketing columns. Flipping the columns alone advertises routes the
  server 403s.
- **MAX-only:** ⬅️ **route it through `hasMaxOnlyBenefits()`
  (`lib/plan/max-benefits.ts`) — NOT through `requireMaxUser()` / `isMaxTierPlan`
  directly.** Tier set is still `MAX_TIER_PLANS` = **MAX, ADMIN**, but a
  ratchet (`lib/__tests__/plan-pro-max-feature-parity.test.ts`) permits exactly
  one call site for those primitives: the benefits registry. Every MAX-only
  entitlement must have an entry there recording where it is enforced, what one
  more unit costs Ripple, that it has no credit price, and that LITE/PRO gave up
  nothing for it.
  ⚠️ **DIFFERENTIATE UP, NEVER DOWN.** MAX-only gates were forbidden outright
  from 2026-08 until 2026-08-08 because PRO and MAX both billed at the same
  legacy $49/mo. The V2 ladder ($149 / $349) voids that premise, but the
  invariant it protected does not move: a capability PRO has TODAY may never
  become MAX-only. Add; never take away.
- **Limit-based:** read `PLAN_LIMITS[plan]` and use `lib/plan.ts` helpers.
- ⚠️ **Never hand-roll the tier list.** Use `isProTierPlan` / `isMaxTierPlan`.
  Two client components still hand-roll it and therefore classify LITE by
  accident — `components/layout/Sidebar.tsx:409` (`hasProAccess`) and
  `components/settings/CreatorSettingsSections.tsx:665,691`. Both currently
  fail CLOSED for LITE (no Pro nav, no Manage-billing button), which matches
  the server gate for nav but is a **billing-access defect** for a paid tier.
  Not fixed here — needs the owner's answer on whether LITE is Stripe-billed.
- ⚠️ **Always pass the EFFECTIVE plan**, never `User.plan`. 135 of production's
  139 MAX rows are trial-created: a lapsed trial still STORES `MAX` while
  resolving to `FREE`. A raw-column plan filter is only safe for ULTRA/ADMIN.
- Frontend: fetch `/api/user/plan` (returns plan + limits); show features
  greyed with an upgrade CTA rather than hiding them.

## Dashboard-blocks visibility — NOT a plan gate

The 2026-07-17 org/creator toggle for the Roadmap and To-dos/Weekly-goals
blocks on the creator dashboard is a per-org PRESENTATION preference, not a
plan-tier gate — it applies uniformly across FREE/PRO/MAX and does not
consume or check any plan limit. Full detail (fields, resolution order,
owner-only AuthZ): `docs/maps/onboarding-gating.md` § "Dashboard-blocks
visibility". Source of truth: `lib/creator/dashboard-block-visibility.ts`.

## Coaching (team) accounts — NOT a plan tier
Brand/community TEAM invites (`/api/brand/team`, `/api/community/team`) can
auto-provision a **coaching account** (`User.isCoachingAccount`, see
`lib/team/provision.ts`): FREE plan, **no trial** (`trialEndsAt: null`), so
`needsTrialDecision()` can never gate them and no tier is consumed. Coaching is
an org-side role authorized by the `BrandTeamMember` row — never gate team
features on the coach's own plan. An existing creator who also coaches keeps
their own plan/trial untouched.

## Inspiration Creators v2 — External Service Keys
The Inspiration feature (Pro-gated above) depends on these env vars. None are
hard requirements — each step degrades gracefully when its key is absent:

| Env var | Powers | If missing |
|---------|--------|-----------|
| `GROQ_API_KEY` | Trend-video transcription (Groq `whisper-large-v3-turbo`, URL mode) | Enrichment skips transcription — caption-only enrichment |
| `OPENAI_API_KEY` | Embeddings (`text-embedding-3-small`) + Ask RAG chat (`gpt-4o-mini` Responses API, optional `web_search` on generative tier) | Enrichment skips embeddings; `/api/inspiration/search` + `/ask` return 503 / Ask jobs fail |
| `CLAUDE_CODE_OAUTH_TOKEN` | Portfolio generation (`worker/portfolio.ts` Claude CLI) — **not** used by Inspiration Ask after 2026-07-27 | Portfolio jobs fail; Ask is unaffected |

Format classification is a pure keyword heuristic (`lib/inspiration/classify.ts`)
— no API key, no cost. `ANTHROPIC_API_KEY` is no longer used by Inspiration.
