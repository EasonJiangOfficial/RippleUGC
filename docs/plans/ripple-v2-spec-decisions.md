# Ripple V2 + Hyper Credits — owner spec decisions

**Status:** in progress. Questions are being asked one at a time (owner's instruction,
2026-07-30). Answers below are VERBATIM or close paraphrase — do not "improve" them.

Companion doc: [`ripple-v2-current-state-map.md`](./ripple-v2-current-state-map.md) —
the read-only map of what exists today.

Branch: `feat/ripple-v2-hyper-credits`. **LOCAL ONLY.** Owner: *"do not ever push this
branch until it's fully built out, the whole spec. I want to test it fully."*

---

## Q1 — What does one Hyper Credit buy?

> "1 credit = 1 post + warmup across all posting platforms
> 4 credits for editing"

- **1 credit** = one post, INCLUDING warmup, across ALL posting platforms. Fan-out does
  NOT multiply: posting one video to 5 accounts is still 1 credit.
- **4 credits** = editing.

Open sub-questions (ask later, do not assume):
- Does "editing" mean the AI/automated edit feature, or a human/VA edit service?
- Is warmup genuinely free-with-a-post, or does standalone warmup (no post) cost anything?
- Are there other billable actions (research asks, transcription, thumbnail heal)? Q1's
  answer implies a small rate table, not a single price — build it as a versioned table.

## Q2 — Replenishment and expiry

> ⛔ **REVERSED 2026-07-31, then SPLIT 2026-09-18. Read both below.**

### Original decision (2026-07-30) — NO LONGER TRUE

> "Monthly allotment + top-ups, unused expire"

- Each plan grants N credits per billing cycle.
- Top-ups purchasable at any time.
- ~~**Unused credits expire at cycle end.** No rollover.~~

### REVERSAL — credits ROLL OVER (2026-07-31)

Owner, verbatim:

> "the creator should get a certain amount of credits per month, make it rollover,
> including if they buy additional credits, I change my mind"

- **Nothing expires at a cycle boundary.** The driver GRANTS and sweeps nothing.
- The monthly allowance is added **on top** of whatever remains.
- **Purchased credits (`TOPUP`) roll over too** — explicitly included by the owner.
- Implemented in `e9414e2a`. `expireCycleCredits` was deliberately KEPT but removed
  from the automatic boundary path: the `CreditCycleEvent` idempotency guard matters
  MORE under rollover (a double-grant is now permanent, compounding free money rather
  than something the next expiry washes away), and zeroing a balance is still a real
  support action for fraud/closure. A test named "THE REVERSAL SENTINEL" fails if any
  expiry is wired back into a boundary run.
- User-facing copy corrected in `8af76811` — the balance card had been telling creators
  the exact opposite of what the engine does.

**Consequences the original design did not have, now live:**

1. **Unbounded liability.** A MAX creator banking 500/mo for a year holds 6,000 credits
   spendable in one burst, each one a real cost. No cap is implemented — owner asked for
   rollover, full stop. A cap would slot into `rollUserCycle` AFTER the grant as a
   compensating `ADJUSTMENT` under its own `CreditCycleEvent` kind (never by shrinking
   the grant — `lifetimeGrantedCredits` would lie — and never by writing `balanceCredits`
   directly, which kills reconciliation).
2. **A banked balance survives lapse and resubscribe.** Cancel holding 100, return a year
   later, they are still there and spendable at that day's COGS. Unreachable under expiry.
   While lapsed they are dormant, not spendable (`debitCredits` short-circuits on a
   non-metered plan) — and there is no UI saying so.
3. The original "no dated buckets needed" note still holds *today*, because nothing
   expires so consumption order never matters. It stops holding the moment a cap or an
   inactivity expiry is added — both need to answer *which* credits die first, which is
   the dated-bucket schema change the original decision was trying to avoid.

End-of-cycle dumping is no longer a concern: there is no reset to dump before.

### SPLIT — plan expires, packs stay (2026-09-18)

Owner asked for Higgsfield's rule: unused credits that come with the plan die
at the end of each billing cycle; purchased credit packs stay.

- Unused PLAN leftover (`CYCLE` / `PLAN_UPGRADE` grants) expires at the
  boundary. The driver expires then grants in the same transaction.
- Purchased packs (`TOPUP`) and the trial grant (`TRIAL`) do not expire.
- Existing live balances are grandfathered as purchased
  (`planBalanceCredits` defaults to 0) so the 2026-07-31 rollover promise is
  not clawed back.
- Spend is plan-first. A refund restores packs first so a mixed spend cannot
  convert packs into expiring plan credits.
- `expireCycleCredits` remains operator-only and still zeros the entire
  balance, packs included. The cron calls `expireUnusedPlanCreditsInTx`.

## Q3 — Debit timing

> "Debit at schedule, refund on failure"

- Credit is deducted when the post is SCHEDULED.
- If the publish PERMANENTLY fails, the credit is refunded.

Design consequences:
- No reservation/hold table needed — simpler than the escrow reservation pattern.
- BUT refund correctness is now the hard part. Required: idempotency keys on both the
  debit and the refund so a retry cannot double-refund; a clear definition of
  "permanently failed" (distinct from a transient failure that will auto-retry); and a
  rule for user-caused failures (revoked token, deleted account) — refund or not?
- The worker DOES need to participate (it observes the failure), so the credit module
  must be Prisma-only. `worker/index.ts` already violates the Next.js boundary in 12
  places; do not add to it.

## Q4 — Role of the Google Sheet

> "sheet replaces autoposting for pro and max plan
> for lite it uses postforme still"

- **PRO and MAX:** the Sheet REPLACES auto-posting. Scheduling writes to the Sheet.
- **LITE:** keeps auto-posting via Post-for-Me (PFM).

So both paths stay alive and must be maintained in parallel, split by plan tier. The
publish pipeline (worker processor, provider adapters, `PostTarget`, retry/reauth) is
NOT retired — it still serves LITE.

⚠️ **`LITE` does not exist in the codebase today.** The current plan set is
PRO / MAX / ULTRA / ADMIN (plus `trialing`). This answer introduces a tier that must be
created, and leaves ULTRA's fate unstated. That is the subject of Q5.

Sheet target (owner-provided):
`https://docs.google.com/spreadsheets/d/1zHN6qrYeL0CSFwTs3zXiVaFRIz76lptL_zdwzabgS4Y/edit?gid=523328449`
— **not yet readable.** The Google Drive connector session expired and disconnected.
Google Sheets access is entirely NEW: no `googleapis` SDK (all Google calls are
hand-rolled `fetch`), no `spreadsheets` scope, no service account. Only `drive.readonly`
and `youtube.*` are consented today, and adding a scope invalidates the sufficiency of
every existing Drive grant with no column tracking which scopes a grant holds.

## Q5 — Tier lineup

> "LITE / PRO / MAX, ULTRA folded into MAX"

- Three tiers: **LITE**, **PRO**, **MAX**.
- Today's **ULTRA is folded into MAX** — existing ULTRA customers migrate to MAX.
- `LITE` must be ADDED to the plan enum (does not exist today).
- Open: do migrated ULTRA customers keep any ULTRA-only managed features they pay for
  today? Not yet asked.

## Q6 — Insufficient balance

> "Block, with an upsell to buy top-ups"

- Scheduling is **REFUSED** at insufficient balance, with a buy-credits prompt.
- **No overdraft. No auto-purchase. No pending-charge state.**
- Never deliver unpaid work.
- UI consequence: the block must be visible BEFORE the user composes a post, not only
  when they press Schedule.

## Q7 — Monthly allotments

> "lite is 0, pro 100, max 500"

| Tier | Credits / month |
|------|-----------------|
| LITE | **0** |
| PRO  | **100** |
| MAX  | **500** |

## Q8 — Is LITE credit-metered?

> "LITE isn't credit-metered at all"

- **Credits apply to PRO and MAX ONLY.** LITE never sees a credit balance.
- LITE keeps posting via **Post-for-Me** under the **existing plan limits** — the old
  quota path stays alive for LITE and must keep working.
- Consequence: **two metering systems coexist by design.** Old plan quota for LITE;
  Hyper Credits for PRO/MAX. Both must be maintained and tested. Do not delete the
  existing quota path.
- Therefore LITE's "0 credits" is NOT a zero balance that blocks posting — LITE is
  simply outside the credit system. A credit check must never run for a LITE user.
- Reminder: `incrementPostUsage` is a **no-op** with two live call sites. If LITE's
  existing quota enforcement depends on it, LITE is currently NOT being metered at all
  and that needs its own fix. **Verify before assuming LITE's old path works.**

---

## Locked constraints from the current-state map

- **No chokepoint for scheduling.** 43 `ScheduledPost` write sites across 27 files; 7
  create rows. An external destination needs interception at **14 points** (6 create +
  8 mint/enqueue), 3 of which hand-roll an identical 5-line enqueue sequence.
  **Therefore: build one shared scheduling layer FIRST, migrate all 14 onto it, then add
  the Sheet destination.** Do not thread a destination through 14 call sites.
- **Reuse the escrow ledger shape for credits:** `EscrowAccount` + `EscrowLedgerEntry`
  (`prisma/schema.prisma:6689`/`:6767`) — append-only signed integer entries, unique
  `idempotencyKey`, cached-but-derivable balance, `version` optimistic CAS, `onDelete:
  Restrict`, kill switch. It fails CLOSED.
- **Do NOT reuse the other metering.** The Redis budget guards and `meterUsage` fail
  OPEN and are documented as lossy. `incrementPostUsage` is an outright **no-op with two
  live call sites that look like real quota debits** — a credit system wired into it
  would debit nothing.
- **Worker boundary:** `worker/index.ts:191` imports `lib/plan.ts` (pulls `next/server` +
  `next-auth`), and all 11 worker entry files import `lib/alerts/wrappers.ts` (pulls
  `NextResponse`). Any credit check the worker performs must live in a Prisma-only module.
- `worker/index.ts` is untestable by import (top-level BullMQ Workers + cron
  registration), so the repo mirrors its logic in tests — and that pattern is how a real
  lock bug shipped green once. Prefer extracting importable modules over adding to it.

---

## Q9 — Sheet scope

> "One shared internal sheet, staff-only"

- **ONE** shared spreadsheet — the owner's linked sheet — holding every PRO/MAX
  scheduled post.
- **Staff-only. Customers never get access to it.** No per-user sheets, no per-user tabs.
- Consequence to resolve (Q10): PRO/MAX customers therefore have **no visibility of
  their own scheduled posts via the Sheet**, so Ripple's own UI must remain their view.
- Because it is one file with no per-tenant boundary, the Sheet is an INTERNAL
  fulfilment queue, not a customer deliverable. Never link a customer to it, and never
  put another customer's data in a row a customer could be shown.
- Sheet id must still be **configuration, not a hard-coded literal** — one shared sheet
  today does not justify baking the id into code.

## Q10 — What PRO/MAX customers see after handoff

> "Same UI, unchanged wording"

- PRO/MAX customers see the planner **exactly as today**. They are NOT told a human is
  involved. No new status, no handoff wording.
- Owner's decision, made with the trade-off stated: the risk is that this is the same
  shape as the "post says it's on its way but nothing will publish it" defect fixed in
  `16a96fa6` this session. Difference: a human genuinely WILL post it. **A missed
  handoff is invisible to both the customer and the owner** — so internal alerting on
  stale Sheet rows is the mitigation, not customer-facing copy.

---

## Q11 — Auto-editing UI — ⛔ SUPERSEDED, DO NOT BUILD THIS

**The owner reversed this within the same session. See Q12 below for the live spec.**
Kept only as a record of what was rejected: the three tabs are NOT going on the planner
slide-out, and the editing flow is NOT part of the post planner.

> "For the auto-editing feature it should be on the slide-out when the creator posts.
> There should be:
> - a tab for Finished Post
> - a tab for Finished Post Google Drive Link
> - a tab for Dragging in Ingredients
> For Ingredients it'd just be images, videos, sound effects, etc. for that video. Once I
> drag that in it's sent to the editor and then they get charged for the credit for the
> editing."

**Location:** the creator's POST slide-out (the planner slide-out used when posting) —
NOT a new page.

**Three tabs:**
1. **Finished Post** — an already-finished video, uploaded directly.
2. **Finished Post Google Drive Link** — an already-finished video supplied as a Drive
   link (Drive ingestion already exists; reuse it, do not build a second path).
3. **Ingredients** — a drag-and-drop area for the RAW MATERIALS of one video: images,
   videos, sound effects, etc.

**Billing trigger:** dropping ingredients in sends the bundle **to the editor**, and
**that** is what charges the **4-credit EDIT** rate (`CREDIT_RATE_VERSION` 1,
`EDIT = 4`). Tabs 1 and 2 are finished posts and therefore are NOT edit-charged — they
are only ever the 1-credit POST charge when scheduled.

### Open questions this raises — ASK, do not assume
- Is "the editor" a human/VA queue, or an automated pipeline? This decides whether the
  4-credit charge is a handoff fee or compute, and whether it can fail (and thus refund).
  Given Q4/Q9 route PRO/MAX to a **staff-only Sheet**, the editor is PLAUSIBLY the same
  human fulfilment queue — but that is an inference, NOT confirmed.
- Is the 4 credits charged **per ingredient drop**, per resulting video, or per edit
  request? "4 credits for editing" implies per edit, but a creator dropping ingredients
  three times must not be charged 12.
- Is the edit charge refundable if the editor never delivers? Ties directly into the
  undefined "permanently failed" rule.
- Do ingredients count toward storage limits, and are there size/count/type caps?
- Does an ingredient drop create a `ScheduledPost` row immediately, or a pre-post
  artifact that becomes one once the edit comes back?

---

## Q12 — Editing marketplace (LIVE SPEC, supersedes Q11)

Owner, 2026-07-30. This replaces the slide-out design entirely.

### 12.1 An editor side ALREADY EXISTS — extend it, do not rebuild
> "There's already an editor side built. I think it's only on Ultra Pando. Stop getting
> it to only Ultra and allow it for Pro and Max users."

- **Find the existing editor implementation and its plan gate before writing anything.**
- It is currently restricted to **ULTRA**. Open it to **PRO and MAX**.
- ⚠️ Reconcile with Q5: ULTRA is being folded into MAX. So the gate becomes PRO + MAX
  (+ ULTRA while ULTRA rows still exist). LITE is NOT included.

### 12.2 Crowdsourced, first-to-claim
> "editors on their dashboard get video requests that they can take. Whoever takes it
> first gets their request and then it's their job to work on the video. The video is
> sent to all the editors and whoever takes the job is the one that actually does the
> editing."

- A request **fans out to ALL editors**; the **first to claim it owns it**.
- This is a **race** — claiming MUST be atomic. Two editors clicking simultaneously must
  not both get the job. Use a conditional update / CAS on the claim, not read-then-write.
  (The escrow/credits CAS pattern is the in-repo precedent.)
- Needs an unclaim/timeout story: what happens to a claimed job the editor abandons?
  **Not yet specified — ask.**

### 12.3 A reference video is REQUIRED to send
> "the creator needs to have a reference video attached to the row, like the video row,
> or else they won't send it."

- Hard precondition: **no reference video ⇒ the request cannot be sent.** Enforce
  server-side, not only in the UI.

### 12.4 Notifications both ways
> "the creator and also the editor should get notified when they get videos and stuff and
> when the editing is done."

- Editors notified when a new request is available.
- Creator notified when the edit is delivered.
- Presumably also: editor notified on claim confirmation. **Channel unspecified**
  (in-app / email / both) — ask.

### 12.5 A SEPARATE PAGE, not the post planner
> "I changed my mind about having it on the slideout for post planner. Make this a
> separate page where creators have to drag in their videos like ingredients and then
> make a request per video with the reference video attachment. It should not be a part
> of the post planner."

- New standalone creator page. Drag in ingredients, attach a reference video, submit
  **one request per video**.
- **Do NOT touch `components/posts/PlannerSlideout.tsx`** (4,074 lines) for this.

### 12.6 Return path: "Add to Post Planner"
> "Once a video comes back, though, there's a button on the video row on the editing side
> where the creator can add this video to Post Planner. When they hit that button it
> creates a new row in Post Planner. The creator needs to choose a campaign that it's a
> part of on the editing page. Once they click Add it creates the video in Post Planner
> with the campaign, the reference video, the caption, and everything."

- Delivered video ⇒ a button on its row on the editing page.
- Creator **picks a campaign on the editing page** (required).
- "Add" **creates a new Post Planner row** carrying campaign + reference video + caption
  + everything.
- ✅ **This MUST go through `lib/scheduling/create.ts`** (the shared layer built in
  `919b2eff`) — it is a 7th `ScheduledPost` creator and must not become a 15th
  un-migrated call site.
- Reuse the existing campaign picker: `postableCampaigns` in `PlannerSlideout.tsx:511`
  filters to own + partnered brand campaigns. Same rules apply here.

### Billing (carried from Q1/Q11)
- **4 credits** for the edit, at `CREDIT_RATE_VERSION` 1 (`EDIT = 4`).
- The **1-credit POST** charge remains separate and happens when the resulting post is
  scheduled — so an edited video that gets posted costs 4 + 1.
- Charge point is now the **request submission**, not a drag gesture. Safer: a drag is
  easy to do accidentally, an explicit "make request" is not.

### Still unanswered — ASK before building these parts
1. Who are the editors? Existing Ripple users with a role, or a separate account type?
   Does the existing editor side already answer this?
2. Are editors PAID for the job, and by whom? If the creator's 4 credits fund an editor
   payout, this touches the escrow/payments epic and the CA escrow-licensing exposure
   (task #37 — `PAYMENT_MODE` must NOT be flipped).
3. Abandoned/claimed-but-undelivered jobs: timeout, reassignment, refund?
4. Is the 4 credits charged per request (recommended) — and refunded if no editor ever
   claims it?
5. Notification channel: in-app, email, or both?
6. Ingredient limits: size, count, allowed types, storage accounting?

---

## Q13 — Editors are PAID per job, by Ripple

> "Paid per job, Ripple pays them"

- Ripple pays the editor a **rate per completed job**. The creator's **4 credits** are
  Ripple's revenue for that job.
- This is the highest-risk decision in the epic. Build order is therefore
  **non-negotiable**: ship the job/claim/delivery flow FIRST with earnings merely
  RECORDED, and put the actual money movement behind a flag that is OFF until the owner
  turns it on. Do not couple the two.

### An important legal distinction — do not conflate this with the escrow block
Task #37 blocks flipping `PAYMENT_MODE` because of verified **CA escrow-licensing**
exposure. That exposure is about **holding a brand's funds** on behalf of a creator —
Ripple as intermediary. **Paying an editor out of Ripple's OWN revenue for services
rendered is not escrow**; it is an ordinary contractor payment. So this feature is NOT
automatically blocked by #37.

What it DOES need, and none of it is optional:
- A payout rail. Wise and PayPal rails already exist — **reuse them; do NOT route editor
  pay through the escrow tables.** Editor pay must not touch `EscrowAccount` /
  `EscrowLedgerEntry`; those model brand-funded creator earnings and mixing the two
  corrupts both audits.
- Contractor tax handling. US editors crossing the annual reporting threshold need
  1099 treatment; non-US editors are a separate matter. **Owner/counsel decision — flag,
  do not implement a guess.**
- An earnings ledger for editors, separate from both credits and escrow.
- ⚠️ **`PAYMENT_MODE` still must NOT be flipped.** Do not let editor payouts become the
  reason someone flips it.

### Consequence for the credit engine
An editor being owed money on delivery means the creator's 4-credit debit and the
editor's payable are two halves of one transaction. Prefer: debit the creator at request
time (already the Q3 rule), record the editor payable only on **verified delivery**, and
keep the refund path (Q14) authoritative over both.

---

## Q14 — Unclaimed and abandoned jobs

> "Auto-refund on timeout, both cases"

- **Nobody claims within the window** ⇒ request cancelled, **4 credits auto-refunded**.
- **Claimed then abandoned past a deadline** ⇒ job returns to the pool first, and if it
  still goes stale, cancel + auto-refund.
- Two timers + a sweep. Windows not yet specified — proposed defaults **24h to claim,
  72h to deliver**; confirm with owner before shipping.
- ⚠️ The existing pool has **NO unclaim/release path at all** (see below), so this is new
  behaviour, not a config change.
- Refunds must be **idempotent** — the sweep will retry. `refundCredits` already enforces
  a per-reference bound and returns a typed `NOTHING_TO_REFUND`; reuse it, do not
  hand-roll.

---

## 📍 Existing editor system — recon findings (read `editor-system-current-state.md` for detail)

**Two subsystems already exist, layered — the "assignment vs pool" question was a false
dichotomy:**
- `EditorAssignment` — assignment-based, **already open to every plan** (no plan check at
  `app/api/posts/[id]/route.ts:2844`).
- `EditTask` + `lib/editor/pool.ts` — a genuine **first-to-claim pool**, added as an
  explicitly "ADDITIVE ULTRA-only layer" (`lib/editor/pool.ts:5`). Lifecycle
  `AVAILABLE / CLAIMED / SUBMITTED / DONE / VOID` (schema `:6051`).

**The claim is already atomic — REUSE IT, do not rebuild.** `acceptEditTask`
(`lib/editor/pool.ts:255-267`) is a real `updateMany` CAS on
`(status=AVAILABLE, editorUserId=null, brandId)`; the loser matches 0 rows and gets a 409.
Submit uses the same pattern. This is the strongest code in the area.

### ⚠️⚠️ The trap that would have wasted the entire build
`pool-mint.ts:50` gates on plan, but **`pool-mint.ts:45` ALSO requires
`ultraScriptDroppedAt != null`** — which is NULL on every non-ULTRA row (**0 rows in
production have it**). So **opening only the plan gate ships a feature that does
absolutely nothing.** Both conditions must change together. There are **5 gate sites
deciding pool entry, 2 downstream sites that swallow the output**, plus 8 org/role and 5
admin sites — the full list is in the recon doc and completeness matters here.

### ⚠️ BLOCKING architectural constraint (Q15 resolves it)
All three CAS statements are **`brandId`-scoped**, and `lib/team/provision.ts:224`
**forbids an editor from holding staff seats in multiple orgs**. Therefore **per-brand
pools cannot produce a marketplace** — a global or platform-org-scoped pool is required.
`isPlatformOrgId` is already special-cased at `lib/editor/assignments.ts:115`.

### `EditTask` cannot serve Q12 as-is
It is `@unique` on `scheduledPostId` — **1:1 with an existing planner row**. Q12.5
requires the request page to be OUTSIDE the planner, and nothing models an ingredient
bundle. **Verdict: extend the pool + add one new entity pair** (`EditRequest` /
`EditRequestAsset`), copying the CAS verbatim.

### Production reality (read-only, 2026-07-30) — this changes priorities
| Fact | Value |
|---|---|
| Editors in the pool | **2 — and in 2 DIFFERENT orgs, 1 seat each** |
| `EditTask` rows ever created | **0** |
| ULTRA users | **0** |
| MAX users | 139 (**135 trial-created**) |
| PRO users | **1** |
| FREE / ADMIN | 12 / 3 |
| Posts with a reference video | **42 of 4,462 (0.9%)** |

Consequences:
- The pool has **never executed in production**, so its semantics can change with **zero
  migration risk**.
- **Q5's "fold ULTRA into MAX" is a no-op** — there are no ULTRA users to migrate.
- ⚠️ **Q12.3's hard reference-video precondition would block ~99% of existing posts.**
  On a new dedicated page the creator attaches one deliberately, so this is probably
  fine — but it must be a first-class part of the page's flow, not a late validation
  error, or the feature will feel broken.
- Editors are **not paid anywhere today** — six docblocks assert the pool is MONEY-FREE.
  Q13's per-job pay is therefore **greenfield**, which is exactly why it goes behind a
  flag with earnings recorded first.
- `CREDIT_RATE_VERSION` / `EDIT = 4` exist only on the **unpushed V2 branch**, not `main`.

---

## Q15 — Editor scope and provisioning

> "Editors on their side should be able to join the brand but also just edit in general
> for all creators on Ripple. It should be an option for them. If they sign up for Ripple
> through the editor signup, then yes it should just be the default. They can edit for
> everyone on Ripple. Editors should only be added in admin"

- An editor can be **brand-scoped**, **global (all Ripple creators)**, or **both** — it is
  an **option the editor holds**, not a fixed property. So editor scope is a settable
  field, and the per-brand-only CAS scoping must generalise.
- An editor who arrives via the **editor signup path defaults to GLOBAL** — able to edit
  for everyone on Ripple.
- **Editors are only ADDED IN ADMIN.** Admin provisioning is authoritative: no self-serve
  path may grant editor status on its own.
- Reconciling the two statements: a person may REGISTER (an org registration link for
  `EDITOR`/`VA`/`MANAGER` already exists, schema `:4248`), but the **grant of editor
  status happens in admin**. Registration is a request, not an entitlement.
  ⚠️ Flagged as an inference — if the owner meant a fully self-serve editor signup that
  auto-grants, this is wrong. Ask before building any auto-grant.
- Consequence: `lib/team/provision.ts:224`'s one-org-per-editor rule must not block a
  global editor. A global editor is not "in every org" — scope must be a separate
  dimension from org seat membership, or the marketplace cannot exist.

---

## Q16 — Edit pricing and editor pay

> "Lower editor pay to fit 4 credits"

- **Editing stays at 4 credits, out of the SAME plan allotment.** No separate edit
  balance, no per-tier edit cap, no add-on purchase.
- **Editor pay must be set low enough that 4 credits is profitable.**
- The `$15.00/job` figure in the domain core was an agent placeholder, NOT an owner
  number. **It must come down.** Keep it a single configurable constant so the rate
  changes without a code change.
- ⚠️ Risk stated to the owner and accepted: with **2 editors in production**, a rate low
  enough to fit inside 4 credits may not attract claims — and an unclaimed job just
  times out and auto-refunds (Q14), so the feature would quietly do nothing. Watch claim
  rate as the leading indicator.
- ⚠️ **The actual rate is still underdetermined** — it depends on the dollar value of a
  credit, which depends on plan pricing, which is not yet specified. Until then the
  constant is a placeholder and any margin claim is unverified.

### The arithmetic that forced this question (keep it — it will resurface)
PRO = 100 credits ⇒ **25 edits/month**. MAX = 500 ⇒ **125 edits/month**.
Editor cost per seat per month = 25 × rate (PRO), 125 × rate (MAX).
At $15/job that is **$375** and **$1,875** — untenable unless plan prices exceed them.
So: `rate < (plan price ÷ max edits per month)`, with margin. Any future change to
allotments (Q7) or edit price (Q1) re-opens this.

### DECIDED (agent, 2026-07-31) — $2.00/job, as a decided default
`EDITOR_PAY_RATE_VERSION = 2`, `EDITOR_PAY_RATE_CENTS_V2 = 200` ($2.00/job) —
`lib/editor/earnings.ts`. The owner has not set plan pricing and declined to be asked
again, so this is a **decided default, not a derived number**.

Applying the arithmetic above: at $2.00 the editor cost per seat per month is **$50**
(PRO) and **$250** (MAX), against $375 / $1,875 at $15. `EDITOR_PAY_RATE_CENTS_V1 =
1500` is retained and never edited, so historical v1 accruals never re-price;
`editorPayCents` answers both versions and throws on any other.

⚠️ **Any margin claim remains unverified until plan pricing exists** — the bullet above
is not resolved by this, only unblocked. $250/month of editor cost on a MAX seat is only
"profitable" if MAX is priced meaningfully above it, which is still unknown. Revisit the
moment Q5/Q7 pricing lands.

⚠️ The Q16 risk bullet still stands and this decision makes it sharper: **$2.00/job with
2 editors in production** may simply not attract claims, in which case every request
times out and auto-refunds (Q14) and the feature quietly does nothing. Claim rate is the
leading indicator to watch, not editor headcount.

### DECIDED (owner, 2026-08-08) — 3.5 credits/edit, and **1 credit = $1 USD**

Three owner sentences, verbatim, in the order they arrived:

1. *"look at the credit system, it should cost 4 credits to edit and ripple takes a .50
   credit cut."*
2. *"when the user pays it should just give 3.5 credits per vid it doesnt have to send .5
   credits to the platform I dont think right?"*
3. *"Editor should get credits and then the credits can be withdrawn as money. **One
   credit is $1 USD**."*

Together these close the open question the 2026-07-31 entry above could not: the dollar
value of a credit. The whole edit economy is now fixed:

| | credits | cents | where |
|---|---|---|---|
| creator is charged | 4 | 400 | `RATE_TABLE_V1.rates.EDIT` — **unchanged** |
| editor accrues | 3.5 | 350 | `EDITOR_PAY_RATE_CENTS_V3` |
| Ripple retains | 0.5 | 50 | nowhere — it is the DIFFERENCE |

**The 0.50 is IMPLICIT MARGIN, not a transfer.** Sentence 2 is explicit that nothing is
sent to a platform account, so there is no house `CreditAccount`, no platform ledger
entry, no `rippleCut` column and no second rate on the debit side. The creator's ledger
still shows exactly one integer `DEBIT` of 4 credits.
`rippleRetainedCentsPerEdit(payVersion, rateVersion)` computes the margin as a
subtraction when a human asks, and writes nothing.

**No fractional-credit type was needed, and the ledger's integer contract is intact.** At
100 cents per credit, 3.5 credits is exactly 350 cents, and a cent already *is* a
credit's subunit. So `EditorEarning.amountCents` (an `Int`) expresses every figure in the
design exactly: no fixed-point type, no rounding rule, no remainder to allocate, no
float, **no migration**. `lib/credits/rates.ts` keeps its "always a positive integer"
contract because the fraction never becomes a rate.

*Rounding rule, stated once for the future:* if a rate is ever not expressible in whole
cents, round the **editor's** share DOWN to a whole cent and let **Ripple absorb the
remainder** — Ripple's take is defined as what is left after the editor is credited.
Never "whoever". No such rate exists today and nothing in the module divides.

**Versioning.** `EDITOR_PAY_RATE_VERSION = 3`. v1 ($15.00) and v2 ($2.00) are retained
and untouched, so every historical accrual still reports what it was worth when it was
earned — pinned through the live accrual path, not just the pure function
(`lib/editor/__tests__/editor-credit-economics.test.ts`). `EDITOR_PAY_RATE_CENTS_V3` is a
frozen literal `350`, **not** `creditsToCents(3.5)`: a published rate that recomputed
itself would silently re-price history the day a new rate table lands. The derivation
(4 × 100 − 50 = 350) is pinned in `lib/editor/__tests__/pay-rate.test.ts` instead, so
changing the edit price or the credit's cash value turns that test red and forces a
deliberate v4.

`CREDIT_CENTS = 100` lives in **`lib/credits/cash-value.ts`** — the one named
credits↔money bridge. It is deliberately NOT versioned: nothing stamps it (unlike
`CreditLedgerEntry.rateVersion` / `EditorEarning.rateVersion`), and every figure derived
from it is frozen into a versioned pay constant at the point of derivation.

#### ⚠️ OPEN — the other half of "$1 a credit" lives in Stripe and cannot be checked here
A credit is only worth $1 if credits are **sold** at $1. Every price in this product is a
Stripe price id behind an env var, by deliberate design (`lib/credits/packs.ts`: "the
money lives in Stripe, and a dollar figure duplicated here would be a second source of
truth"). So the code can state face value and cannot verify sale price:

- credit packs of 100 / 300 / 750 credits imply **$100 / $300 / $750**;
- PRO's 100-credit and MAX's 500-credit monthly allotments (Q7) imply **$100 / $500 of
  face value per month**;
- worst-case editor cost at $3.50/job is **$87.50** (PRO, 25 edits) and **$437.50** (MAX,
  125 edits), i.e. a 12.5% margin *on credits spent on editing*.

**If PRO sells for less than $100/month, credits go out below face value and that margin
is illusory.** Needs the owner to confirm plan and pack pricing against $1/credit. The
arithmetic is encoded in `pay-rate.test.ts` so it re-opens on any allotment or edit-price
change rather than rotting in prose.

#### ⛔ NOT BUILT — "withdrawn as money"
Sentence 3's first half describes a **withdrawal**, which is money movement.
`lib/editor/earnings.ts` remains "RECORDED, NEVER PAID" (Q13) and gained no money
capability. A withdrawal is its own reviewed lane: it would run through the existing
flag-gated rail (`lib/editor/payout.ts` + `EDITOR_PAYOUT_ENABLED`, currently the
admin-triggered `/api/admin/editor-earnings` POST), and what is missing is an
editor-initiated request, a stored payout destination (deliberately absent today — the
W-9 / 1099 question in Q13 is unresolved), a minimum-withdrawal threshold, and a
balance/withdrawn split on `EditorEarning` (its `status` CHECK constraint currently
bounds it to RECORDED/PAID/FAILED).

---

## ⚠️ Build constraints discovered during the scheduling refactor (`919b2eff`)

These came out of the shared-layer work and MUST shape the Sheet unit.

1. **A Sheet-bound post will be auto-published unless its destination is PERSISTED.**
   `resolvePublishDestination` is invisible to every recovery sweep. A post routed to
   `EXTERNAL_SHEET` needs a **persisted, sweep-excluded marker** — otherwise
   `recoverOverdueScheduledPosts` drags it back onto the publish queue within a minute
   and auto-publishes it to the platforms. This is the single most dangerous failure
   mode in the V2 design: a PRO/MAX post meant for staff handoff would silently post
   itself. Every sweep predicate must be audited against the new destination.
2. **Two hook call sites run INSIDE a transaction**, and one runs under an **advisory
   lock with a 10s timeout**. A credit debit placed there must not perform slow I/O.
3. **Two scheduling origins are worker-cron-driven.** A naive per-row debit would charge
   users for rows created by a cron/digest, not by a human action. Debits must key off
   deliberate user intent.
4. **Upstream compensating deletes exist**, so a debit must be reversible.
5. `enqueuePostReminder` is deliberately **un-`catch`ed** at all three enqueue sites — a
   Redis blip throws AFTER the job is queued. Preserved on purpose.

### Pre-existing bugs found and deliberately NOT fixed in the refactor
- `app/api/posts/draft/route.ts:113-117` claims the post quota is enforced "via PATCH
  `/api/posts/[id]`" — **there is no such call.** Attaching a video to a draft shell
  appears to **bypass the daily quota entirely.** This matters directly for LITE, whose
  metering is the old quota path (Q8).
- `incrementPostUsage` is a **documented no-op** still called at both post routes.
- `dispatchDriveImportedPost` in `worker/index.ts` has **no try/catch around its
  enqueue**, unlike the two Vercel sites; a reminder failure propagates after
  `publishJobId` is already committed and the job queued.

---

## Q17 — ULTRA is DELETED, not folded (owner, 2026-07-30)

Owner, verbatim:

> "For the Ultra plan that shouldn't even exist. That's what I mean when I said
> I wanted to combine them, because the Ultra legit, I just want to implement it
> in Pro and Max."

**This REVERSES the reading in the tier-restructure report.** That report asked
whether MAX should be kept OUT of the ULTRA managed-service entitlements. The
answer is the opposite: ULTRA ceases to exist as a plan, and **its entitlements
are implemented in PRO and MAX**.

### Resulting tier model

| Plan | Credits/mo | Posting rail | Editing | ULTRA entitlements |
|------|-----------|--------------|---------|--------------------|
| LITE | 0 (not metered) | Post for Me | no | no |
| PRO  | 100 | Google Sheet | yes (4 cr) | **yes** |
| MAX  | 500 | Google Sheet | yes (4 cr) | **yes** |
| ADMIN | n/a | n/a | n/a | n/a |
| FREE | n/a — computed terminal state (lapsed trial / coaching / Stripe lapse), NOT a purchasable tier |

PRO and MAX are differentiated by **credit volume only**, not by feature access.

### What this does to the three "inversions"

The tier agent correctly refused a naive fold because three ULTRA checks are
RESTRICTIONS, not grants. With ULTRA deleted, each resolves differently:

1. **Warmup-bot restriction** — ULTRA was BLOCKED from the warmup bot (VAs did
   it). Deleting ULTRA deletes the restriction. PRO/MAX keep the warmup bot.
   Do NOT "fold" this — folding it would disable the warmup bot for all 139
   MAX users. Just remove the ULTRA branch.
2. **`preserveUltra`** — existed to stop Stripe sync downgrading an
   operator-granted ULTRA. With ULTRA gone it is dead code. Safe: **0 ULTRA
   users in production.**
3. **Portfolio waiver** — ULTRA got portfolios free (~$50 value). ⚠️ **OPEN —
   real money.** Granting it to PRO+MAX hands free portfolios to the **83
   non-subscribed MAX rows**. NOT implemented pending owner answer.

### Migration posture

Production `Plan` enum is `FREE, PRO, ULTRA, ADMIN, MAX` with **0 ULTRA rows**.
Postgres cannot `DROP` an enum value in place; it requires recreating the type.
**Recommendation: keep `ULTRA` in the DB enum as an unreachable tombstone**,
remove it from the app-level `Plan` union, every gate, the admin PATCH options
and all UI. Zero rows means zero migration risk; recreating the enum type across
every FK-bearing table is real risk for zero user-visible gain. Revisit only if
the tombstone causes concrete confusion.

Blocked-on-owner: the portfolio waiver (item 3 above).

---

## 2026-07-31 — Pricing decisions (owner, locked)

New section rather than an edit to the Q&A above: the historical Q1–Q17 record
what was asked and answered on 2026-07-30 and should stay as written. These are
today's additional owner decisions. **Where they touch an earlier answer, they
supplement it; nothing above is retracted.**

### P1 — The tiers SOLD are LITE / PRO / MAX, at these prices

| Tier | Monthly | Yearly per-month | Billed yearly |
|------|---------|------------------|---------------|
| LITE | $49     | $40.83           | $490          |
| PRO  | $129    | $107.50          | $1,290        |
| MAX  | $349    | $290.83          | $3,490        |

Implemented in `lib/pricing-display.ts` (`PRICING`, `MONTHLY_LIST_PRICE`).

### P2 — Annual = 2 months free, as a RULE

Pay for 10 months, get 12. Every yearly figure is DERIVED from the monthly list
price (`ANNUAL_MONTHS_CHARGED = 10`, `annualise()`); none is hand-written.

This exists because the previous scheme hard-coded three unrelated yearly
literals and had silently drifted to a DIFFERENT discount per tier — Pro was
~29% off, Max ~20%. There was no rule to violate, so nothing detected it. A
test asserts `yearlyTotal === monthly * 10` for all three tiers.

### P3 — FREE is confirmed internal-only

Confirms and hardens Q17's "computed terminal state … NOT a purchasable tier".
FREE is never sold, never displayed on a pricing surface, and means "no active
subscription" → no access. Lapsed trials and non-payers land there exactly as
they do today.

Mechanism: `SOLD_TIERS` / `SoldTier` (lib/pricing-display.ts) enumerate only
lite/pro/max, and every display record is keyed by `SoldTier`, so putting FREE
back on a pricing surface is a **compile error** rather than a review catch.
`PLAN_FEATURES` swapped its `free` column for `lite` for the same reason.

FREE remains a first-class row in `PLAN_LIMITS` — it is what `effectivePlan`
returns for a lapsed trial and what `lib/team/provision.ts` puts coaching
accounts on, and `canCreatePost`/`canCreateCampaign` must resolve limits for it.
Internal-only is not the same as deleted.

### P4 — No migration of existing users

Nobody is auto-charged, nobody is grandfathered onto a special path, nobody is
moved between tiers. Existing subscribers keep renewing on their current Stripe
prices; the retired ids go in `STRIPE_PRICE_LEGACY_PRO` / `_MAX` and keep
resolving to PRO / MAX. `planForPriceId` matches PRO and MAX **before** LITE so
that introducing a cheaper tier can never capture an id belonging to a higher
one. Both properties are asserted in
`lib/__tests__/stripe-legacy-price-ids.test.ts`.

### P5 — Pre-existing dollar / top-up balances do NOT convert to credits

They stay as dollars. **Do not build a conversion.** No conversion stub was
found in the tree as of this date (searched for dollar→credit conversion helpers
across `lib/` and `app/`); if one appears later, it should be left unbuilt and
raised rather than wired up.

### Still OPEN after today

- **LITE's four numeric caps.** The owner gave LITE a PRICE but never its
  Post-for-Me daily quota. Q8 says only that LITE keeps "the existing plan
  limits", which points at `PLAN_LIMITS` rather than supplying numbers, so the
  fail-closed floor stands and `LITE_LIMITS_ARE_PROVISIONAL` is still `true`.
  ⚠️ **The stakes changed even though the numbers did not:** LITE's marketed
  capability set is now identical to what FREE used to offer, for $49/mo.
- **Q17's "PRO and MAX differ by credit volume only".** Not true of the code
  today — the research agent, AI Video Feedback, Discord/Slack auto-feedback and
  the portfolio waiver are still MAX-only, and Q17 item 3 explicitly leaves the
  portfolio waiver OPEN pending an owner answer. Today's pricing change did NOT
  flatten them; that is a separate, owner-gated unit.
- **The portfolio waiver** (Q17 item 3) — unchanged, still blocked on owner.

---

## Q18 — THE PRICING LADDER (owner, 2026-08-08). SUPERSEDES Q1's post price and Q7's allotments.

> "im willing to increase price to 149 and 349"
> "posting + autowarmup should be coupled together and cost 2 in total and editing cost 4"
> "I keep the normal api posting for all plans and lite is only limited to api posting without
> auto warmup or editing and then the other ones api posting is limited to 70 on pro and 100 on
> max then have option to do the higher quality posting with warmup and thats on the credit
> system, pro includes 1 of those campaigns and max includes 3 of those campaigns"
> "for lite keep it at 40 posts a day on api posting for pro do 60 and for max do 100"
> "70/100 is per day"
> "autowarmup means auto warmup through swello"

### The ladder, as shipped

| plan | price | API posts/day | normal campaigns | boosted included | credits |
|------|-------|---------------|------------------|------------------|---------|
| LITE | $49   | 40            | unlimited        | 0                | 0       |
| PRO  | $149  | 60            | unlimited        | 1                | 90      |
| MAX  | $349  | 100           | unlimited        | 3                | 190     |

Credit costs (rate table **v3**, `lib/credits/rates.ts`, 2026-08-12 — was v2, see below):

| action | credits | why |
|--------|---------|-----|
| premium post (phone-farm warmup + post, COUPLED as ONE action) | **0.5 PER PLATFORM TARGET** | partner charges **$0.20 per PLATFORM**; 0.5 credits ($0.50) per platform is a CONSTANT 60% margin at every fan-out (1 platform = $0.50 revenue/$0.20 cost; 4 platforms = $2.00/$0.80). Was 2 credits FLAT through v2 — see the per-platform pricing section below for the change and why a literal fraction (not a redenomination) was used. |
| edit | 4 | editor is paid $3.50 (`EDITOR_PAY_RATE_CENTS_V3`) — unchanged across v2 → v3 |
| extra boosted campaign, per month | 50 | campaign costs $25/month — unchanged across v2 → v3 |
| API post | **not priced at all** | costs $0; LITE has 0 credits and posts 40/day |

1 credit = $1.00 (`lib/credits/cash-value.ts`, unchanged since 2026-08-08, including through the
2026-08-12 per-platform pricing change — see below).

### TWO FULFILMENT RAILS

- **API rail** — Post-for-Me. Every plan. **Not credit-metered at all.** Bounded only by
  `PLAN_LIMITS[plan].postsPerDay`. This is the DEFAULT for every post.
- **Premium rail** — the partner's phone farm: warm the account up, then post. 0.5 credits PER
  PLATFORM TARGET (was 2 flat through v2), PRO/MAX only, **opt-in per post**
  (`ScheduledPost.premiumRail`).

The rail is resolved in ONE place — `resolvePublishRouting` (`lib/plan/publish-routing.ts`) —
which both the DESTINATION (`lib/scheduling/destination.ts`) and the CHARGE
(`lib/scheduling/hooks.ts`) call, so "went to the partner" and "cost credits" cannot drift.

### NORMAL vs BOOSTED campaigns

`Campaign.fulfilment` (new enum `CampaignFulfilment`). NORMAL = API posting only, costs $0,
unlimited on every plan. BOOSTED = the partner runs it, $25/month. **Every existing campaign
defaults to NORMAL** — the migration adds the column with a default and writes no rows.

### The margin arithmetic — worst case is EDITING

Credits are fungible, so the binding case is a customer who spends the whole allotment on edits
at $0.875/credit. Included boosted campaigns are subtracted BEFORE the credits, because they are
cost the plan carries whether or not a credit is spent.

```
PRO  $149 - $25  (1 boosted) - 90 x $0.875  = $45   -> 30% floor, ~46% realistic
MAX  $349 - $75  (3 boosted) - 190 x $0.875 = $108  -> 31% floor, ~45% realistic
LITE $49  - $0                              = $49   -> 100%
```

What the allotments buy (single-platform premium posts; a post to more platforms costs
proportionally more): PRO 90 credits = 20 fully-premium single-platform videos (0.5 + 4 = 4.5
each) or 22 edits or 180 single-platform premium posts. MAX 190 credits = 42 fully-premium
single-platform videos or 47 edits or 380 single-platform premium posts.

### 📌 A KNOWN LEVER, TAKEN — 2026-08-12: per-platform PREMIUM_POST pricing (rate table v3)

Owner, verbatim: *"Can you make it so that on the user side it's 0.5 credits for each platform
so when they de-select platforms to post on, it charges them less?"* The 40%-margin, flat-2-credit
lever described just above (which the owner had reviewed and kept on 2026-08-08) was superseded
by this: `PREMIUM_POST` moved from **2 credits flat** to **0.5 credits PER PLATFORM TARGET**
(`lib/credits/rates.ts` rate table v3). 1 platform = 0.5 credits = $0.50; the 4-platform ceiling
= 2 credits = $2.00, IDENTICAL to what every fan-out cost under the flat price — nobody who
already posts to all four platforms pays a cent more. `EDIT` (4) and `BOOSTED_CAMPAIGN` (50) did
**not** move.

⚠️ AN EARLIER DRAFT OF THIS CHANGE REDENOMINATED THE CREDIT ITSELF ($1.00 → $0.50, doubling every
other price) SPECIFICALLY TO AVOID A LITERAL FRACTION — reasoning that credits are `Int` columns
end to end and 0.5 would mint a float in a money ledger. The owner overruled it: *"I want a
credit to still be worth $1. Why can't you just change the amount of credits required for each
platform posting?"* The redenomination's premise was also wrong on the merits: the real hazard is
FLOAT ARITHMETIC (`0.1 + 0.2 !== 0.3`), not fractional QUANTITIES — Postgres `numeric` (Prisma
`Decimal`) represents 0.5 exactly. So `CreditLedgerEntry.{amountCredits,balanceAfterCredits}` and
`CreditAccount.{balanceCredits,lifetimeGrantedCredits,lifetimeSpentCredits}` moved from `Int`/
`BigInt` to `Decimal` (migration `20260814130000_credit_amounts_decimal`, applied against 0 rows
in every environment — V2 credits have never shipped) instead of the credit's cash value moving
at all. `CREDIT_CENTS` stays 100; a credit is still worth exactly $1.00.

Consequence worth recording: `PREMIUM_POST`'s per-credit margin is now a CONSTANT 60% at every
fan-out (was 40%–60%, worst at full fan-out, under the flat price) — which makes it the BEST
per-credit return in the table, ahead of a boosted campaign's 50%. Through 2026-08-08 the boost
held that title; it no longer does, and nothing about the boost's own pricing needed to change for
that to become true.

Margin per credit today: premium post 60% > boosted campaign 50% > edit 12.5%.

Related: an extra boosted campaign is priced at **50** credits and not 25. At 25 it would be
break-even ($25 of credit for $25 of cost) and would instantly become the worst thing a credit
can buy — every credit spent on a boost returning $0 of margin while the same credit spent on an
edit returns $0.125. At 50 it returns $0.50/credit.

### ⚠️ THE PROVIDER IS NOT IN THE DOMAIN MODEL

The current phone-farm provider is **Swello** (owner: *"autowarmup means auto warmup through
swello"*). That name appears in this document and in one docblock in
`lib/plan/boosted-campaigns.ts`, and **nowhere else** — not in the Prisma enum
(`CampaignFulfilment`), not in a column, not in a type, not in a route, not in a credit action
(`PREMIUM_POST`). A vendor name in an enum value becomes a migration the day the owner switches
partners, and switching fulfilment partners is a normal event in this business. The repo already
has the object lesson: `autoEdit` was named for a machine pass that never existed and now means
the opposite of what the owner says out loud. User-facing copy may say "warmed up and posted";
it must not say "Swello".

### ⚠️ NOT THE OLD IN-APP WARMUP

`PLAN_LIMITS[plan].warmupsPerDay`, `EngagementSession`, `WarmupTask` and everything under
`lib/va/` are a DIFFERENT, retiring product. Nothing in this unit references or revives them.

### STILL OPEN — needs an owner number or an owner action

1. **The Stripe prices do not exist.** LITE has no price id at all (`planForPriceId` can never
   return LITE today), and the new $149 / $349 prices have to be created in the Stripe dashboard
   before anything can be sold at them. Nobody is re-billed: existing subscribers keep renewing
   on their old prices via `STRIPE_PRICE_LEGACY_PRO` / `_MAX`.
2. **Nothing charges for an extra boosted campaign.** The price (50 credits/month at the time this
   was written; 30 since owner 2026-08-26 — see `lib/credits/rates.ts`) is in the rate
   table, but a RECURRING per-resource charge needs a driver this repo does not have — the credit
   cycle grants, it does not bill.
3. **Nothing can set a campaign to BOOSTED.** No UI, no route. Deliberate: a boost granted
   without being billed is the cost leak this unit exists to close, pointing the other way.
4. **The premium rail has no composer control.** `ScheduledPost.premiumRail` is persisted and
   `POST /api/posts` accepts `premiumRail: true`, but no UI sets it, so every post today takes
   the free API rail.
5. **LITE's `campaigns` and `refreshesPerDay`** on `PLAN_LIMITS` are still agent-chosen.
   Posts/day (40) is the owner's number and `LITE_LIMITS_ARE_PROVISIONAL` is now `false`.
