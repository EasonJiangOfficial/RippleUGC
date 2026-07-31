/**
 * Shared scheduling layer — EXTENSION POINTS.
 *
 * This file is where the Hyper Credits engine meets the product. Before it,
 * `lib/credits/**` was ~2,800 lines of tested engine with exactly ONE non-test
 * caller in the whole repo (`lib/editor/requests.ts:335`, the 4-credit EDIT
 * charge) — nothing anywhere charged for a POST. The 1-credit POST charge lives
 * here, and ONLY here, because all seven `ScheduledPost` creators route through
 * `lib/scheduling/create.ts` (see ./types.ts for why that layer exists).
 *
 * Nothing in this file may import `next/*`, `next-auth` or `@/lib/plan` —
 * see the boundary note in `./types.ts`. `lib/credits/**` is Prisma-only by
 * construction and enforced by its own boundary suite, so importing it here is
 * safe and is what keeps the worker able to load this module.
 */
import { isCreditMeteredPlan } from "@/lib/credits/plans";
import { debitCreditsInTx, type DebitRefusalReason } from "@/lib/credits/debit";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import type { ScheduleIntent, ScheduleOrigin } from "./types";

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
 * The origins that pay the 1-credit POST charge.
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
 *                       ⚠️ See `CHARGE_UNWIRED_ORIGINS` — not live yet.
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
 *                       4 EDIT credits were ALREADY taken at submission
 *                       (lib/editor/requests.ts:335). This row lands with a
 *                       video but with no targets and no `publishJobId`, so it
 *                       is not yet a scheduled post — charging here would bill
 *                       5 credits for one edit. ./types.ts:70 states the rule
 *                       verbatim: "this origin must never itself trigger a
 *                       debit."
 *
 * The `hasVideo` conjunct below is a second, independent guard: even a
 * chargeable origin does not pay for a row with nothing to publish.
 */
export const CHARGEABLE_SCHEDULE_ORIGINS: ReadonlySet<ScheduleOrigin> = new Set<ScheduleOrigin>([
  "CREATOR_API",
  "DRIVE_BATCH_IMPORT",
  "DRIVE_WATCH_WORKER",
]);

/**
 * ⚠️ CHARGEABLE, BUT NOT YET CHARGED — the one honest gap in this wiring.
 *
 * `DRIVE_WATCH_WORKER` (worker/index.ts:4955) creates its row inside a
 * `$transaction({ maxWait: 5s, timeout: 10s })` but does not pass that `tx` on
 * the intent, and `worker/**` is owned by a different unit. Without the handle
 * the debit cannot join the insert's transaction, and the alternatives are all
 * worse than waiting:
 *
 *   - debiting on a SEPARATE connection cannot see the uncommitted row, so a
 *     refusal could not roll it back and a compensating delete would target a
 *     row that is not visible yet;
 *   - throwing would take a LIVE feature offline — the poller's catch deletes
 *     the Video and its `(userId, driveFileId)` dedupe marker, so every
 *     watch-folder delivery would stall.
 *
 * So this origin is skipped EXPLICITLY and visibly rather than silently, and
 * `__tests__/credit-charge.test.ts` pins both the skip and the fact that it is
 * the ONLY one. THE ENTIRE FIX IS TWO LINES AT worker/index.ts:4956 — add
 * `tx,` and `plan: await loadEffectivePlan(folder.userId, tx),` to the intent
 * — and then delete this set. Until then, watch-folder imports are free.
 */
export const CHARGE_UNWIRED_ORIGINS: ReadonlySet<ScheduleOrigin> = new Set<ScheduleOrigin>([
  "DRIVE_WATCH_WORKER",
]);

/**
 * ⚠️ PROMOTION_GAP — a chargeable post that this seam structurally cannot see.
 *
 * A `CREATOR_DRAFT` shell is free because it has no video. It becomes a real,
 * publishable post when the creator attaches one through
 * `PATCH /api/posts/[id]` — which is an UPDATE, so it never reaches a
 * row-CREATION hook. The same is true of `EDIT_REQUEST_DELIVERY` rows, which
 * land with a video but no targets and no `publishJobId` and are scheduled by a
 * later update (./types.ts:63-73 says the POST credit is owed at exactly that
 * moment).
 *
 * This is not a new hole: `app/api/posts/draft/route.ts:113-117` already claims
 * the OLD daily quota is "enforced via PATCH `/api/posts/[id]`" and there is no
 * such call, so promotion bypasses BOTH metering systems today.
 *
 * Closing it needs a second seam on the UPDATE path — most naturally in
 * `lib/scheduling/enqueue.ts`'s `enqueueScheduledPublish`, which every publish
 * mint already routes through and which receives a `ScheduleIntent`. Both files
 * belong to other units. Recorded here, next to the charge, so it cannot be
 * mistaken for an oversight.
 */
export const PROMOTION_GAP =
  "PATCH /api/posts/[id] promotes a videoless shell to a real post without a charge";

/**
 * Does this row cost a credit?
 *
 * Origin AND `hasVideo`. Two independent conditions rather than one, because
 * they fail differently: the origin set answers "was this a user's deliberate
 * scheduling act", `hasVideo` answers "is there anything here to publish". A
 * planner shell created through `CREATOR_API` (there is no such path today, but
 * a future one is cheap to add) must still be free.
 *
 * Exported so tests and future call sites can ask the question without
 * attempting a charge.
 */
export function isChargeableScheduleIntent(intent: ScheduleIntent): boolean {
  return CHARGEABLE_SCHEDULE_ORIGINS.has(intent.origin) && intent.hasVideo;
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
 * in this repo fails OPEN on error, `lib/usage/meter.ts` is documented lossy,
 * and `incrementPostUsage` is an outright no-op with two live call sites that
 * look like real quota debits. A credit engine that joined them would be
 * indistinguishable from working.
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
 * ⛳ EXTENSION POINT 2 of 2 — THE 1-CREDIT POST CHARGE (owner spec Q1/Q3/Q6/Q8).
 *
 * Called immediately after a successful insert, INSIDE the caller's
 * transaction, with the ids that were actually created.
 *
 * ─── ORDER OF CHECKS, ALL OF WHICH ARE LOAD-BEARING ───────────────────────
 * 1. NOT A CHARGEABLE ROW → return. Nothing is read; a planner shell or a
 *    digest-minted slot must not even touch the credit tables.
 * 2. ORIGIN NOT WIRED YET → return. See `CHARGE_UNWIRED_ORIGINS`.
 * 3. RESOLVE THE EFFECTIVE PLAN. From the intent when the caller supplied it,
 *    else Prisma-only from the row owner. A user row that does not exist is
 *    fail-CLOSED (throw), never "not metered".
 * 4. NOT CREDIT-METERED → return, having touched NOTHING (owner spec Q8).
 *    ⚠️ THIS CHECK MUST STAY ABOVE THE `tx` REQUIREMENT BELOW. A LITE creator
 *    must never be blocked by a credits error — not by an insufficient
 *    balance, and not by our own plumbing either. Move it down and a missing
 *    `tx` would start throwing at LITE users about a currency they are not
 *    metered on, which is the single most likely way this design goes wrong
 *    (lib/credits/plans.ts's file header; lib/credits/__tests__/lite-not-metered.test.ts).
 * 5. NO TRANSACTION → throw. Fail closed; see `ScheduleChargeUnroutableError`.
 * 6. DEBIT, one per created row, keyed on the post id.
 *
 * ─── WHY A LOOP AND NOT A SINGLE `unitCount` ──────────────────────────────
 * Each row is an independently refundable post, so each needs its own
 * `(refType, refId)` pair — one aggregated 3-credit entry against one post id
 * could never be refunded for the second post alone. `createScheduledPostRows`
 * (the planner's `createMany`) passes an EMPTY id list by design, and that
 * origin is free anyway, so the loop is one iteration in every live path today.
 *
 * ─── COMPENSATING DELETES UPSTREAM ────────────────────────────────────────
 * The ULTRA script drop deletes its just-created row if `linkReferenceVideo`
 * fails, and the Drive watch worker can delete the Video (cascading to the
 * post). Neither origin is charged, so neither can strand a debit. If that ever
 * changes, the charge is already reversible: `refundCredits` with
 * `SCHEDULED_POST_REF_TYPE` + the post id gives it all back, bounded by what
 * was taken.
 */
export async function recordScheduledPostsCreated(
  intent: ScheduleIntent,
  postIds: readonly string[],
): Promise<void> {
  // (1) Free by shape or by origin — no read, no write, no credit table touched.
  if (!isChargeableScheduleIntent(intent)) return;

  // (2) Chargeable in principle, not yet plumbed. Deliberate and pinned by test.
  if (CHARGE_UNWIRED_ORIGINS.has(intent.origin)) return;

  if (postIds.length === 0) return;

  // (3) The EFFECTIVE plan. `intent.tx` is passed when present so the plan is
  // read in the same snapshot as the row being charged for.
  const plan =
    intent.plan ?? (await loadEffectivePlan(intent.userId, intent.tx ?? undefined));
  if (plan === null) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      "the row owner has no User record, so no effective plan could be resolved",
    );
  }

  // (4) OWNER SPEC Q8 — LITE (and FREE / ADMIN / ULTRA) are OUTSIDE the credit
  // system, not short of credits. Return before the transaction requirement
  // below, before any balance read, and before any write.
  if (!isCreditMeteredPlan(plan)) return;

  // (5) Fail closed rather than create an uncharged post.
  const tx = intent.tx;
  if (!tx) {
    throw new ScheduleChargeUnroutableError(
      intent.origin,
      intent.userId,
      "the intent carries no `tx`, so the debit cannot commit with the row",
    );
  }

  // (6) Charge. Same transaction as the insert (lib/credits/debit.ts:31).
  for (const postId of postIds) {
    const debit = await debitCreditsInTx(tx, {
      userId: intent.userId,
      plan,
      action: "POST",
      unitCount: 1,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      idempotencyKey: scheduledPostChargeKey(postId),
      memo: `Scheduled post (${intent.origin})`,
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
