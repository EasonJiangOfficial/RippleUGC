/**
 * lib/planner/batch-plan.ts — MAY THIS CREATOR STAGE **THESE N CLIPS**, AND IS
 * IT ONE ANSWER?
 *
 * Owner's ask: a creator posting several times a day adds planner rows ONE AT A
 * TIME, which is brutal. This module is the arithmetic and the verdicts behind
 * doing fifty at once. PURE — no Prisma, no fetch, no React — because the
 * number the creator is shown BEFORE they press and the number the server
 * proves AFTER they press must come from one function fed one shape, or they
 * are two rules.
 *
 * ── Ported from V2's `lib/planner/batch-plan.ts` (~1,083 lines → this) ───────
 *
 * THREE UNRELATED FEATURES WERE BRAIDED THROUGH V2'S BATCH PLANNER AND NONE OF
 * THEM CAME ACROSS. They are named here so nobody re-adds one believing it was
 * an oversight:
 *
 *   1. CREDITS / THE PREMIUM RAIL. V2's `evaluateBatchPremium` quoted a batch
 *      in credits against a balance. Main has no per-post charge and credits
 *      are permanently forbidden here, so the whole premium vocabulary
 *      (`PremiumRailGate`, `perPostCredits`, `shortfallCredits`,
 *      `batchPremiumCostNote`) is DELETED rather than adapted. The one
 *      structural idea worth keeping — *a batch is priced and refused as ONE
 *      thing* — survives as {@link evaluateBatchPlan}'s day-cap branch.
 *
 *   2. AUTO-EDIT / EDITOR-POOL ASSIGNMENT. V2 let a batch item carry
 *      `autoEdit`, `assetPaths` and `referenceVideoId` and raise an
 *      `EditRequest` per item. That model family does not exist on main and
 *      main's editing substrate is owned elsewhere
 *      (`lib/planner/batch-handoff.ts` is the hand-off flow, and it is a
 *      DIFFERENT press). A batch-plan item is a clip and a time, nothing more.
 *
 *   3. THE ASK-AGENT CONFIRM DOOR. V2's route swapped the request body for a
 *      server-held agent proposal on a `proposalId`. Separate feature, and its
 *      vocabulary (`STALE_PROPOSAL_MESSAGE`, `openConfirmDoor`) is absent here.
 *
 * ⚠️ `lib/scheduling/*` (~2,562 lines) IS DELIBERATELY NOT PORTED. Its entire
 * reason for existing was routing a CREDIT CHARGE so the charge could not drift
 * across eight row-creators. Main has no charge to route, so the route below
 * writes its rows directly and there is no indirection to keep honest.
 *
 * ── ONE REFUSAL VOCABULARY, NOT TWO ─────────────────────────────────────────
 * {@link BatchFailureCode} is `BatchHandoffFailureCode` from
 * `lib/planner/batch-handoff.ts` widened by exactly one member
 * (`DRIVE_IMPORT_FAILED`, which the hand-off flow has no source for). It is an
 * EXTENSION, not a fork: adding a code there adds it here, and the retry
 * semantics of every shared member are read from that module rather than
 * restated.
 *
 * ── ORDER IS THE CONTRACT (the same order batch-handoff.ts fixed) ────────────
 *   1. GATE UNKNOWN     — fail closed while the plan fetch is in flight.
 *   2. THE DAY CAP      — QUANTITATIVE. A creator over a hard number is told
 *                         THAT, first.
 *   3. TOO MANY ITEMS   ┐ ASSEMBLY. Reported LAST, always, so a quantitative
 *   4. DUPLICATE REFS   ┘ blocker is never hidden behind a fixable slip.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE. `tailwind.config.ts`'s `content` globs
 * cover ./app and ./components only; a class literal in lib/ is silently
 * purged. Copy and numbers here, pixels in the component.
 */
import {
  RETRYABLE_HANDOFF_FAILURE_CODES,
  type BatchHandoffFailureCode,
} from "@/lib/planner/batch-handoff";

// ═══════════════════════════════════════════════════════════════════════════
// BOUNDS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The most items ONE batch may carry.
 *
 * 50, matching `POST /api/videos/from-drive-batch`'s existing `.max(50)` — the
 * only other bulk path in the product — so a creator who can select 50 files
 * for a Drive import is not told a different number here for no reason.
 *
 * It is an ANTI-RUNAWAY bound, not a product limit: the real ceiling on how
 * many videos a creator can put into a day is the plan's `postsPerDay`, applied
 * by {@link evaluateBatchPlan}. Deliberately NOT `MAX_BATCH_HANDOFF_ITEMS`
 * (10) — that number bounds how many videos one editor is handed at once, which
 * is a person's workload, not a row count.
 */
export const MAX_BATCH_ITEMS = 50;

/** Default hours between consecutive rows when the creator auto-spreads. */
export const DEFAULT_BATCH_INTERVAL_HOURS = 4;

/** Bounds on the spread interval. 0 would stack every row on one instant. */
export const MIN_BATCH_INTERVAL_HOURS = 0.25;
export const MAX_BATCH_INTERVAL_HOURS = 168; // one week

/**
 * The two sources a batch can draw from.
 *
 * ⚠️ `upload` MUST WORK WITH NO DRIVE INVOLVEMENT WHATSOEVER, and that is a
 * product decision. V2's first cut made a Drive folder scan step ONE of a
 * linear flow, so a creator with fifty files on their laptop could not use the
 * batch importer at all. Drive stays because it is a legitimate source for
 * creators whose editor delivers there; it is never again the only door.
 */
export type BatchSource = "upload" | "drive";

// ═══════════════════════════════════════════════════════════════════════════
// SPREADING N ROWS OVER TIME
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `count` UTC instants starting at `startISO`, `intervalHours` apart.
 *
 * ⛳ THE WHOLE REASON BATCH PLANNING IS WORTH BUILDING. Fifty rows all landing
 * on the same instant is fifty rows the creator now has to re-time one at a
 * time, i.e. the exact chore the batch was meant to remove.
 *
 * Strictly increasing, so no two rows in one batch can collide: the step is
 * clamped to at least {@link MIN_BATCH_INTERVAL_HOURS} BEFORE it is multiplied,
 * which is what makes "no collisions" a property of the arithmetic rather than
 * a thing the caller must remember to check.
 *
 * Returns `[]` for a malformed start or a non-positive count rather than
 * throwing — the caller renders "pick a start time", and a throw in a render
 * path is a blank screen.
 */
export function spreadSchedule(args: {
  readonly startISO: string;
  readonly intervalHours: number;
  readonly count: number;
}): readonly string[] {
  const { startISO, intervalHours, count } = args;
  if (!Number.isInteger(count) || count <= 0) return [];
  const start = new Date(startISO);
  if (Number.isNaN(start.getTime())) return [];

  // A zero or negative interval would stack every row on one instant, which is
  // indistinguishable from the bug this function exists to prevent. CLAMP
  // rather than reject: the creator typed a number in a box, and refusing the
  // whole batch over it is disproportionate.
  const step = Math.min(
    MAX_BATCH_INTERVAL_HOURS,
    Math.max(
      MIN_BATCH_INTERVAL_HOURS,
      Number.isFinite(intervalHours)
        ? intervalHours
        : DEFAULT_BATCH_INTERVAL_HOURS,
    ),
  );

  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(new Date(start.getTime() + i * step * 3_600_000).toISOString());
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE WHOLE-BATCH GATE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Everything {@link evaluateBatchPlan} needs, and nothing that would drag
 * Prisma into this module.
 *
 * Structurally satisfied by both the server's `remainingPostsToday(userId)`
 * (lib/plan.ts) and whatever the composer fetches to render its quote — which
 * is the point: the refusal shown before the button and the refusal proved
 * after it come from one function fed one shape.
 */
export interface BatchPlanGate {
  /**
   * Posts this creator may still create today, or `null` for an uncapped plan.
   * `PLAN_LIMITS[plan].postsPerDay` minus `countPostsCreatedToday` — see
   * `remainingPostsToday` in lib/plan.ts. Read as-is; never recomputed here.
   */
  readonly remainingPostsToday: number | null;
}

/**
 * The only two things the gate reads off one staged item.
 *
 * ⛳ `hasVideo` IS NOT COSMETIC — IT IS WHAT THE DAY CAP CHARGES.
 * `countPostsCreatedToday` counts `scheduledPost` rows with
 * `videoId: { not: null }`, so a videoless planner row costs ZERO quota (this
 * is the existing, documented rule — see `POST /api/posts/draft`, which says so
 * in prose). A batch of fifty empty planning rows therefore cannot be refused
 * by the day cap, and a batch of fifty clips can. Charging the day cap for
 * every item regardless would invent a rule main does not have.
 */
export interface BatchPlanItem {
  /** Stable per-item key, minted at staging time and preserved by every retry. */
  readonly ref: string;
  /** Does this item carry a `Video` row? See the note above. */
  readonly hasVideo: boolean;
}

export type BatchPlanBlockedReason =
  | "DAILY_POST_CAP"
  | "TOO_MANY_ITEMS"
  | "DUPLICATE_REFS";

export type BatchPlanOffer =
  | {
      /** `GATE_UNKNOWN` while the plan fetch is in flight — fail closed. */
      readonly offered: false;
      readonly reason: "GATE_UNKNOWN";
      readonly detail: string;
    }
  | {
      readonly offered: true;
      readonly blocked: {
        readonly reason: BatchPlanBlockedReason;
        readonly detail: string;
      } | null;
      /** How many rows this batch would mint. */
      readonly itemCount: number;
      /** How many of those carry a video, i.e. cost day-cap quota. */
      readonly videoCount: number;
      readonly remainingPostsToday: number | null;
      /** `videoCount - remainingPostsToday`, floored at 0. */
      readonly shortfallPosts: number;
    };

/**
 * ⛳ MAY THIS CREATOR STAGE **THESE ITEMS**, AS ONE THING?
 *
 * ═══ THE BUG THIS FUNCTION EXISTS TO MAKE IMPOSSIBLE ══════════════════════
 * Every per-item rule on main fires ONE ROW AT A TIME. `canCreatePost`
 * (lib/plan.ts) is the clearest case: a creator with three posts left who
 * stages ten clips would succeed three times and be refused seven, having
 * already committed three rows they cannot undo in one press. THE WHOLE BATCH
 * IS MEASURED HERE, QUOTED HERE, AND REFUSED HERE.
 *
 * ⚠️ IT REFUSES; IT DOES NOT TRUNCATE. V2's `allocateDayCap` split the batch
 * into a fitting prefix and a deferred tail, which reads well and is the wrong
 * shape for main: it commits a partial batch the creator did not ask for and
 * then asks them to reconcile which files did and did not land. One press, one
 * answer, one shortfall number that says exactly how many to take out.
 * `allocateDayCap` is therefore NOT ported — with whole-batch semantics it
 * would be dead code, and a truncation helper sitting next to a gate that never
 * truncates is an invitation to use it.
 *
 * @param gate `null` while the plan fetch is in flight → not offered.
 */
export function evaluateBatchPlan(
  gate: BatchPlanGate | null,
  items: readonly BatchPlanItem[],
): BatchPlanOffer {
  // 1. FAIL CLOSED. An in-flight gate is not a permissive gate: offering the
  //    control now and refusing on press is the enabled-then-403 shape this
  //    repo has shipped three times.
  if (!gate) {
    return {
      offered: false,
      reason: "GATE_UNKNOWN",
      detail: "Checking how many you can plan today…",
    };
  }

  const itemCount = items.length;
  const videoCount = items.filter((i) => i.hasVideo).length;
  const remainingPostsToday = gate.remainingPostsToday;
  const shortfallPosts =
    remainingPostsToday === null
      ? 0
      : Math.max(0, videoCount - Math.max(0, remainingPostsToday));

  const base = {
    offered: true as const,
    itemCount,
    videoCount,
    remainingPostsToday,
    shortfallPosts,
  };

  // An empty tray is not a refusal. A creator who has staged nothing yet is
  // mid-flow, and shouting a rule about a thing they have not done is noise.
  // The caller disables its own submit on `itemCount === 0`.
  if (itemCount === 0) return { ...base, blocked: null };

  // ── 2. QUANTITATIVE, FIRST ────────────────────────────────────────────────
  if (shortfallPosts > 0) {
    const left = Math.max(0, remainingPostsToday ?? 0);
    return {
      ...base,
      blocked: {
        reason: "DAILY_POST_CAP",
        detail:
          left === 0
            ? `You have used all of today's posts, and this batch has ${videoCount}. Plan them tomorrow.`
            : `You can post ${left} more ${left === 1 ? "video" : "videos"} today and this batch has ${videoCount}. Take out ${shortfallPosts}, or plan the rest tomorrow.`,
      },
    };
  }

  // ── 3. ASSEMBLY, LAST ─────────────────────────────────────────────────────
  if (itemCount > MAX_BATCH_ITEMS) {
    const over = itemCount - MAX_BATCH_ITEMS;
    return {
      ...base,
      blocked: {
        reason: "TOO_MANY_ITEMS",
        detail: `One batch can plan at most ${MAX_BATCH_ITEMS} videos. Take out ${over} and plan ${over === 1 ? "it" : "them"} in a second batch.`,
      },
    };
  }

  // Two items under one `ref` would make the outcome list unmatchable — the
  // creator would be told one row failed with no way to know which file it was.
  // Only reachable from a hand-built request or a ref generator that repeats.
  const seen = new Set<string>();
  const doubled = new Set<string>();
  for (const item of items) {
    if (seen.has(item.ref)) doubled.add(item.ref);
    seen.add(item.ref);
  }
  if (doubled.size > 0) {
    return {
      ...base,
      blocked: {
        reason: "DUPLICATE_REFS",
        detail:
          "Two of these clips have the same id. Clear the batch and stage them again.",
      },
    };
  }

  return { ...base, blocked: null };
}

/** The submit label, for N items. */
export function batchPlanLabel(itemCount: number): string {
  return itemCount === 1 ? "Plan 1 video" : `Plan ${itemCount} videos`;
}

// ═══════════════════════════════════════════════════════════════════════════
// OUTCOMES — PARTIAL FAILURE IS THE NORMAL CASE, IN PHASE 1 ONLY
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Where an item's outcome was decided.
 *
 * Deliberately two phases and not one, because they fail for different reasons,
 * recover differently, and have OPPOSITE atomicity:
 *
 *   `source` — the browser turning a file into a `Video` row (an upload, or
 *              `POST /api/videos/from-drive`). PER ITEM and partial by nature:
 *              at N=50 an upload WILL drop and Drive WILL rate-limit, and
 *              losing the other 49 to that would be absurd.
 *   `plan`   — the server minting the rows. ALL-OR-NOTHING, one transaction.
 *              See {@link BatchFailureCode} `ROW_FAILED`.
 *
 * An item that dies in `source` never reaches the server at all, so a results
 * model with only server outcomes would report a batch of 50 as "37 planned"
 * and say nothing about the 13 that never made it.
 */
export type BatchPhase = "source" | "plan";

/**
 * Why an item did not become a planner row.
 *
 * A CODE, never a prose string, because two consumers read it: the retry button
 * (is this worth trying again?) and the copy (what do I tell them?). Matching
 * on a message is how "Rate limited" becomes un-retryable the day someone
 * rewords it.
 *
 * ⛳ IT IS `BatchHandoffFailureCode` PLUS ONE MEMBER, NOT A SECOND VOCABULARY.
 * `DRIVE_IMPORT_FAILED` is added because batch PLANNING has a Drive source and
 * the editor hand-off does not; every other code, and its retry semantics, is
 * the hand-off flow's, read from that module rather than restated here.
 */
export type BatchFailureCode = BatchHandoffFailureCode | "DRIVE_IMPORT_FAILED";

/**
 * Failure codes worth offering a "Retry the failures" button for.
 *
 * The hand-off flow's set, plus the two codes only this flow can emit.
 *
 * ⛳ `UNKNOWN_COMMIT` IS RETRYABLE HERE AND IS NOT IN THE HAND-OFF FLOW, AND
 * THAT DIFFERENCE IS THE POINT OF THIS PR. That code means "the request may
 * have committed and we do not know". It is safe to retry only when a second
 * attempt with the same identity cannot mint a second row — and this flow has
 * exactly that: `batchRunId` is REQUIRED by `POST /api/posts/batch-plan`, and
 * every row it writes commits a `BatchOperation` claim on
 * `(userId, flow, batchRunId, ref)` IN THE SAME TRANSACTION AS THE ROW, under a
 * database unique constraint. A replay is answered with the ORIGINAL row.
 *
 * ⚠️ THAT IS STRICTLY STRONGER THAN V2's, WHICH WAS A REDIS LEASE. V2's claim
 * expired after 15 minutes and its own docblock admits "a retry after it can
 * duplicate". A row in a unique index does not expire, so there is no residue
 * window here at all. The hand-off flow keeps `UNKNOWN_COMMIT` un-retryable
 * because it takes no claim — see `RETRYABLE_HANDOFF_FAILURE_CODES`. Do not
 * copy this membership over there without giving that flow a claim first.
 *
 * `DAY_CAP_REACHED` stays excluded: the cap resets at midnight, so retrying now
 * re-fails, and a button guaranteed to do nothing is worse than no button.
 * `REFUSED` for the same reason. `CANCELLED` because the creator chose it.
 */
export const RETRYABLE_FAILURE_CODES: ReadonlySet<BatchFailureCode> = new Set<
  BatchFailureCode
>([
  ...RETRYABLE_HANDOFF_FAILURE_CODES,
  "DRIVE_IMPORT_FAILED",
  "UNKNOWN_COMMIT",
]);

/** One item's final outcome. `ref` is the client's stable per-item key. */
export type BatchOutcome =
  | {
      readonly ref: string;
      readonly status: "planned";
      readonly postId: string;
      /**
       * True when this row was NOT minted by this attempt — a `BatchOperation`
       * claim already existed, so the ORIGINAL row is being returned.
       *
       * Reported rather than hidden because it is the honest answer to "did my
       * retry create 50 more rows?": no, and here is which ones it recognised.
       */
      readonly replayed?: boolean;
    }
  | {
      readonly ref: string;
      readonly status: "failed";
      readonly phase: BatchPhase;
      readonly code: BatchFailureCode;
      /** Human sentence for THIS item's row. Never parsed. */
      readonly message: string;
    };

/**
 * Mint the id that makes a retry idempotent — ONCE per batch run, client-side.
 *
 * Paired with each item's stable `ref`, `(userId, flow, batchRunId, ref)` is the
 * logical identity of one staged item's commit. The creator's Retry press must
 * reuse the SAME value: regenerating it is the bug, not the fix.
 *
 * A fresh one per "Plan these" press, NOT per staged item and NOT per attempt —
 * a creator who genuinely stages the same files again is asking for new rows
 * and must get them.
 */
export function newBatchRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The refs a retry should re-run — the failures, and ONLY the retryable ones.
 *
 * ⚠️ NEVER INCLUDES A `planned` ITEM. Re-running a success is exactly the
 * duplication a retry button exists to avoid ("do not lose the batch because
 * item 13 failed" must not become "get item 2 twice") — and while the
 * `BatchOperation` claim would catch it anyway, relying on the database to undo
 * a mistake the caller could simply not make is not a design.
 */
export function retryableRefs(
  outcomes: readonly BatchOutcome[],
): readonly string[] {
  return outcomes
    .filter((o) => o.status === "failed" && RETRYABLE_FAILURE_CODES.has(o.code))
    .map((o) => o.ref);
}

/**
 * ⛳ WHICH UGC DEAL DOES THIS ROW POST UNDER? The one rule, used by the batch
 * panel and by `POST /api/posts/batch-plan`, so the client's intent and the
 * server's reading of it cannot drift.
 *
 * ═══ THE TWO ANSWERS THAT LOOK ALIKE AND ARE NOT ══════════════════════════
 *   `undefined` / key absent → the creator never chose. FOLLOW THE BATCH, so a
 *                              later change to the batch select moves this row.
 *   `null`                   → the creator chose "No UGC Deal". A CHOICE. The
 *                              batch's deal must never leak back in.
 *
 * ⚠️ `??` ALONE CANNOT EXPRESS THIS, and in V2 three separate copies of
 * `item.campaignId ?? batchCampaignId` got it wrong the same way: each was
 * guarded by an `x ? { campaignId: x } : {}` spread that dropped the falsy
 * sentinel before `??` ever ran, so an explicit "No UGC Deal" arrived as an
 * absence and inherited the batch's deal.
 *
 * That is an APPROVAL bug, not a cosmetic one. `postNeedsApproval`
 * (lib/approval/gate.ts) branches on the attached campaign and the BRAND branch
 * wins outright: with a brand-owned deal on the post it reads
 * `campaign.requireApproval` and never the creator's own
 * `creatorRequireApproval`. A row wrongly carrying the batch's brand deal is
 * therefore gated by a flag its creator does not control.
 *
 * Returns `null`, never `undefined`, so callers writing `campaignId` to the
 * database have exactly one "no deal" shape to handle.
 */
export function resolveRowDeal(
  rowCampaignId: string | null | undefined,
  batchCampaignId: string | null | undefined,
): string | null {
  if (rowCampaignId !== undefined) return rowCampaignId;
  return batchCampaignId ?? null;
}
