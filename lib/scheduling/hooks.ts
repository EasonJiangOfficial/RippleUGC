/**
 * Shared scheduling layer — EXTENSION POINTS.
 *
 * This file is where the Hyper Credits engine meets the product. The
 * schedule-time posting charge lives here, and ONLY here, because all seven
 * `ScheduledPost` creators route through `lib/scheduling/create.ts` (see
 * ./types.ts for why that layer exists).
 *
 * ═══ WHAT CHANGED ON 2026-08-08: THE API RAIL STOPPED BEING METERED ════════
 * This module used to charge **1 credit for every scheduled post**, on every
 * credit-metered plan, regardless of how the post was fulfilled. The owner's
 * pricing ladder deleted that charge outright:
 *
 *   *"I keep the normal api posting for all plans and lite is only limited to
 *     api posting … then have option to do the higher quality posting with
 *     warmup and thats on the credit system"*
 *   *"posting + autowarmup should be coupled together and cost 2 in total"*
 *
 * So there are two rails and only one of them is billed:
 *
 *   API RAIL      Post-for-Me. Every plan. **NO CREDITS AT ALL.** Bounded only
 *                 by `PLAN_LIMITS[plan].postsPerDay` (40 / 60 / 100). LITE holds
 *                 zero credits and posts 40×/day, so any credit price on this
 *                 rail would mean LITE could not post — which is why
 *                 `lib/credits/rates.ts` v2 does not price a `POST` action at
 *                 all and `priceCredits("POST")` no longer compiles.
 *   PREMIUM RAIL  the partner's phone farm (warm up, then post), reached
 *                 through the staff Sheet. ONE coupled `PREMIUM_POST` action,
 *                 priced at **0.5 credits PER PLATFORM TARGET** since
 *                 2026-08-12 (was 2 credits flat, regardless of platform
 *                 count — see lib/credits/rates.ts v3). PRO/MAX only,
 *                 OPT-IN per post.
 *
 * ⚠️ THE RAIL IS RESOLVED BY `resolvePublishRouting`, THE SAME FUNCTION
 * `lib/scheduling/destination.ts` USES TO PICK THE DESTINATION. Do not re-derive
 * "is this premium?" from the plan, from the origin, or from the intent flag
 * alone. All three inputs (eligibility, opt-in, Sheet availability) must agree,
 * or a creator pays for a post that auto-published for free.
 *
 * Nothing in this file may import `next/*`, `next-auth` or `@/lib/plan` —
 * see the boundary note in `./types.ts`. `lib/credits/**` is Prisma-only by
 * construction and enforced by its own boundary suite, so importing it here is
 * safe and is what keeps the worker able to load this module.
 */
import { prisma } from "@/lib/prisma";
import { isCreditMeteredPlan, isCreditMeteredUser } from "@/lib/credits/plans";
import {
  debitCredits,
  debitCreditsInTx,
  type DebitRefusalReason,
} from "@/lib/credits/debit";
import {
  refundCredits,
  refundCreditsInTx,
  refundableCredits,
} from "@/lib/credits/refund";
import { acquireCreditAccountLock, type PrismaTx } from "@/lib/credits/tx";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  loadEffectivePlan,
  resolveEffectivePlan,
} from "@/lib/credits/effective-plan";
import { priceCredits } from "@/lib/credits/rates";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { createNotification } from "@/lib/notification-service";
import { loadCampaignBoosted, type PublishDestination } from "./destination";
import type { Plan } from "@prisma/client";
import type { ScheduleIntent, ScheduleOrigin } from "./types";
import { billableBoostedTargetCount, FREE_BOOSTED_PLATFORMS } from "@/lib/swello/free-platforms";

// ═══════════════════════════════════════════════════════════════════════════
// WHAT A POST COSTS, AND WHICH ROWS ARE POSTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `CreditLedgerEntry.refType` for the schedule-time POST charge.
 *
 * ⚠️ LOAD-BEARING FOR REFUNDS. Owner spec Q3 is "debit at schedule, refund on
 * failure", and `refundCredits` computes its per-reference bound over the exact
 * `(refType, refId)` pair the debit was posted against (lib/credits/refund.ts).
 * So the worker's permanent-failure refund MUST use this constant and the
 * `ScheduledPost.id` — any other pair silently refunds nothing
 * (`NOTHING_TO_REFUND`), which looks like success in a log.
 */
export const SCHEDULED_POST_REF_TYPE = "SCHEDULED_POST";

/**
 * The action a scheduled post is billed under, at CURRENT rates.
 *
 * `PREMIUM_POST`, not `POST`. `POST` is a retired v1 action that
 * `lib/credits/rates.ts` no longer prices, so naming it here would not compile —
 * which is the intended safety net, not an inconvenience.
 *
 * ⚠️ THE *v1* LEDGER ROWS STAY `POST`, AND THAT IS CORRECT. Every entry already
 * written carries `action: "POST"` and `rateVersion: 1`, and reprices to 1
 * credit forever. This constant governs only NEW debits.
 */
export const SCHEDULED_POST_BILLABLE_ACTION = "PREMIUM_POST" as const;

/**
 * What ONE premium-post PLATFORM TARGET costs today. Read from the table,
 * never re-typed.
 *
 * ⚠️ THIS IS A PER-PLATFORM UNIT PRICE SINCE RATE TABLE V3 (2026-08-12), NOT
 * A POST'S TOTAL. A whole post's cost is `PREMIUM_POST_CREDITS * targetCount`
 * — see `recordScheduledPostsCreated` below, which is what actually charges
 * it. Any surface that shows this number as "the" premium-post price without
 * multiplying by the selected platform count is showing the 1-platform floor,
 * not the total.
 */
export const PREMIUM_POST_CREDITS = priceCredits(
  SCHEDULED_POST_BILLABLE_ACTION,
  1,
);

/**
 * ⛳ IS THIS POST ON THE PREMIUM (PARTNER) RAIL — i.e. does it cost credits?
 *
 * The ONE question this module asks before charging, and it delegates every
 * part of the answer to `resolvePublishRouting` so the charge and the
 * DESTINATION (`lib/scheduling/destination.ts`) are computed from one rule:
 *
 *   · the plan must be premium-ELIGIBLE (PRO/MAX — never LITE, which has no
 *     credits, nor FREE/ADMIN);
 *   · the post must have OPTED IN (`intent.premiumRail`);
 *   · (2026-08-12) the post's CAMPAIGN must be BOOSTED. Owner, verbatim:
 *     *"premium posts are boosted posts from boosted campaigns enabled, if
 *     it's a normal campaign it shouldnt allow the premium boosted posting
 *     only the api posting"*. `campaignBoosted` is the caller's resolved
 *     answer.
 *
 * ⛔ CORRECTION (2026-08-12). This docblock used to claim that "every caller
 * here resolves it in the SAME read as the plan, so 'went to the partner' and
 * 'paid for the partner' cannot disagree". THAT CLAIM WAS FALSE, and the shape
 * of the falsehood is worth keeping: `campaignBoosted` is OPTIONAL on the
 * intent, and both this predicate and `resolvePublishDestination` fell back to
 * their OWN `loadCampaignBoosted` when a caller had not threaded one. They
 * shared a value only when the caller remembered to pass it — and the four
 * paths that re-resolve a rail for an EXISTING row (promotion, release,
 * reschedule, brand approval) build their intent from the ROW and had nothing
 * to thread. Each issued its own read, so a campaign un-boosted between them
 * routed one way and billed the other.
 *
 * "Callers must remember" is not an invariant. `recordScheduledPostPublishable`
 * now takes the resolved `PublishDestination` as a required argument, so it has
 * no opinion left to disagree with, and THIS function survives only for the
 * create-time charge — which runs inside the caller's transaction with both
 * values threaded from the same request (`POST /api/posts`).
 *
 * Returns false — meaning FREE — for every post that is not on a boosted
 * campaign. Sheet credentials do not affect pricing; new Boosted posts defer
 * their debit to Swello authorization after transport selection.
 */
export function isPremiumRailIntent(
  intent: ScheduleIntent,
  plan: Plan,
  campaignBoosted: boolean,
): boolean {
  return (
    resolvePublishRouting({
      plan,
      premiumRail: intent.premiumRail,
      premiumRailAvailable: true,
      campaignBoosted,
    }) === "EXTERNAL_HANDOFF"
  );
}

/**
 * The debit's idempotency key: ONE key per `ScheduledPost`.
 *
 * Derived from the post GROUP, never from a `PostTarget` — owner spec Q1: "1
 * credit = 1 post + warmup across ALL posting platforms". Fan-out does not
 * multiply, and it cannot: a caller that mistakenly looped over five targets
 * with this key would charge once and get four replay acks
 * (lib/credits/debit.ts:24-28).
 *
 * It is also what makes a retried request safe. The key is a function of the
 * post id alone, so re-entering the seam for a row that was already charged is
 * a no-op ack rather than a second credit.
 */
export function scheduledPostChargeKey(postId: string): string {
  return `scheduled-post:${postId}:POST`;
}

/**
 * The origins that pay the posting charge WHEN it is on the premium rail.
 *
 * ⚠️ ORIGIN IS NECESSARY BUT NO LONGER SUFFICIENT. Since the 2026-08-08 ladder
 * a chargeable origin on the API rail costs NOTHING — see `isPremiumRailIntent`.
 * This set answers only "was creating this row a deliberate scheduling act".
 *
 * A closed set, checked against the exhaustive `ScheduleOrigin` union, so
 * adding a creator forces an explicit charge/free decision instead of
 * defaulting to free. Every member and every ABSENCE is a decision:
 *
 *   CHARGED
 *   ───────
 *   CREATOR_API         `POST /api/posts` — the canonical "schedule a post"
 *                       action. This is the debit-at-schedule moment (Q3).
 *   DRIVE_BATCH_IMPORT  `POST /api/videos/from-drive-batch` — the app's own
 *                       Drive import screen. A deliberate user action that
 *                       lands a real video on a real schedule; charging the
 *                       API path but not this one would make "import from
 *                       Drive" a free posting rail.
 *   DRIVE_WATCH_WORKER  the Drive watch-folder poller. Cron-TRIGGERED but
 *                       user-INTENDED: the user configured a folder and drops
 *                       files into it, so each import is their deliberate act
 *                       (contrast the two genuinely automatic origins below).
 *                       LIVE as of this wave — `worker/index.ts` now passes
 *                       `tx` and `plan` on the intent, and the waiver set that
 *                       used to skip it is GONE.
 *
 *   FREE, and why
 *   ─────────────
 *   CREATOR_DRAFT       a planner "+ Add" shell: no video, no targets, no
 *                       publish job. It can never publish anything. It also
 *                       mirrors the OLD quota, which counts only rows with a
 *                       video (`countPostsCreatedToday`), so charging here
 *                       would meter something neither system ever metered.
 *   PLANNER_DAILY_ROWS  videoless grid slots minted by `runDailyDiscordDigest`.
 *                       Nobody asked for these rows; a per-row debit would bill
 *                       users from a Discord digest (the trap called out in
 *                       ./types.ts and the spec's build-constraints section).
 *   ULTRA_SCRIPT_DROP   videoless rows minted by the 07:00 UTC cron. Same
 *                       reason: cron-driven, not user-driven.
 *   EDIT_REQUEST_DELIVERY
 *                       "Add to Post Planner" on a DELIVERED edit request. The
 *                       8 EDIT credits were ALREADY taken at submission
 *                       (lib/editor/requests.ts:335). This row lands with a
 *                       video but with no targets and no `publishJobId`, so it
 *                       is not yet a scheduled post — charging here would bill
 *                       5 credits for one edit. ./types.ts:70 states the rule
 *                       verbatim: "this origin must never itself trigger a
 *                       debit."
 *   BATCH_PLAN          `POST /api/posts/batch-plan` — the "Batch plan vids"
 *                       card. Same shape and the same reasoning as
 *                       EDIT_REQUEST_DELIVERY: a video may be attached, but
 *                       there are no targets and no publish job, so nothing can
 *                       go out and nothing is owed yet. The `PREMIUM_POST`
 *                       charge falls due at the SCHEDULE moment, through
 *                       `recordScheduledPostPublishable` (see PROMOTION_SEAM) —
 *                       which is why the batch UI quotes the premium total as
 *                       what the marked rows WILL cost rather than as a charge
 *                       it is taking now.
 *                       ⚠️ THE TEMPTING MISTAKE IS TO ADD IT TO THE CHARGEABLE
 *                       SET BECAUSE ITS ROWS CAN CARRY A VIDEO. That would bill
 *                       a creator 40 credits for pressing "plan 20 videos" and
 *                       then bill them again when each one is actually
 *                       scheduled — `scheduledPostChargeKey` dedupes a REPEAT of
 *                       the same charge, not two charges for two different
 *                       events, and the second one is the real one.
 *
 * The `hasVideo` conjunct below is a second, independent guard: even a
 * chargeable origin does not pay for a row with nothing to publish.
 */
export const CHARGEABLE_SCHEDULE_ORIGINS: ReadonlySet<ScheduleOrigin> =
  new Set<ScheduleOrigin>([
    "CREATOR_API",
    "DRIVE_BATCH_IMPORT",
    "DRIVE_WATCH_WORKER",
  ]);

/**
 * ⛔ THERE IS NO WAIVER SET ANY MORE, AND THERE MUST NEVER BE ONE AGAIN.
 *
 * `CHARGE_UNWIRED_ORIGINS` used to live here holding exactly one member,
 * `DRIVE_WATCH_WORKER`, because `worker/index.ts` created its row inside a
 * `$transaction` it did not pass on the intent. That is fixed — the worker now
 * passes `tx` and `plan` — and the SET ITSELF IS DELETED rather than left empty.
 *
 * Deleting it is the point. An empty waiver set is an invitation: the next
 * origin that turns out to be awkward to wire gets added to it "temporarily",
 * and a free posting rail hides behind a name that reads like a decision. With
 * no set, the only way to make an origin free is to leave it out of
 * `CHARGEABLE_SCHEDULE_ORIGINS` above — where every absence is documented
 * individually and `__tests__/charge-call-sites.test.ts` enforces that every
 * chargeable site hands over a `tx`.
 */

/**
 * ✅ PROMOTION — CLOSED. Kept as documentation of what closed it.
 *
 * THE HOLE: a `CREATOR_DRAFT` shell is free at creation because it has no video.
 * It becomes a real, publishable post when the creator attaches one through
 * `PATCH /api/posts/[id]` — an UPDATE, which by construction never reaches a
 * row-CREATION hook. `EDIT_REQUEST_DELIVERY` rows are the same shape from the
 * other direction: they land WITH a video but with no targets and no
 * `publishJobId`, and ./types.ts:63-73 says the posting credit is owed at exactly
 * the moment the creator schedules them.
 *
 * It was never only a credits hole: `app/api/posts/draft/route.ts:113-117`
 * claims the OLD daily quota is "enforced via PATCH `/api/posts/[id]`" and no
 * such call existed, so promotion bypassed BOTH metering systems.
 *
 * THE FIX is `recordScheduledPostPublishable` below, called from the two places
 * a row can become publishable:
 *
 *   1. `lib/scheduling/enqueue.ts`'s `enqueueScheduledPublish` — BEFORE the
 *      `publishJobId` mint and before the Q4 Sheet handoff;
 *   2. `app/api/posts/[id]/route.ts`'s promotion gate — BEFORE the handler
 *      writes anything, so a refusal leaves the row exactly as it was.
 *
 * ⚠️ WHY TWO CALL SITES AND NOT ONE. `enqueueScheduledPublish` is NOT the
 * universal publish chokepoint it is sometimes described as. Its own docblock
 * (enqueue.ts:20-41) enumerates FIVE `publishJobId` mint sites deliberately left
 * off it, and `app/api/posts/[id]/route.ts` — the promotion path itself — is one
 * of them. Charging only at `enqueueScheduledPublish` would have closed nothing.
 *
 * Both sites pass the SAME `scheduledPostChargeKey(postId)`, so "charged at
 * create, then enqueued" and "promoted, then enqueued" both cost exactly one
 * credit. Non-double-charging is structural, not a rule someone must remember.
 */
export const PROMOTION_SEAM =
  "PATCH /api/posts/[id] and enqueueScheduledPublish both charge via recordScheduledPostPublishable";

/**
 * Does CREATING this row cost a credit?
 *
 * THREE independent conditions, because they fail differently: the origin set
 * answers "was this a user's deliberate scheduling act", `hasVideo` answers "is
 * there anything here to publish", and `willPublish` answers "is a rail being
 * chosen for it right now". A planner shell created through `CREATOR_API` (there
 * is no such path today, but a future one is cheap to add) must still be free.
 *
 * ═══ WHY `willPublish` (Codex gpt-5.6, 2026-08, HIGH) ══════════════════════
 * The premium price buys ONE thing: delivery through the partner instead of the
 * API. Which of those a post gets is decided by `resolvePublishDestination` —
 * and its FIRST line is `if (!intent.willPublish …) return "PUBLISH_QUEUE"`
 * (destination.ts:237). A held post has no destination yet. This predicate had
 * no such conjunct, so it billed for one.
 *
 * That asymmetry was not academic. A `PENDING_APPROVAL` post can sit for days,
 * and the brand's approve re-resolves the rail from whatever is true THEN:
 *
 *   · PRO/MAX charged at creation, plan lapses before approval → the approval
 *     picks the free API rail. Charged, delivered free, and NO refund exists for
 *     it (`refundUnplaceableScheduledPost` fires on an unplaceable post, not on
 *     a downgraded one).
 *   · LITE/FREE not charged, upgrades before approval → the approval routes to
 *     the partner's Sheet. Delivered on the paid partner rail (~$0.53), unbilled.
 *   · the handoff Sheet merely provisioned or un-provisioned in between → the
 *     same split, from neither party doing anything.
 *   · the brand REJECTS → charged for a post that never goes anywhere at all.
 *
 * The row persists only the `premiumRail` INTENT, so no later reader can
 * reconstruct which rail was PAID for. The fix is not a new column: the resolved
 * rail is ALREADY persisted — as `publishHandoff = SHEET_PENDING` or a minted
 * `publishJobId` — so the charge simply moves to the moment that marker is
 * written. Every path that releases a hold goes through
 * `recordScheduledPostPublishable` (see `PROMOTION_SEAM`), which resolves the
 * rail from the SAME plan snapshot it charges against, and which replay-acks a
 * post that already paid at creation. Nothing is charged later than the moment
 * it is decided, and nothing is charged before it.
 *
 * Exported so tests and future call sites can ask the question without
 * attempting a charge.
 */
export function isChargeableScheduleIntent(intent: ScheduleIntent): boolean {
  return (
    CHARGEABLE_SCHEDULE_ORIGINS.has(intent.origin) &&
    intent.hasVideo &&
    intent.willPublish
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// REFUSALS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Owner spec Q6: "Block, with an upsell to buy top-ups." No overdraft, no
 * auto-purchase, no pending-charge state, and never deliver unpaid work.
 *
 * ─── WHY A THROW HERE, WHEN lib/credits DELIBERATELY RETURNS A RESULT ──────
 * `debitCreditsInTx` returns `ok: false` rather than throwing precisely so a
 * call site does not have to rebuild the upsell numbers from a message string,
 * and `lib/editor/requests.ts` (the other charged action) uses that shape
 * directly because its whole flow is a single function it controls.
 *
 * The scheduling seam cannot. `createScheduledPostRow` is a generic thunk
 * wrapper whose return type IS the caller's row — there is no channel to
 * return a refusal through without changing seven call sites' result types,
 * which is the exact 14-call-site threading the shared layer exists to avoid.
 * So the refusal is thrown, and it carries EVERY number the upsell needs
 * (`requiredCredits`, `balanceCredits`, `shortfallCredits`) as typed fields, so
 * a route renders the block by reading properties, never by parsing prose.
 *
 * The throw is also what makes the guarantee: it unwinds the caller's
 * transaction, so the `ScheduledPost` row and the debit vanish together.
 */
export class ScheduleCreditsRefusedError extends Error {
  readonly name = "ScheduleCreditsRefusedError";
  readonly reason: DebitRefusalReason;
  readonly requiredCredits: number;
  readonly balanceCredits: number;
  readonly shortfallCredits: number;
  readonly userId: string;
  readonly origin: ScheduleOrigin;

  constructor(args: {
    reason: DebitRefusalReason;
    requiredCredits: number;
    balanceCredits: number;
    shortfallCredits: number;
    userId: string;
    origin: ScheduleOrigin;
    message: string;
  }) {
    super(args.message);
    this.reason = args.reason;
    this.requiredCredits = args.requiredCredits;
    this.balanceCredits = args.balanceCredits;
    this.shortfallCredits = args.shortfallCredits;
    this.userId = args.userId;
    this.origin = args.origin;
  }
}

/** Narrow an unknown caught value to the refusal, for a route's catch block. */
export function isScheduleCreditsRefusedError(
  err: unknown,
): err is ScheduleCreditsRefusedError {
  return err instanceof ScheduleCreditsRefusedError;
}

/**
 * A chargeable row for a METERED user reached the seam with no way to charge
 * atomically — no `intent.tx`, or no resolvable plan.
 *
 * This is a PROGRAMMING error, not a user-facing one, and it FAILS CLOSED on
 * purpose. The tempting alternative (skip the charge and let the post through)
 * is how a metering system quietly stops metering: every existing budget guard
 * in this repo fails OPEN on error and `lib/usage/meter.ts` is documented
 * lossy. A credit engine that joined them would be indistinguishable from
 * working. (`incrementPostUsage`, once named here as the worst example, was
 * DELETED on 2026-08-13 — the trial budget is a derived count now, not a
 * counter. See lib/trial-posts.ts.)
 */
export class ScheduleChargeUnroutableError extends Error {
  readonly name = "ScheduleChargeUnroutableError";
  readonly origin: ScheduleOrigin;
  readonly userId: string;

  constructor(origin: ScheduleOrigin, userId: string, detail: string) {
    super(
      `cannot charge a credit for a ${origin} post (user ${userId}): ${detail}. ` +
        `Refusing rather than creating an uncharged post — see lib/scheduling/hooks.ts.`,
    );
    this.origin = origin;
    this.userId = userId;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// THE EXTENSION POINTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⛳ EXTENSION POINT 1 of 2 — PRE-INSERT.
 *
 * STILL INERT, AND THAT IS THE DESIGN. The obvious reading of "block at
 * insufficient balance" puts the check here, before the row exists. It belongs
 * in the POST-insert hook instead, for one reason that outranks the intuition:
 * the debit's `refId` must be the `ScheduledPost.id`, because that is the only
 * reference the worker can use to refund the charge when the publish
 * permanently fails (Q3's other half). Before the insert there is no id, so a
 * pre-insert debit would have to be keyed on something invented and then
 * re-bound — mutating an append-only ledger row — or left unrefundable.
 *
 * Charging AFTER the insert costs nothing, because both happen inside the
 * caller's transaction: a refusal throws, the insert rolls back, and no
 * half-created post ever existed. `__tests__/credit-charge.test.ts` asserts
 * exactly that ordering.
 *
 * Kept as a named seam because a genuinely pre-insert concern (a hard
 * per-campaign scheduling ban, a fraud hold) still has a home, and because
 * removing it would silently change six call sites' shape.
 *
 * It performs no I/O, so it costs nothing on the two paths that run under an
 * advisory lock / a 10s transaction timeout.
 */
export async function assertSchedulingAllowed(
  _intent: ScheduleIntent,
): Promise<void> {
  // INERT BY DESIGN. See docblock — the credit charge is in the post-insert
  // hook because the debit must be keyed on the created row's id.
}

/**
 * ⛳ EXTENSION POINT 2 of 2 — THE PER-PLATFORM PREMIUM POST CHARGE (owner spec
 * Q1/Q3/Q6/Q8, per-platform pricing 2026-08-12).
 *
 * Called immediately after a successful insert, INSIDE the caller's
 * transaction, with the ids that were actually created.
 *
 * ─── ORDER OF CHECKS, ALL OF WHICH ARE LOAD-BEARING ───────────────────────
 * 1. NOT A CHARGEABLE ROW → return. Nothing is read; a planner shell or a
 *    digest-minted slot must not even touch the credit tables.
 * 2. RESOLVE THE EFFECTIVE PLAN. From the intent when the caller supplied it,
 *    else Prisma-only from the row owner. A user row that does not exist is
 *    fail-CLOSED (throw), never "not metered".
 * 3. NOT CREDIT-METERED → return, having touched NOTHING (owner spec Q8).
 *    ⚠️ THIS CHECK MUST STAY ABOVE THE `tx` REQUIREMENT BELOW. A LITE creator
 *    must never be blocked by a credits error — not by an insufficient
 *    balance, and not by our own plumbing either. Move it down and a missing
 *    `tx` would start throwing at LITE users about a currency they are not
 *    metered on, which is the single most likely way this design goes wrong
 *    (lib/credits/plans.ts's file header; lib/credits/__tests__/lite-not-metered.test.ts).
 * 4. NO TRANSACTION → throw. Fail closed; see `ScheduleChargeUnroutableError`.
 * 5. DEBIT, one per created row, keyed on the post id, priced at
 *    `intent.targetCount` credits (platform targets), not 1 flat credit.
 *
 * ─── WHY A LOOP OVER ROWS AND NOT A SINGLE `unitCount` ACROSS THEM ────────
 * Each ROW is an independently refundable post, so each needs its own
 * `(refType, refId)` pair — one aggregated entry against one post id could
 * never be refunded for a second post alone. `createScheduledPostRows` (the
 * planner's `createMany`) passes an EMPTY id list by design, and that origin
 * is free anyway, so the loop is one iteration in every live path today.
 * `unitCount` WITHIN one iteration is still a single number — the row's
 * platform-target count — never a second loop over targets; see
 * `premiumPostUnitCount` below for where that number comes from and why one
 * debit call at the right `unitCount` is not "fan-out multiplying twice".
 *
 * ─── COMPENSATING DELETES UPSTREAM ────────────────────────────────────────
 * The ULTRA script drop deletes its just-created row if `linkReferenceVideo`
 * fails, and the Drive watch worker can delete the Video (cascading to the
 * post). Neither origin is charged, so neither can strand a debit. If that ever
 * changes, the charge is already reversible: `refundCredits` with
 * `SCHEDULED_POST_REF_TYPE` + the post id gives it all back, bounded by what
 * was taken.
 */
/**
 * ⛳ THE PER-PLATFORM `unitCount`, IN ONE NAMED PLACE.
 *
 * `intent.targetCount` when the caller supplied one; otherwise the row's REAL
 * `PostTarget` count, read here.
 *
 * ⛔ IT USED TO DEFAULT TO 1, AND THAT SILENTLY UNDER-CHARGED. The argument for
 * the default was that only `POST /api/posts` and `PATCH /api/posts/[id]` can
 * reach the premium rail, and both pass a count. That was wrong: a post created
 * with `willPublish: false` (a brand-approval hold) is NOT charged at creation,
 * and the charge that finally falls due is taken by `lib/messaging/index.ts`'s
 * approval seam — which builds its intent from the ROW and has no request body
 * to count targets from, so it passed none. A 4-platform premium post was
 * billed 0.5 credits ($0.50) against $0.80 of partner cost: BELOW COST, and a
 * quarter of the price the composer had quoted the creator.
 *
 * Reading the count here rather than at each call site is what makes that
 * unfixable-by-omission: a future seam that forgets `targetCount` gets the
 * right number instead of the cheapest one. An EXPLICIT count still wins,
 * because it is sometimes the only correct one — `PATCH`'s draft-finalize
 * branch charges BEFORE it writes the targets, so a query there reads 0.
 *
 * Floored at 1: `priceCredits` throws on a non-positive `unitCount`, and a
 * throw at this seam would turn a metering gap into a 500 on the creator's
 * schedule button.
 *
 * ═══ ⛔ AND IT IS NEVER READ OUTSIDE A TRANSACTION (2026-08-12) ═════════════
 * The fallback read used to run through `intent.tx ?? prisma`, so a caller with
 * no transaction priced the post from an UNFENCED count: a concurrent retarget
 * committing between this read and the write that commits the post's
 * destination moved the platform set between PRICING and DELIVERY. Three
 * platforms delivered at a two-platform price is a silent 0.5-credit leak per
 * post, and it leaves no trace — the ledger and the Sheet simply disagree.
 *
 * There are now exactly TWO admissible sources, and both are fenced to the
 * delivery they price:
 *
 *   · `intent.targetCount` — the caller's OWN validated set, the rows it is
 *     about to write in this same request (`POST /api/posts` passes its
 *     ownership-checked `accounts.length`; `PATCH`'s draft-finalize passes the
 *     ownership-checked `postToAccountIds`). It is not merely "explicit wins":
 *     it is the only correct answer when the targets do not exist yet.
 *   · a count read INSIDE `intent.tx` — the transaction that also writes the
 *     handoff marker, under the post's `FOR UPDATE` lock. A retarget takes the
 *     same lock, so it either lands entirely before this count or entirely
 *     after the marker.
 *
 * Neither ⇒ THROW. Fail closed: an unpriceable premium post refuses rather than
 * guessing a number, for exactly the reason `ScheduleChargeUnroutableError`
 * exists. It is unreachable from any live caller — every one supplies a count
 * or a transaction — and it is what keeps the next one honest.
 */
async function premiumPostUnitCount(
  intent: ScheduleIntent,
  postId: string,
): Promise<number> {
  if (intent.targetCount != null) return intent.targetCount;
  if (!intent.tx) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      `post ${postId} is on the PREMIUM rail but the intent carries neither a ` +
        `targetCount nor a tx, so its platform count cannot be fenced to the ` +
        `delivery it prices`,
    );
  }
  const count = await intent.tx.postTarget.count({
    where: { scheduledPostId: postId },
  });
  if (count === 0) return 1;
  // Free Boosted platforms (Snapchat, D2) are never billed: a post whose every
  // target is free counts 0. No targets at all keeps the one-platform floor.
  const free = await intent.tx.postTarget.count({
    where: { scheduledPostId: postId, connectedAccount: { platform: { in: [...FREE_BOOSTED_PLATFORMS] } } },
  });
  return count - free;
}

/**
 * ⛳ HAS THIS POST ALREADY PAID? — "THE PRICE IS FIXED AT FIRST CHARGE".
 *
 * ═══ THE POLICY, AND THE PRECEDENT IT FOLLOWS ══════════════════════════════
 * A premium post is priced ONCE, at the moment its rail is first committed, and
 * that price is never revisited. A post that is later un-boosted, retargeted
 * DOWNWARD, or downgraded to the API rail is NOT refunded; a post retargeted
 * UPWARD is not re-billed for the platforms it gained.
 *
 * That is not a new rule — it is {@link BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST}
 * (`lib/plan/boosted-campaigns.ts`, `= false`: un-boosting a campaign refunds
 * nothing) applied to the post-level charge, and it is the same shape as
 * `refundUnplaceableScheduledPost`, whose ONE compensating case is a post that
 * reached NO rail at all — never one that reached a cheaper one.
 *
 * ═══ WHY IT HAS TO BE CHECKED HERE AND NOT LEFT TO THE DEBIT ═══════════════
 * `debitCreditsInTx` now REFUSES to ack a replay whose amount differs (that is
 * the fix for the replay-ack hole, lib/credits/debit.ts). This seam is called
 * on every later re-resolution of an already-paid post — reschedule,
 * release, approve — and a legitimate retarget between the two would hand it a
 * different `unitCount` and turn a normal edit into a hard failure. Answering
 * "already paid, nothing to do" BEFORE pricing is what lets the debit be strict:
 * the only amount that ever reaches it for a given key is the FIRST one.
 *
 * Read through `intent.tx` when there is one, so "already paid" is answered in
 * the same snapshot as the delivery being decided.
 *
 * ═══ ⛔ AND IT IS ANSWERED *NET*, NOT "HAS A KEY BEEN CLAIMED" (2026-08-13) ══
 * This used to be one `findUnique` on `scheduledPostChargeKey(postId)`. That
 * asks "was a debit ever posted for this post", and after a REFUND the honest
 * answer to "has this post paid" is NO while that question still says yes:
 * `refundCredits` posts a compensating REFUND entry and CANNOT retract the
 * DEBIT, because the ledger is append-only. So the key stays claimed forever.
 *
 * That divergence was a free premium post. `refundUnplaceableScheduledPost`
 * gives the credits back for a post that reached no rail — but it leaves the row
 * alive, `SCHEDULED`, with its video, its targets and `premiumRail = true`. Every
 * path that re-resolves a rail for an EXISTING row (brand approval,
 * release-from-hold, reschedule, draft-finalize promotion) reads that column,
 * routes the post straight back to `EXTERNAL_SHEET`, and the partner delivers
 * it — while this function said "already paid" and nothing was billed. Charged →
 * refunded → delivered, permanently free, at ~$0.20/platform to the owner.
 *
 * Netting `Σ DEBIT − Σ REFUND` over the `(refType, refId)` pair is the same
 * arithmetic `refundCredits` already bounds itself by, so the two sides of the
 * money now read the ledger the same way instead of one reading a key.
 *
 * ⚠️ THE KEY HAS TO MOVE WITH IT, OR THE RE-CHARGE IS A SILENT NO-OP.
 * `debitCredits` REPLAY-ACKS a claimed key — `ok: true`, no money moved
 * (lib/credits/debit.ts). Re-charging under the original key would therefore
 * report success and bill nothing, which is the very hole this closes, one layer
 * down. So a post whose charge has been refunded is charged under a key that
 * carries the refunded total. It stays a PURE FUNCTION OF THE LEDGER — it moves
 * only when a new refund lands, never per call — so retries of the same
 * re-resolution still collapse to one debit, exactly as they always did.
 */
async function scheduledPostChargeState(
  intent: ScheduleIntent,
  postId: string,
): Promise<{ paid: boolean; idempotencyKey: string }> {
  return premiumPostChargeState(intent.userId, postId, intent.tx ?? prisma);
}

/**
 * ⛳ HAS THIS POST *NET*-PAID FOR THE PREMIUM RAIL, AND UNDER WHICH KEY DOES ITS
 * NEXT CHARGE GO? The one place that question is answered.
 *
 * Exported because the rail is re-resolved at sites that do NOT route through
 * `recordScheduledPostPublishable` — see the reschedule seam in
 * `app/api/posts/[id]/route.ts`, which re-hands a post to the staff Sheet
 * without charging, on the assumption that it already paid. That assumption is
 * exactly this predicate, so it should read it rather than restate it.
 *
 * ⚠️ `paid` MEANS "NOTHING IS OUTSTANDING", NOT "A DEBIT ROW EXISTS" (2026-08-13).
 * The NET reading below is the right arithmetic for an account the credit system
 * meters. For an account it does NOT meter there is no arithmetic to do: a
 * TRIAL-FUNDED creator resolves to MAX, is offered the premium rail — the trial
 * IS "5 videos with autowarmup" (lib/plan/premium-rail-gate.ts) — and then
 * `debitCreditsInTx` check (0b) returns `{ ok: true, metered: false }` and writes
 * NO ledger entry. Summing that to 0 and reporting `paid: false` said "unpaid"
 * about a post that was CORRECTLY free, and the reschedule seam downgraded it
 * off the partner rail onto the free API rail — for the DOMINANT population
 * (lib/scheduling/destination.ts: 135 of production's 140 MAX rows are
 * trial-created), and inconsistently, since every re-resolution that routes
 * through `recordScheduledPostPublishable` places on `destination` alone and
 * kept handing the very same post to the Sheet.
 *
 * So a not-credit-metered account owes nothing and reads NET-PAID. `paid: true`
 * is safe at all three call sites: `scheduledPostChargeState` only skips a debit
 * that is already a `metered: false` no-op for these users,
 * `refundUnplaceableScheduledPost` reads the key and never `paid`, and the
 * reschedule seam is the one being corrected. THE KEY IS UNTOUCHED — it stays a
 * pure function of the post id (plus the refunded total), so the charge key and
 * `${key}:unplaceable-refund` are byte-identical to what they always were.
 */
export async function premiumPostChargeState(
  userId: string,
  postId: string,
  db: PrismaTx = prisma,
): Promise<{ paid: boolean; idempotencyKey: string }> {
  const idempotencyKey = scheduledPostChargeKey(postId);

  // ⛳ THE LEDGER IS ASKED FIRST, AND A NET-POSITIVE LEDGER ANSWERS ALONE.
  // No account ⇒ nothing was ever charged ⇒ the sum is 0, exactly as if the
  // account existed and was empty. The two cases are the SAME question, so they
  // stopped being two branches (2026-08-14).
  const account = await db.creditAccount.findUnique({ where: { userId } });
  const { chargedCredits, alreadyRefundedCredits } = account
    ? await refundableCredits(db, account.id, SCHEDULED_POST_REF_TYPE, postId)
    : { chargedCredits: 0, alreadyRefundedCredits: 0 };

  // THE KEY IS A PURE FUNCTION OF THE LEDGER, ON EVERY PATH. It is derived once,
  // here, above every `return` — `refundUnplaceableScheduledPost` builds the
  // REFUND key from it (`${key}:unplaceable-refund`) and
  // `recordScheduledPostPublishable` charges under it, so a path that returned
  // the bare key while refunds existed would strand both. Byte-identical to
  // what it has always been.
  const idempotencyKeyForLedger =
    alreadyRefundedCredits === 0
      ? idempotencyKey
      : `${idempotencyKey}@r${alreadyRefundedCredits}`;

  // ⛳ Σ DEBIT − Σ REFUND > 0 ⇒ PAID, WITHOUT READING THE USER. This is the hot
  // path (a metered creator whose post really was billed) and the one case where
  // the plan cannot change the answer: money was taken and not given back, so
  // the post has paid whoever the user turns out to be. Asking the `User` here
  // would be a `user.findUnique` on every reschedule that buys nothing.
  if (chargedCredits > alreadyRefundedCredits) {
    return { paid: true, idempotencyKey: idempotencyKeyForLedger };
  }

  // ⛔ ONLY A NOT-PAID LEDGER CAN LIE, SO ONLY IT PAYS FOR THE SECOND READ.
  // An account outside the credit system owes nothing by construction:
  // `debitCredits` returns `{ ok: true, metered: false }` at its plan check and
  // writes NO entry, so summing their entries can only ever produce 0. Reading
  // that 0 as "unpaid" would downgrade them off the partner rail at the
  // reschedule seam. `isCreditMeteredUser` is the SAME predicate the debit
  // refuses on, so asking it here is what keeps the two sides of the money in
  // agreement — whatever that predicate answers on any given day.
  //
  // ⚠️ THE COHORT IT COVERS CHANGED ON 2026-08-31, THE LINE DID NOT. The owner
  // put the trial back on credits (*"but still issue credits"*), so a TRIALING
  // creator is metered now and this returns `paid: false` for them — their
  // reschedule goes through `recordScheduledPostPublishable` and is charged, and
  // if their 27.5 credits are spent the post drops off the partner rail. That is
  // correct and it is what "a trial pays like MAX" means; it is also the least
  // obvious behaviour change in that diff, which is why it is written down here.
  // The cohort this still answers `paid: true` for is LITE / FREE / ADMIN —
  // and, since 2026-10-12, a FULL admin on MAX (`isCreditExemptUser`).
  //
  // ⚠️ IT MUST NOT BE ASKED BEHIND `if (!account)` — that was the 2026-08-13 gap,
  // and metering the trial makes it sharper rather than moot: `grantTrialCredits`
  // now materialises a `CreditAccount` for every trialing signup, so "no account"
  // no longer describes that population at all. Whether a row happens to exist
  // has nothing to do with whether the credit system meters the account, and it
  // must never decide the rail.
  //
  // Fail-CLOSED on a missing user, exactly as `loadEffectivePlan` requires: no
  // row is a bug or a race, never a free tier.
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true },
  });

  const plan = user
    ? user.adminRole === "ADMIN"
      ? "MAX"
      : resolveEffectivePlan(user)
    : null;
  return {
    paid:
      user !== null &&
      plan !== null &&
      !isCreditMeteredUser({ ...user, plan }),
    idempotencyKey: idempotencyKeyForLedger,
  };
}

/**
 * ⛳ RESOLVE THE CAMPAIGN GATE, ONE WAY, FOR ALL THREE CHARGE SITES.
 *
 * `intent.campaignBoosted` when the caller already resolved it (every live
 * caller does — see `ScheduleIntent.campaignBoosted`'s docblock), else a fresh
 * read via `loadCampaignBoosted`, in the SAME transaction as the caller's when
 * there is one, exactly like `premiumPostUnitCount` and the plan fallback above
 * read through `intent.tx ?? prisma`.
 */
async function resolveCampaignBoosted(
  intent: ScheduleIntent,
): Promise<boolean> {
  // ⛳ THE RAIL IS THE CAMPAIGN. Invert of the old `!intent.premiumRail`
  // skip: no campaign ⇒ not boosted, no read. Threaded `campaignBoosted`
  // still wins when there is a campaign, so the charge and the destination
  // share one snapshot.
  if (!intent.campaignId) return false;
  if (intent.campaignBoosted != null) return intent.campaignBoosted;
  return loadCampaignBoosted(intent.campaignId, intent.tx ?? prisma);
}

export async function recordScheduledPostsCreated(
  intent: ScheduleIntent,
  postIds: readonly string[],
): Promise<void> {
  // (1) Free by shape or by origin — no read, no write, no credit table touched.
  if (!isChargeableScheduleIntent(intent)) return;

  if (postIds.length === 0) return;

  // (2) The EFFECTIVE plan. `intent.tx` is passed when present so the plan is
  // read in the same snapshot as the row being charged for.
  const plan =
    intent.plan ??
    (await loadEffectivePlan(intent.userId, intent.tx ?? undefined));
  if (plan === null) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      "the row owner has no User record, so no effective plan could be resolved",
    );
  }

  // (3) OWNER SPEC Q8 — LITE (and FREE / ADMIN / ULTRA) are OUTSIDE the credit
  // system, not short of credits. Return before the transaction requirement
  // below, before any balance read, and before any write.
  if (!isCreditMeteredPlan(plan)) return;

  // (3b) ⛳ THE RAIL. The API rail is FREE on every plan (owner 2026-08-08), so
  // a post that is not on the PREMIUM rail costs nothing and must not touch the
  // credit tables — and must not hit the `tx` requirement below either, for the
  // same reason LITE must not: a free post can never be blocked by our own
  // plumbing. Every post that did not opt in takes this branch — and, while no
  // deployment has the handoff Sheet configured, so does every post that DID.
  if (!isPremiumRailIntent(intent, plan, await resolveCampaignBoosted(intent)))
    return;

  // (4) Fail closed rather than create an uncharged post.
  const tx = intent.tx;
  if (!tx) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      "the intent carries no `tx`, so the debit cannot commit with the row",
    );
  }

  // (5) Charge. Same transaction as the insert (lib/credits/debit.ts:31).
  // `unitCount` is resolved PER ROW: with no explicit `targetCount` it is the
  // row's own `PostTarget` count, and two rows in one create need not agree.
  for (const postId of postIds) {
    // Read refund state while holding the same account lock as ledger writes.
    // A paid attempt replays its existing debit, retaining the ledger's payload
    // checks. A fully refunded attempt uses the next refund-aware key.
    const account = await tx.creditAccount.findUnique({ where: { userId: intent.userId }, select: { id: true } });
    if (account) await acquireCreditAccountLock(tx, account.id);
    const charge = await premiumPostChargeState(intent.userId, postId, tx);
    let chargeKey = charge.idempotencyKey;
    if (charge.paid) {
      const baseKey = scheduledPostChargeKey(postId);
      const entries = account ? await tx.creditLedgerEntry.findMany({
        where: {
          creditAccountId: account.id, refType: SCHEDULED_POST_REF_TYPE, refId: postId, type: "DEBIT",
          OR: [{ idempotencyKey: baseKey }, { idempotencyKey: { startsWith: `${baseKey}@r` } }],
        },
        select: { idempotencyKey: true },
      }) : [];
      // Retarget adjustments use :sync@ keys and are not posting attempts.
      // The cumulative refund suffix names the attempt monotonically, unlike
      // timestamps (which may tie or reflect an earlier transaction start).
      let paidEntry: { key: string; refunded: number } | undefined;
      for (const entry of entries) {
        if (!entry.idempotencyKey.startsWith(baseKey)) continue;
        const suffix = entry.idempotencyKey.slice(baseKey.length);
        if (suffix !== "" && !/^@r(?:0|[1-9]\d*)(?:\.5)?$/.test(suffix)) continue;
        const refunded = suffix === "" ? 0 : Number(suffix.slice(2));
        if (Number.isFinite(refunded) && (!paidEntry || refunded > paidEntry.refunded)) {
          paidEntry = { key: entry.idempotencyKey, refunded };
        }
      }
      // Outside-credit users can be "paid" without any debit. For real paid
      // attempts, reusing their exact key also validates duplicate payloads.
      if (!paidEntry) continue;
      chargeKey = paidEntry.key;
    }
    const unitCount = await premiumPostUnitCount(intent, postId);
    // Every target is a free Boosted platform (Snapchat, D2): nothing to debit,
    // and priceCredits refuses a 0 unit count.
    if (unitCount === 0) continue;
    const debit = await debitCreditsInTx(tx, {
      userId: intent.userId,
      plan,
      action: SCHEDULED_POST_BILLABLE_ACTION,
      unitCount,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      idempotencyKey: chargeKey,
      memo: `Premium (partner warmup + post), ${unitCount} platform(s) — ${intent.origin}`,
    });

    if (!debit.ok) {
      throw new ScheduleCreditsRefusedError({
        reason: debit.reason,
        requiredCredits: debit.requiredCredits,
        balanceCredits: debit.balanceCredits,
        shortfallCredits: debit.shortfallCredits,
        userId: intent.userId,
        origin: intent.origin,
        message: debit.message,
      });
    }
  }
}

/**
 * Give the PREMIUM_POST credits back when the post could not be placed on ANY rail.
 *
 * ═══ THE HOLE THIS CLOSES ══════════════════════════════════════════════════
 * `recordScheduledPostPublishable` is called FIRST in `enqueueScheduledPublish`,
 * and point 2 of its docblock argues that is safe because "the post is left
 * exactly as unpublishable as it already was". That argument is airtight for a
 * REFUSAL — the throw happens before any write. It does NOT cover the opposite
 * order of events: the charge SUCCEEDS and commits (no `tx` is passed at the
 * enqueue seam, so `debitCredits` opens and commits its own transaction), and
 * then something downstream throws.
 *
 * Everything after that line can throw: `resolvePublishDestination` (a read),
 * the `publishJobId` update, `postQueue.add` (Redis/BullMQ down), the reminder,
 * `afterEnqueue`, and — on the PRO/MAX rail — the Sheet write. At that point
 * the creator has paid for a post that is not on the queue and not in the Sheet.
 *
 * ⚠️ A SWEEP THAT COVERS THE ROW IS THE ANSWER, AND BOTH RAILS NOW HAVE ONE —
 * WHICH IS WHY THE GATE BELOW EXISTS (2026-08-13). On the PUBLISH_QUEUE rail
 * `recoverOverdueScheduledPosts` re-enqueues SCHEDULED rows with a video and
 * targets, so a failed `postQueue.add` heals once the row goes overdue (and that
 * rail is free anyway). On the Sheet rail `recoverPendingSheetHandoffs`
 * (lib/sheets/handoff-recovery.ts) owns the `SHEET_PENDING` set and re-appends
 * idempotently.
 *
 * That second sweep is what made refunding a failed Sheet APPEND wrong: the row
 * is marked before the append precisely so the handoff stays recoverable, so the
 * post is still going to be delivered — by the partner, at ~$0.20/platform to
 * the owner — while the refund had already given the credits back and
 * `scheduledPostChargeKey` made re-charging impossible. A premium post, free.
 *
 * So "reached no rail" is enforced from the ROW, not assumed from the error.
 * See the `publishHandoff` gate in the body.
 *
 * ═══ WHY A REFUND AND NOT A ROLLBACK ═══════════════════════════════════════
 * The callers deliberately treat an enqueue failure as non-fatal and KEEP the
 * row ("post was created — queue/warmup failures are non-fatal"), so there is
 * no transaction left to unwind by the time we get here. A compensating refund
 * is the only correct instrument, and it is the one the module already
 * documents: `refundCredits` against `SCHEDULED_POST_REF_TYPE` + the post id,
 * whose per-reference bound (Σ REFUND ≤ Σ DEBIT for that pair) makes a double
 * give-back arithmetically impossible even if this runs twice.
 *
 * NEVER THROWS. A refund failure must not replace the original scheduling error
 * — that error is what the caller logs and what a human debugs. A lost refund
 * is recoverable from the ledger; a swallowed root cause is not.
 */
export async function refundUnplaceableScheduledPost(
  intent: ScheduleIntent,
  postId: string,
  destination: PublishDestination,
): Promise<void> {
  try {
    // Mirror the charge's own gates EXACTLY — anything the charge skipped was
    // never billed, and refunding it would mint credits from nothing.
    //
    // ⛳ INCLUDING THE RAIL, AND FROM THE SAME SOURCE. This takes the caller's
    // already-resolved `destination` for the identical reason
    // `recordScheduledPostPublishable` does: re-deriving premium-ness here
    // could decline to refund a charge that DID commit (the campaign was
    // un-boosted in between), which is the third split
    // `resolvePublishDestination`'s docblock enumerates. Pass the SAME value
    // the charge was posted against. `refundCredits` is additionally bounded by
    // Σ DEBIT for the (refType, refId) pair, but that bound is the backstop,
    // not the argument.
    if (destination !== "EXTERNAL_SHEET") return;
    if (!intent.hasVideo) return;
    const plan =
      intent.plan ??
      (await loadEffectivePlan(intent.userId, intent.tx ?? undefined));
    if (plan === null || !isCreditMeteredPlan(plan)) return;

    // ⛳ DID THE POST ACTUALLY REACH THE RAIL? THE ROW ANSWERS — NOT THE ERROR.
    // ⛔ THIS IS THE FREE-FULFILMENT FIX (2026-08-13). DO NOT DROP IT.
    //
    // `handOffToExternalSheet` writes `SHEET_PENDING` BEFORE the append, on
    // purpose, so a failed append leaves a RECOVERABLE row rather than a lost
    // post. Refunding on that failure compensated for something that had not
    // happened: `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts)
    // later placed the very same row, the partner did the warmup and the post,
    // and NOTHING re-charged — `scheduledPostChargeKey(postId)` is claimed by
    // the refunded debit, so every re-entry replay-acks (see
    // `alreadyChargedForPost`). The creator got a premium post for free.
    //
    // So the gate is this function's own stated contract, enforced instead of
    // merely documented: the ONE compensating case is a post that reached NO
    // rail. `publishHandoff` is the column the schema defines as "where the post
    // actually got to" — NULL is the only value that means "nowhere".
    //   · SHEET_PENDING → the sweep owns it and retries idempotently; a human is
    //     alerted for whatever it cannot place. Delivery is still coming.
    //   · SHEET_WRITTEN → it is in the Sheet, in front of staff. (Reached here
    //     when `afterEnqueue` throws after a confirmed append.)
    //   · row GONE → nothing can deliver it; refund, exactly as before.
    //
    // ⚠️ THE ERROR IS THE WRONG DISCRIMINATOR, which is why this is a READ.
    // An `ExternalSheetHandoffError` can mean either side of the marker write
    // succeeding, and a plain Prisma error from the marker write itself means
    // no rail at all. Only the row distinguishes them.
    //
    // ⚠️ READ THROUGH `prisma`, NEVER `intent.tx`. The marker is written with
    // the global client, outside any caller transaction, so an open caller
    // snapshot can be too old to see it — and a stale "no marker" here is
    // precisely the free post this guard exists to prevent. This is the one gate
    // that must see COMMITTED state rather than the charge's snapshot.
    //
    // ⚠️ A post stranded SHEET_PENDING forever (a permanently failing append) is
    // therefore CHARGED AND UNDELIVERED. That is deliberate and it is owned, not
    // ignored: the sweep retries every tick and alerts
    // SHEET_HANDOFF_PENDING_STALE naming the held credits, so the terminal
    // decision — place it, or cancel it AND refund — belongs to the human that
    // alert brings in. An automatic give-up would have to guess a deadline the
    // sweep does not have, and refunding at hour 24 for a row the sweep places
    // at hour 25 re-opens this exact hole. A later refund is always available:
    // `refundCredits` carries its OWN idempotency key and is bounded by Σ DEBIT
    // for (refType, refId), so the claimed DEBIT key blocks re-charging, never
    // giving back.
    const row = await prisma.scheduledPost.findUnique({
      where: { id: postId },
      select: { publishHandoff: true },
    });
    if (row && row.publishHandoff !== null) return;

    // ⛳ THE REFUND KEY MUST MOVE IN STEP WITH THE CHARGE KEY (2026-08-13).
    //
    // It used to be a pure function of the post id alone. That was correct while
    // a post could only ever be charged ONCE — the debit key was claimed forever,
    // so there was never a second charge to give back. Now that a REFUNDED post
    // is re-chargeable (see `scheduledPostChargeState`), a fixed refund key
    // silently strands the second cycle: the charge posts, the give-back
    // replay-acks as a duplicate of the FIRST refund, and the creator is left
    // paying for a post that reached no rail — the exact overcharge this
    // function exists to prevent, just one cycle later.
    //
    // Deriving both from the same ledger state keeps them paired: retrying the
    // SAME failure still collapses to one refund (the state has not moved), while
    // a genuinely new charge cycle gets a genuinely new give-back. The first
    // cycle's key is byte-identical to the one this always used.
    const { idempotencyKey } = await premiumPostChargeState(
      intent.userId,
      postId,
      intent.tx ?? prisma,
    );

    const result = await refundCredits({
      userId: intent.userId,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      // Distinct from the DEBIT's key (that one is claimed on the ledger), but
      // still a pure function of the ledger, so a retry is a no-op duplicate.
      idempotencyKey: `${idempotencyKey}:unplaceable-refund`,
      memo: `Refund: post could not be placed on any publish rail (${intent.origin})`,
    });

    if (result.ok && result.refundedCredits > 0 && !result.duplicate) {
      console.warn(
        `[scheduling] refunded ${result.refundedCredits} credit(s) for post ${postId} ` +
          `(${intent.origin}) — it was charged but reached neither the publish queue nor the Sheet`,
      );
      createNotification({
        userId: intent.userId,
        type: "CREDITS_REFUNDED",
        title: "Credits returned: post never reached a publish rail",
        body:
          `${result.refundedCredits} credit${result.refundedCredits === 1 ? "" : "s"} went back to ` +
          `your balance. This post was charged and then could not be placed, so the charge was reversed.`,
        linkUrl: `/posts/${postId}`,
        dedupeKey: `unplaceable-refund:${postId}:${idempotencyKey}`,
      }).catch(() => undefined);
    }
  } catch (refundErr) {
    // Loud, because the ledger and the world have now disagreed and only a
    // human can settle it. Still swallowed — see the docblock.
    console.error(
      `[scheduling] FAILED to refund the PREMIUM_POST credits for ${postId} after a scheduling failure. ` +
        `The creator has been charged for a post that was never placed:`,
      refundErr,
    );
    // ⛳ CODEX FINDING (2026-08): a failed refund is money the creator is
    // owed, and until this call it was ONLY `console.error`'d — a log line
    // nobody queries and nothing persists. `recordAlert` is the SAME durable
    // pattern `lib/stripe/credit-topup.ts` already uses for
    // `CREDIT_TOPUP_UNCREDITED` (a paid top-up that didn't credit): file a
    // `SystemAlert` row an operator can find and query, and hand-post the
    // REFUND once the underlying cause is understood. `recordAlert` itself
    // never throws, so this cannot turn a swallowed refund failure into an
    // unhandled one.
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.SCHEDULING_REFUND,
      code: ALERT_CODES.SCHEDULING_REFUND_FAILED,
      message:
        `Refund FAILED for post ${postId} (${intent.origin}) after a scheduling failure — ` +
        `the creator was charged for a post that was never placed and has NOT been given ` +
        `the credits back. Post a manual REFUND.`,
      error: refundErr,
      entityType: "scheduled-post",
      entityId: postId,
      context: { userId: intent.userId, origin: intent.origin, destination },
    });
    createNotification({
      userId: intent.userId,
      type: "CREDITS_REFUND_FAILED",
      title: "We couldn't return your credits",
      body:
        "This post was charged and never placed, and the automatic refund failed. " +
        "We're looking at it. Reply if you do not see the credits back in a day.",
      linkUrl: `/posts/${postId}`,
      dedupeKey: `unplaceable-refund-failed:${postId}`,
    }).catch(() => undefined);
  }
}

/**
 * ═══ WHAT THIS POST HAS PAID, RECONCILED AGAINST WHAT IT NOW COSTS ═════════
 *
 * ⚠️ THIS DELIBERATELY NARROWS "THE PRICE IS FIXED AT FIRST CHARGE" (see
 * `scheduledPostChargeState` above). Owner, 2026-08-15: *"when a post is
 * scheduled already and a creator deselects or selects another platform to post
 * on, make sure refunding and charging more credits works in that case"* and
 * *"the creator can choose to switch it back to normal posting and get a refund
 * of credits"*. The old policy priced a post ONCE and never revisited it, so a
 * creator who dropped a platform kept paying for a post that would never happen
 * and one who added a platform got it for free.
 *
 * ⛔ THE POLICY'S TECHNICAL REASON SURVIVES INTACT, AND THAT IS THE WHOLE
 * DESIGN. The reason the price was frozen is quoted in `scheduledPostChargeState`:
 * `debitCreditsInTx` REFUSES to ack a replay whose amount differs, and every
 * later re-resolution (reschedule, release, approve) re-presents
 * `scheduledPostChargeKey(postId)`. If a retarget changed the amount under THAT
 * key, an ordinary edit would become a hard failure. So this function NEVER
 * touches that key. It posts its adjustments under `…:sync#N` keys, the original
 * key keeps its original amount forever, and the strict debit stays strict.
 *
 * ═══ RECONCILE TO A TARGET, DO NOT APPLY A DELTA ═══════════════════════════
 * A delta ("the creator removed one, give back 0.5") is only correct if it is
 * applied exactly once, which makes it a distributed-systems problem. A
 * RECONCILE — "the ledger should net to `X`; move the difference" — is a
 * FIXPOINT, so running it twice is a no-op by arithmetic rather than by a key:
 * the second run computes `desired === net` and does nothing. That is what makes
 * two identical PATCHes move money once, and it is why this takes a target
 * COUNT rather than a diff.
 *
 * ⚠️ AND THE KEY IS THE LEDGER'S STATE, NOT THE RESULTING TARGET SET. Keying on
 * `(post, resulting count)` looks safer and is wrong under OSCILLATION:
 * 2 → 3 → 2 → 3 would find the `count=3` key already claimed on the second trip
 * up, replay-ack it, and leave the creator with three platforms paid for two.
 * Keying on `(Σ DEBIT, Σ REFUND)` cannot: a charge moves one sum and a refund
 * moves the other, so every genuine adjustment mints a fresh key, while two
 * CONCURRENT copies of one request read identical sums and collapse onto one
 * entry.
 *
 * ⛔ NEVER REFUNDS PUBLISHED WORK. This function is only ever called from a path
 * that has already refused to touch a post with a `PUBLISHING`/`PUBLISHED`
 * target (the retarget transaction's `liveTargets` guard, under the row's
 * `FOR UPDATE` lock). It prices what the post WILL do, never what it has done.
 *
 * Plan-agnostic on the refund side by construction: it calls `refundCreditsInTx`,
 * which reads the LEDGER as the authority — no debit, no refund, whatever the
 * plan. The debit side passes the plan through because `debitCreditsInTx`
 * requires it and no-ops for a non-metered one.
 *
 * MUST run inside the caller's transaction, so a refused debit rolls the target
 * swap back with it. A charge that commits beside a rollback is the overcharge
 * this whole seam exists to prevent.
 */
export interface PremiumPostReconciliation {
  /** Credits ADDED to the post's net charge (0 when nothing was owed). */
  readonly charged: number;
  /** Credits GIVEN BACK (0 when nothing was owed). */
  readonly refunded: number;
  /** What the post's ledger now nets to. */
  readonly netCredits: number;
}

export async function reconcilePremiumPostCharge(args: {
  tx: PrismaTx;
  userId: string;
  /**
   * The user's EFFECTIVE plan — see `DebitCreditsInput.plan`. `null` when the
   * owner row has vanished: nothing can be CHARGED to a user who is not there,
   * but a REFUND still stands, because `refundCreditsInTx` reads the ledger and
   * never the plan.
   */
  plan: Plan | null;
  postId: string;
  /** Platform targets the post will have AFTER this write. */
  targetCount: number;
  /**
   * Is the post still on the premium (partner) rail? `false` reconciles the
   * post's cost to ZERO — which is exactly "switch it back to normal posting and
   * get a refund", expressed as the same arithmetic rather than a second path.
   */
  onPremiumRail: boolean;
  origin: ScheduleOrigin;
}): Promise<PremiumPostReconciliation> {
  const { tx, userId, plan, postId, targetCount, onPremiumRail, origin } = args;


  // No account ⇒ no ledger ⇒ the post has net-paid nothing. Identical to an
  // account whose sum is 0, so the two stopped being two branches — the same
  // simplification `premiumPostChargeState` already made.
  const account = await tx.creditAccount.findUnique({ where: { userId } });
  const { chargedCredits, alreadyRefundedCredits } = account
    ? await refundableCredits(tx, account.id, SCHEDULED_POST_REF_TYPE, postId)
    : { chargedCredits: 0, alreadyRefundedCredits: 0 };
  const net = chargedCredits - alreadyRefundedCredits;

  // ⛔ THIS CORRECTS A CHARGE. IT NEVER CREATES THE FIRST ONE. (2026-08-15)
  //
  // A post that has net-paid NOTHING is not a post that underpaid — it is a post
  // whose charge has not fallen yet, or is deliberately not falling at all, and
  // both belong to `recordScheduledPostPublishable`, which knows the difference.
  // Charging here instead broke the approval defer: a premium finalize that
  // re-enters PENDING_APPROVAL resolves to `PUBLISH_QUEUE` and is deliberately
  // NOT billed (see `PromotionChargeReceipt`'s `legitimatelyDeferred` list in
  // `app/api/posts/[id]/route.ts` — it pays later, at `handleApprovalDecision`,
  // against the rail that is real THEN). A retarget in that same request found
  // `premiumRail = true` with targets and billed it early, against a rail the
  // post might never reach.
  //
  // It also keeps a NOT-CREDIT-METERED account (a trial-funded MAX, the dominant
  // population) out of here entirely: their ledger is empty by design, so there
  // is nothing to correct in either direction.
  if (net === 0) return { charged: 0, refunded: 0, netCredits: 0 };

  // Free Boosted platforms (Snapchat, D2) cost nothing, so a retarget that
  // adds or drops one moves no money. The callers write the targets before
  // they reconcile, so the rows ARE the post after this write. Read only past
  // the net-0 return above: the free rail's hot path stays query-free.
  const platforms = onPremiumRail && targetCount > 0
    ? (await tx.postTarget.findMany({ where: { scheduledPostId: postId }, select: { connectedAccount: { select: { platform: true } } } })).map(t => t.connectedAccount.platform)
    : [];
  const free = platforms.length - billableBoostedTargetCount(platforms);
  const desired = onPremiumRail
    ? PREMIUM_POST_CREDITS * Math.max(0, targetCount - free)
    : 0;

  if (desired === net) return { charged: 0, refunded: 0, netCredits: net };

  // A PURE FUNCTION OF THE LEDGER, and it costs no extra query — both halves
  // were already read above. It is the same idiom `scheduledPostChargeState`
  // uses for `@r${alreadyRefundedCredits}`, widened to both sums because a
  // CHARGE moves one and a REFUND moves the other.
  //
  // Monotonic where it matters: every adjustment this function makes changes one
  // of the two, so the next genuine adjustment always gets a fresh key, while a
  // RETRY (which finds the ledger already moved) never reaches here at all — the
  // `desired === net` fixpoint above returns first. Two CONCURRENT copies of one
  // request read identical sums, mint identical keys, and collapse onto one
  // entry, which is the only thing the key still has to do.
  const idempotencyKey =
    `${scheduledPostChargeKey(postId)}:sync@` +
    `${chargedCredits}/${alreadyRefundedCredits}`;

  if (desired > net) {
    // No owner ⇒ nobody to bill. Never a reason to fail the edit: the row is
    // already unreachable and the enqueue paths gate on the post, not on this.
    if (plan == null) return { charged: 0, refunded: 0, netCredits: net };
    // Expressed in UNITS, never in credits: the rate table prices the action, so
    // a hardcoded credit amount here would silently diverge from it at the next
    // repricing. Both sides are multiples of the unit price, so this is integral.
    const unitCount = Math.round((desired - net) / PREMIUM_POST_CREDITS);
    const debit = await debitCreditsInTx(tx, {
      userId,
      plan,
      action: SCHEDULED_POST_BILLABLE_ACTION,
      unitCount,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      idempotencyKey,
      memo:
        `Premium post adjustment: +${unitCount} platform(s) — ${origin} ` +
        `(now ${targetCount} platform(s))`,
    });
    if (!debit.ok) {
      // Thrown, not returned: this runs INSIDE the caller's transaction and the
      // target swap must roll back with it. The route turns it into a 402 with
      // the buy-top-ups numbers, exactly as the release-from-hold path does.
      throw new ScheduleCreditsRefusedError({
        reason: debit.reason,
        requiredCredits: debit.requiredCredits,
        balanceCredits: debit.balanceCredits,
        shortfallCredits: debit.shortfallCredits,
        userId,
        origin,
        message: debit.message,
      });
    }
    // A no-op debit (a full admin, lib/credits/debit.ts check 0a) moved no
    // money, so the receipt must not claim it did.
    if (!debit.metered) return { charged: 0, refunded: 0, netCredits: net };
    return {
      charged: desired - net,
      refunded: 0,
      netCredits: desired,
    };
  }

  const refund = await refundCreditsInTx(tx, {
    userId,
    refType: SCHEDULED_POST_REF_TYPE,
    refId: postId,
    idempotencyKey,
    credits: net - desired,
    memo: onPremiumRail
      ? `Premium post adjustment: now ${targetCount} platform(s) — ${origin}`
      : `Premium post refund: moved off the partner rail — ${origin}`,
  });
  // `NOTHING_TO_REFUND` is not an error — it means the ledger says this post
  // never paid, which is the honest answer and never a reason to fail an edit.
  const refunded = refund.ok ? refund.refundedCredits : 0;
  return { charged: 0, refunded, netCredits: net - refunded };
}

/**
 * ⛳ EXTENSION POINT 3 of 3 — THE PROMOTION CHARGE (closes `PROMOTION_SEAM`).
 *
 * Called when an EXISTING row becomes publishable, as opposed to when a row is
 * created. Read `PROMOTION_SEAM` above for the hole this closes and why it
 * needs two call sites.
 *
 * ─── HOW THIS DIFFERS FROM EXTENSION POINT 2, AND WHY ─────────────────────
 *
 * 1. ORIGIN IS NOT CONSULTED. `CHARGEABLE_SCHEDULE_ORIGINS` answers "was
 *    CREATING this row a deliberate scheduling act", which is the right
 *    question at insert time and the WRONG one here. By the time a row is being
 *    made publishable, every origin's row is a real post going out: a planner
 *    shell that got a video is a post, and an `EDIT_REQUEST_DELIVERY` row being
 *    scheduled is the exact moment ./types.ts:70 says the posting credits fall due
 *    ("the 8 EDIT credits were already taken at request submission" — those are
 *    a different action at a different rate; this is the PREMIUM_POST charge,
 *    and charging it here is what makes an edited PREMIUM post cost
 *    `8 + targetCount` rather than 8 — while an edited post on the free API
 *    rail still costs just the 8, and the PREMIUM_POST leg now scales with the
 *    platform count exactly as it does at creation).
 *    So the only shape condition is `hasVideo` — there is nothing to publish
 *    without one.
 *
 * 2. A TRANSACTION IS OPTIONAL, NOT REQUIRED. Extension point 2 fails CLOSED on
 *    a missing `tx` because its row is created inside one and a non-atomic
 *    debit could bill for a post that rolled back. Here the ordering IS the
 *    safety argument instead: BOTH call sites charge BEFORE the write that
 *    makes the post publishable. A refusal throws, and the post is left exactly
 *    as unpublishable as it already was — no `publishJobId`, no Sheet row, no
 *    queue entry. There is nothing to unwind, so demanding a transaction would
 *    only force callers to open one for no benefit. When a caller does have one
 *    (it does not today), it is used.
 *
 * 3. IT IS SAFE TO CALL ON AN ALREADY-CHARGED POST, and every call site does.
 *    `alreadyChargedForPost` answers that in one read and returns — see its
 *    docblock for "the price is fixed at first charge" and the precedent it
 *    follows. An already-paid post is therefore never blocked from publishing
 *    by a balance that has since fallen, which is what lets this be a blanket
 *    call rather than a conditional one.
 *
 * 4. ⛳ IT DOES NOT DECIDE WHETHER THE POST IS PREMIUM — THE CALLER'S ALREADY
 *    RESOLVED `destination` DOES. THIS IS THE WHOLE FIX (2026-08-12).
 *
 *    This seam used to re-derive premium-ness itself, through
 *    `isPremiumRailIntent` → `resolvePublishRouting`, from a plan and a
 *    `campaignBoosted` it looked up on its own. `resolvePublishDestination`
 *    did the SAME derivation, separately, to decide where the post actually
 *    goes. Two derivations over mutable state is two answers:
 *
 *      · routed EXTERNAL_SHEET, then the campaign is un-boosted before the
 *        charge re-reads it → the partner delivers, NOTHING is charged;
 *      · routed PUBLISH_QUEUE, then the campaign is boosted before the charge
 *        re-reads it → credits taken for a post that auto-published free.
 *
 *    Threading `campaignBoosted` on the intent only helped a caller who
 *    remembered to. Taking the DESTINATION as a required argument means the
 *    disagreement is not merely unlikely, it is unrepresentable: there is
 *    exactly one derivation per delivery, it happens in
 *    `resolvePublishDestination`, and this function consumes its verdict.
 *    "Went to the partner" and "paid for the partner" are now the same fact.
 *
 *    ⚠️ Pass the destination you are ABOUT TO ACT ON, resolved in the same
 *    snapshot (ideally the same transaction) as the write that commits it.
 *    Re-resolving it a second time to feed this argument re-opens the hole.
 *
 * 5. ⛳ IT REPORTS WHETHER **THIS CALL** MOVED MONEY (2026-08-13), because the
 *    caller that has to compensate cannot otherwise tell.
 *
 *    Every `return` above the debit is a post that owes nothing here — free by
 *    rail, free by shape, free by plan, or ALREADY PAID. A caller that fails
 *    after the fact and wants to hand the credits back must distinguish those
 *    from a genuine debit, and `refundUnplaceableScheduledPost` cannot: it
 *    refunds the NET outstanding balance for the reference, so firing it after
 *    an "already paid" no-op would give back a charge some EARLIER, still-live
 *    delivery is carrying. `{ charged: false }` is the caller's licence not to.
 *
 *    Additive: `void` callers keep compiling and keep ignoring it.
 */
export async function recordScheduledPostPublishable(
  intent: ScheduleIntent,
  postId: string,
  destination: PublishDestination,
): Promise<{ charged: boolean }> {
  // (1) ⛳ THE RAIL, AS DECIDED — never as re-derived. The API rail is free on
  // every plan (owner 2026-08-08), so a post going to the publish queue costs
  // nothing and must not touch the credit tables at all.
  if (destination !== "EXTERNAL_SHEET") return { charged: false };

  // (2) Nothing to publish → free, and no credit table is touched. Deliberately
  // NOT an origin check — see the docblock. (`resolvePublishDestination` cannot
  // return EXTERNAL_SHEET without `hasVideo` either; this is the independent
  // second line, kept because it is the shape check this seam owns.)
  if (!intent.hasVideo) return { charged: false };

  // (3) The EFFECTIVE plan, fail-CLOSED on a missing user.
  const plan =
    intent.plan ??
    (await loadEffectivePlan(intent.userId, intent.tx ?? undefined));
  if (plan === null) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      "the row owner has no User record, so no effective plan could be resolved",
    );
  }

  // (4) OWNER SPEC Q8 — LITE/FREE/ADMIN/ULTRA are outside the credit system.
  if (!isCreditMeteredPlan(plan)) return { charged: false };

  // (5) ALREADY PAID → nothing to do, and nothing to re-price. See
  // `scheduledPostChargeState` for the policy, its precedent, and why the
  // question is NET rather than "has the key been claimed" — a REFUNDED post
  // has paid nothing, and answering otherwise shipped it premium for free.
  const charge = await scheduledPostChargeState(intent, postId);
  if (charge.paid) return { charged: false };

  // (6) Charge. Uses the caller's transaction when there is one; otherwise its
  // own. `unitCount` comes from the caller's validated set or from a read
  // fenced inside that transaction — never an unfenced count.
  const unitCount = await premiumPostUnitCount(intent, postId);
  if (unitCount === 0) return { charged: false };
  const input = {
    userId: intent.userId,
    plan,
    action: SCHEDULED_POST_BILLABLE_ACTION,
    unitCount,
    refType: SCHEDULED_POST_REF_TYPE,
    refId: postId,
    // ⛳ NOT `scheduledPostChargeKey(postId)` UNCONDITIONALLY — see
    // `scheduledPostChargeState`. After a refund the original key is still
    // claimed on the append-only ledger, and `debitCredits` replay-acks a
    // claimed key without moving money, so re-charging under it would report
    // success and bill nothing.
    idempotencyKey: charge.idempotencyKey,
    memo: `Premium (partner warmup + post), ${unitCount} platform(s) — ${intent.origin}`,
  };
  const debit = intent.tx
    ? await debitCreditsInTx(intent.tx, input)
    : await debitCredits(input);

  if (!debit.ok) {
    throw new ScheduleCreditsRefusedError({
      reason: debit.reason,
      requiredCredits: debit.requiredCredits,
      balanceCredits: debit.balanceCredits,
      shortfallCredits: debit.shortfallCredits,
      userId: intent.userId,
      origin: intent.origin,
      message: debit.message,
    });
  }

  // ⛳ THE DEBIT COMMITTED (or, with a caller `tx`, is committing with it). This
  // is the ONE return that licenses a compensating refund — see point 5.
  return { charged: true };
}
