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
import {
  evaluatePremiumRailOffer,
  premiumRailCredits,
  type PremiumRailGate,
  type PremiumRailBlockedReason,
  type PremiumRailHiddenReason,
} from "@/lib/plan/premium-rail";
// PURE (no imports), safe in the browser bundle this module also ships in.
import {
  MONTHLY_EDIT_LIMIT_MESSAGE,
  MONTHLY_EDITING_PAUSED_MESSAGE,
  paidEditUnits,
} from "@/lib/editor/ingredients";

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
      /**
       * Set when this row was ALSO sent to the editors (the creator marked it
       * for auto-editing). See {@link evaluateBatchEditAssign}.
       */
      readonly editRequestId?: string;
      /**
       * ⚠️ THE ROW LANDED AND ITS EDIT REQUEST DID NOT. Deliberately NOT a
       * `failed` outcome: the planner row is committed, so re-running this item
       * would mint a SECOND row for the same video — the exact duplication
       * {@link retryableRefs} exists to prevent.
       */
      readonly editFailure?: string;
      /**
       * ⚠️ THE ROW LANDED AND ITS REFERENCE VIDEO DID NOT — the agent-confirm
       * door only (`POST /api/posts/batch-plan` with a `proposalId`). Same
       * precedent as `editFailure`, for the same reason.
       */
      readonly referenceFailure?: string;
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

/**
 * The `<option>` value meaning "this row has NOT chosen a UGC Deal — follow the
 * batch's". Shared by both batch panels so the two per-row pickers cannot
 * disagree about which sentinel means "no override".
 *
 * It is NOT the empty string, and that is the point: "" is an explicit "No UGC
 * Deal", which is a CHOICE and must keep the row pinned to no deal when the
 * batch select later moves. A sentinel that could collide with a real campaign
 * id would silently pin rows to a deal nobody picked, hence the `__` shape a
 * cuid can never take.
 */
export const FOLLOW_BATCH_DEAL = "__follow_batch__";

// ═══════════════════════════════════════════════════════════════════════════
// THE DAY CAP
// ═══════════════════════════════════════════════════════════════════════════

/** What {@link allocateDayCap} decided for one item, by index. */
export interface DayCapAllocation {
  /** Indices (into the submitted array) that fit inside today's remaining cap. */
  readonly allowed: readonly number[];
  /** Indices that do NOT fit. Reported per item, never silently dropped. */
  readonly denied: readonly number[];
}

/**
 * Split `count` items into the ones that fit under today's remaining cap and
 * the ones that do not.
 *
 * ⚠️ IT TRUNCATES; IT NEVER REFUSES THE BATCH. The tempting alternative — 429
 * the whole request when `count > remaining` — throws away nineteen good rows
 * because the twentieth did not fit, which is the "never lose the whole batch"
 * rule inverted. The overflow comes back as `DAY_CAP_REACHED` outcomes so the
 * creator can see exactly which files to re-run tomorrow.
 *
 * ⚠️ IN ORDER, ALWAYS. Allocating the first `remaining` items rather than an
 * arbitrary subset is what makes the result predictable: the creator sees the
 * first seventeen planned and the last three deferred, which reads as a queue
 * rather than as a lottery.
 *
 * `remaining` is `Infinity` for an uncapped plan and is floored at 0, so a
 * negative (over-cap already, e.g. rows created by another path) denies
 * everything rather than wrapping into a huge allowance.
 */
export function allocateDayCap(args: {
  readonly count: number;
  readonly remaining: number;
}): DayCapAllocation {
  const count = Math.max(0, Math.trunc(args.count));
  const room = Number.isFinite(args.remaining)
    ? Math.max(0, Math.trunc(args.remaining))
    : count;
  const allowedCount = Math.min(count, room);
  const allowed: number[] = [];
  const denied: number[] = [];
  for (let i = 0; i < count; i += 1) {
    (i < allowedCount ? allowed : denied).push(i);
  }
  return { allowed, denied };
}

/** The sentence shown on a row the day cap deferred. */
export function dayCapMessage(limit: number): string {
  return `Daily post limit reached (${limit}/day). This one wasn't planned. Try again tomorrow.`;
}

/**
 * ⛳ THE ONE SENTENCE A STALE AGENT PROPOSAL GETS, on BOTH of its doors —
 * `GET /api/inspiration/ask/proposal/[id]` and the `proposalId` branch of
 * `POST /api/posts/batch-plan`. Both answer 410 and both say this.
 *
 * It lives HERE, in the module the confirm door already imports its vocabulary
 * from, rather than in `lib/inspiration/ask-proposal.ts` — that module answers
 * `"expired"` for FOUR distinct reasons (TTL elapsed, Redis unreachable, junk
 * payload, wrong owner) and deliberately makes them indistinguishable, so the
 * copy must not live next to the branch that knows which one it was.
 *
 * A PLAIN SENTENCE, no code, no id: the door is gone, and every recovery is the
 * same one. Naming which of the four reasons applied would make the id space
 * enumerable — see that module's docblock.
 */
export const STALE_PROPOSAL_MESSAGE =
  "This suggestion has expired, so nothing was added. Ask again and I will put a fresh one together.";

// ═══════════════════════════════════════════════════════════════════════════
// THE PREMIUM TOTAL
// ═══════════════════════════════════════════════════════════════════════════

export type BatchPremiumOffer =
  | { readonly offered: false; readonly reason: PremiumRailHiddenReason }
  | {
      readonly offered: true;
      readonly blocked: {
        readonly reason: PremiumRailBlockedReason;
        readonly detail: string;
      } | null;
      readonly creditMetered: boolean;
      /** What ONE premium post costs. */
      readonly perPostCredits: number;
      /** How many items in this batch are marked premium. */
      readonly premiumCount: number;
      /**
       * Platforms each premium row posts to, or `null` when they are not chosen
       * yet (a PLAN batch mints targetless rows). `null` makes `totalCredits` a
       * FLOOR rather than a promise — see {@link batchPremiumCostNote}.
       */
      readonly platformCount: number | null;
      /** ⛳ THE NUMBER THE CREATOR IS SHOWN. `perPostCredits × premiumCount`. */
      readonly totalCredits: number;
      readonly balanceCredits: number;
      /** `totalCredits - balanceCredits`, floored at 0. */
      readonly shortfallCredits: number;
    };

/**
 * ⛳ MAY THIS CREATOR MARK **THIS WHOLE BATCH** PREMIUM, AND WHAT IS THE TOTAL?
 *
 * ═══ THE BUG THIS FUNCTION EXISTS TO MAKE IMPOSSIBLE ══════════════════════
 * `evaluatePremiumRailOffer` answers the affordability question for **ONE**
 * post: `shortfall = requiredCredits - balance`. Reusing it for a batch is the
 * obvious move and it is wrong in the direction that costs the creator: a
 * creator holding 0.5 credits who marks twenty rows premium passes a one-post
 * affordability check, is shown a green control, and then discovers — nineteen
 * refusals later — that they could afford exactly one. The batch multiplies the
 * price; the single-post gate does not know that.
 *
 * So the two HIDE conditions and the freeze are delegated (they are the same
 * questions at any N, and duplicating them here is how the silent-downgrade
 * rule drifts), and ONLY the arithmetic is re-done against the total.
 *
 * ═══ WHAT IT DOES *NOT* CLAIM ═════════════════════════════════════════════
 * Nothing is charged when the batch commits. A batch row lands videoless-or-
 * videoed but ALWAYS targetless and never enqueued, so `BATCH_PLAN` is a FREE
 * origin and the `PREMIUM_POST` debit falls due later, when the creator
 * actually schedules the row (`recordScheduledPostPublishable`). The total here
 * is therefore a QUOTE for what the marked rows will cost when they go out —
 * which is the honest thing to show before someone commits twenty of them, and
 * exactly what the owner asked for ("the cost must be shown BEFORE they commit,
 * as one total").
 *
 * @param gate `null` while the gate fetch is in flight → hidden, per the
 *             fail-closed rule in `usePremiumRailGate`.
 * @param premiumCount how many items carry the premium mark. **0 is a real
 *             answer**: an unmarked batch is free and quotes 0, so a plain
 *             batch of twenty can never render a credit figure.
 * @param platformCount how many PLATFORMS each premium row posts to, or `null`
 *             when they are not chosen yet.
 *
 *             ⛔ REQUIRED, AND THAT IS THE FIX (2026-08-15). This argument used
 *             to be absent, so `evaluatePremiumRailOffer`'s `platformCount = 1`
 *             default applied: `PREMIUM_POST` is 0.5 credits PER PLATFORM at
 *             rate table v3, so twenty rows across three platforms were QUOTED
 *             at 10 credits and CHARGED 30. Every other caller of that function
 *             passes it; this one silently did not, and an optional parameter is
 *             exactly what let it. A required one makes the omission a compile
 *             error rather than a bill.
 *
 *             `null` is the third real answer, not a shrug: a PLAN batch mints
 *             TARGETLESS rows (see "WHAT IT DOES *NOT* CLAIM" above), so its
 *             platforms genuinely do not exist yet. It prices at the 1-platform
 *             FLOOR and {@link batchPremiumCostNote} says so ("from N credits …
 *             per platform"), which is the honest shape for a number that can
 *             only go up. A caller that KNOWS the count must pass it.
 * @param campaignBoosted is every premium row's campaign a BOOSTED campaign?
 *
 *             ⛔ REQUIRED, AND FOR A SHARPER REASON. This used to take
 *             `evaluatePremiumRailOffer`'s `campaignBoosted = true` default —
 *             an ENTITLEMENT defaulted ON. Marking premium on a NORMAL campaign
 *             was quoted a price and then silently downgraded to the free API
 *             rail at resolution time (`lib/scheduling/destination.ts` logs one
 *             `console.warn` and moves on), so the creator believed they had
 *             bought warmup and had not. There is no safe default in either
 *             direction — `true` sells something undeliverable, `false` would
 *             blank a legitimate control — so the caller must know and say.
 */
export function evaluateBatchPremium(
  gate: PremiumRailGate | null,
  premiumCount: number,
  platformCount: number | null,
  campaignBoosted: boolean,
): BatchPremiumOffer {
  // The floor is 1 platform for BOTH the unknown case and a momentarily-empty
  // selection — the same flooring `evaluatePremiumRailOffer` applies, so a batch
  // and a single post can never disagree about the price of one row.
  const perRowPlatforms =
    platformCount == null ? 1 : Math.max(1, Math.trunc(platformCount));
  const count = Math.max(0, Math.trunc(premiumCount));
  // Zero premium rows ⇒ the campaign gate does not apply. An unmarked batch
  // on a normal campaign must stay free and clickable; CAMPAIGN_NOT_BOOSTED
  // is only a refusal for rows that actually carry the premium mark.
  const single = evaluatePremiumRailOffer(
    gate,
    perRowPlatforms,
    count === 0 ? true : campaignBoosted,
  );
  if (!single.offered) return { offered: false, reason: single.reason };

  // ⛳ ALREADY THE PLATFORM-SCALED PRICE OF ONE ROW. `evaluatePremiumRailOffer`
  // multiplied the unit price by `perRowPlatforms`; this must not multiply again.
  const perPostCredits = single.requiredCredits;
  const totalCredits = perPostCredits * count;

  // Spec Q8 — a plan outside the credit system is shown NO number at all.
  if (!single.creditMetered) {
    return {
      offered: true,
      blocked: null,
      creditMetered: false,
      perPostCredits,
      premiumCount: count,
      platformCount: platformCount == null ? null : perRowPlatforms,
      totalCredits: 0,
      balanceCredits: 0,
      shortfallCredits: 0,
    };
  }

  const balanceCredits = single.balanceCredits;
  const shortfallCredits = Math.max(0, totalCredits - balanceCredits);

  // ⛳ EVERY REFUSAL THE SINGLE-POST PREDICATE MAKES IS FORWARDED — EXCEPT THE
  // ONE THIS FUNCTION EXISTS TO RE-DERIVE.
  //
  // This used to name ACCOUNT_FROZEN alone, so a reason added to
  // `PremiumRailBlockedReason` later was computed and then DROPPED: that is
  // exactly what happened to CAMPAIGN_NOT_BOOSTED, which arrived in 2026-08-12
  // and has been silently discarded here ever since — the batch rail's whole
  // missing gate. Listing the one EXCEPTION instead of the whole set is what
  // makes the next reason forward itself.
  //
  // INSUFFICIENT_CREDITS is that exception, and only it: the single-post
  // predicate computes affordability for ONE row, and the batch's own shortfall
  // (below) is the answer at N. Every other reason — a frozen account, an
  // un-boosted campaign — is true at any N and needs no re-derivation.
  if (single.blocked && single.blocked.reason !== "INSUFFICIENT_CREDITS") {
    return {
      offered: true,
      blocked: single.blocked,
      creditMetered: true,
      perPostCredits,
      premiumCount: count,
      platformCount: platformCount == null ? null : perRowPlatforms,
      totalCredits,
      balanceCredits,
      shortfallCredits,
    };
  }

  if (shortfallCredits > 0) {
    return {
      offered: true,
      blocked: {
        reason: "INSUFFICIENT_CREDITS",
        detail:
          `${count} premium ${count === 1 ? "post costs" : "posts cost"} ` +
          `${premiumRailCredits(totalCredits)}. You have ` +
          `${premiumRailCredits(balanceCredits)}. Top up, or unmark some.`,
      },
      creditMetered: true,
      perPostCredits,
      premiumCount: count,
      platformCount: platformCount == null ? null : perRowPlatforms,
      totalCredits,
      balanceCredits,
      shortfallCredits,
    };
  }

  return {
    offered: true,
    blocked: null,
    creditMetered: true,
    perPostCredits,
    premiumCount: count,
    platformCount: platformCount == null ? null : perRowPlatforms,
    totalCredits,
    balanceCredits,
    shortfallCredits: 0,
  };
}

/**
 * The premium mark's label, for N rows.
 *
 * ⚠️ NOT `PREMIUM_RAIL_LABEL`. That string is "Post **this one** from a real
 * device" — correct on the single-post composer, and a small lie on a control
 * that marks twenty rows at once. Reusing it read "Post this one from a real
 * device — all 6", which is two different quantities in one sentence. The
 * DESCRIPTION is still shared verbatim, because what the rail IS does not
 * change with the count.
 */
export function batchPremiumLabel(count: number): string {
  return count === 1
    ? "Post it from a real device"
    : `Post all ${count} from a real device`;
}

/**
 * The single sentence quoting a batch's total, or `null` when there is no
 * number to quote.
 *
 * Returns `null` for BOTH "nothing is marked premium" and "this plan is not
 * credit-metered", which are different reasons for the same correct output: no
 * credit words. Composing the sentence here rather than inline in the panel is
 * what makes "a plain batch never shows a price" a property a unit test can
 * assert without rendering anything.
 */
export function batchPremiumCostNote(offer: BatchPremiumOffer): string | null {
  if (!offer.offered) return null;
  if (!offer.creditMetered) return null;
  if (offer.premiumCount === 0) return null;
  // ⚠️ AND NOT WHEN THE BATCH IS BLOCKED. The refusal sentence already names
  // the same total ("20 premium posts cost 40 credits. You have 2…"), so
  // rendering both stacked two different sentences about one number on top of
  // each other — measured in the dark-mode harness shot, and the reason this
  // branch exists rather than an `&&` in the panel.
  if (offer.blocked !== null) return null;
  // ⛳ A FLOOR IS NOT A TOTAL, AND THE SENTENCE MUST NOT PRETEND OTHERWISE
  // (2026-08-15). `PREMIUM_POST` is 0.5 credits PER PLATFORM, so a batch whose
  // rows are still TARGETLESS — the PLAN path's normal case — has no total to
  // quote yet. It used to quote one anyway, at the 1-platform floor, and the
  // creator was then charged per platform. Saying "from" and naming the unit is
  // the difference between an estimate and a lie.
  if (offer.platformCount === null) {
    return (
      `${offer.premiumCount} of these will post from a real device — ` +
      `from ${premiumRailCredits(offer.totalCredits)}, ` +
      `${premiumRailCredits(offer.perPostCredits)} per platform each, ` +
      `charged when each one goes out.`
    );
  }
  return (
    `${offer.premiumCount} of these will post from a real device, ` +
    `${premiumRailCredits(offer.totalCredits)} in total, charged when each one goes out.`
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE EDIT ASSIGNMENT — SENDING BATCHED CLIPS TO THE EDITORS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The most clips ONE batch may send to the editors.
 *
 * ⚠️ UNCONFIRMED, AND IT IS A BLAST-RADIUS BOUND RATHER THAN A PRODUCT LIMIT.
 * 10, matching `MAX_INGREDIENTS_PER_REQUEST` — the only in-repo precedent for
 * "how many editor-bound things may ride on one action". Unlike a plain batch
 * row, an edit assignment is not free and not fast: each one is a server-side
 * object copy plus its OWN credit-charging transaction, all inside one
 * serverless invocation. Fifty of them is 200 credits charged against a
 * request that may well have been killed by a function timeout before it could
 * report which ones landed — and a client that retries a timed-out batch would
 * charge for them twice. The bound is refused UP FRONT, with nothing created,
 * so the creator un-marks some rows and re-submits rather than discovering it
 * halfway through.
 */
export const MAX_BATCH_EDIT_ITEMS = 10;

/**
 * ⛳ THE ONE SHAPE A "REFERENCE LINK" MUST HAVE (Codex finding).
 *
 * `evaluateBatchEditAssign`'s `hasReferenceVideo` used to be
 * `referenceVideoId.trim().length > 0` at BOTH call sites (the panel's
 * preview and the route's authority) — any non-blank text, including a
 * space-padded word, passed it and went on to charge up to
 * `MAX_BATCH_EDIT_ITEMS` (10) edit requests against a reference an editor
 * could never open. A scheme allowlist is the floor: this is stored VERBATIM
 * (`referenceVideoType: null`, see batch-edit-assign.ts) and rendered as a
 * raw hyperlink on the editor board, never scraped or otherwise proven, so
 * "parses as an absolute http(s) URL" is the only thing this function can
 * promise without changing that shape.
 *
 * Both callers (`BatchPlanPanel`'s live preview and the route's authority)
 * run this SAME check — one guard, not a preview rule and a separate charge
 * rule that can drift apart.
 */
export function isValidReferenceUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

/**
 * Everything {@link evaluateBatchEditAssign} needs, and nothing that would drag
 * Prisma into this module.
 *
 * Structurally satisfied by BOTH `CreatorEditRequestGate`
 * (lib/editor/creator-requests.ts, what the route holds) and
 * `EditRequestGateDto` (components/editing/edit-request-dto.ts, what the
 * browser holds) — which is the point: the number quoted before the button and
 * the number the server proves come from one function fed one shape.
 */
export interface BatchEditGate {
  readonly planEligible: boolean;
  readonly creditMetered: boolean;
  readonly balanceCredits: number;
  /** What ONE edit request costs. `EDIT_REQUEST_CREDIT_COST`, from the rate table. */
  readonly requiredCredits: number;
  readonly accountStatus: "ACTIVE" | "FROZEN" | null;
  /** The free trial's remaining SUBSIDISED edits, or null when not trial-funded. */
  readonly trialEditsRemaining?: number | null;
  /**
   * Included edits left this billing period (2026-10-23), or null when no
   * monthly limit applies. Only clips OVER it cost credits. Absent = not known
   * = nothing quoted; `createEditRequest` counts again under the lock.
   */
  readonly monthlyEditsRemaining?: number | null;
  /** The plan's monthly edit limit is 0 (an admin paused editing). */
  readonly editingPaused?: boolean;
}

export type BatchEditBlockedReason =
  | "ACCOUNT_FROZEN"
  | "TRIAL_EDIT_LIMIT"
  | "MONTHLY_EDIT_LIMIT"
  | "TOO_MANY_EDITS"
  | "NO_REFERENCE_VIDEO";

/**
 * The editors cannot be offered to this creator at all — and WHY, in words the
 * screen can print.
 *
 * ⚠️ THE `detail` LIVES HERE, NOT IN THE COMPONENT. Owner, 2026-08-15: *"make
 * sure lite auto-editing in any of the flows is greyed out and shows that they
 * need to upgrade and allows them to skip it"*. Before that ruling
 * `BatchMaterialScreen` simply OMITTED the whole toggle on this shape, so there
 * was no sentence to write anywhere. There is one now, and it belongs in the
 * blocked-reason system this module already owns — beside the `blocked.detail`
 * strings below — rather than being typed into the component, where it would
 * drift from them.
 */
export interface BatchEditUnavailable {
  readonly offered: false;
  /** `GATE_UNKNOWN` while the gate fetch is in flight — fail closed. */
  readonly reason: "GATE_UNKNOWN" | "PLAN_NOT_ELIGIBLE" | "EDITING_PAUSED";
  /** Plain words, printed next to the DISABLED toggle. Never a tooltip. */
  readonly detail: string;
  /** Does a plan change fix it? Drives the upgrade link, and nothing else. */
  readonly upgradeRequired: boolean;
}

export type BatchEditOffer =
  | BatchEditUnavailable
  | {
      readonly offered: true;
      readonly blocked: {
        readonly reason: BatchEditBlockedReason;
        readonly detail: string;
      } | null;
      readonly creditMetered: boolean;
      /** What ONE edit costs. */
      readonly perEditCredits: number;
      /** How many clips in this batch are marked for the editors. */
      readonly editCount: number;
      /**
       * ⛳ THE NUMBER THE CREATOR IS SHOWN. `perEditCredits × paid clips`, where
       * the paid clips are the ones over the month's included edits. 0 when
       * nothing is over the limit, the limit is unknown or null, or the plan is
       * not metered.
       */
      readonly totalCredits: number;
      readonly balanceCredits: number;
      /** `totalCredits - balanceCredits`, floored at 0. */
      readonly shortfallCredits: number;
      readonly trialEditsRemaining: number | null;
    };

/**
 * ⛳ MAY THIS CREATOR SEND **THESE N CLIPS** TO THE EDITORS, AND WHAT IS THE TOTAL?
 *
 * ═══ THE SAME BUG `evaluateBatchPremium` EXISTS TO PREVENT, ONLY WORSE ═════
 * `evaluateEditRequestReadiness` answers affordability for **ONE** request:
 * `shortfall = requiredCredits - balance`. Reusing it for a batch would let a
 * creator holding 4 credits mark ten clips, see a green control, and be refused
 * nine times. And unlike the premium rail — which stores INTENT and charges
 * later — an edit request charges AT SUBMIT, so those nine refusals happen
 * after the first one has already taken the creator's money. The whole batch is
 * priced here, and refused whole, with nothing created.
 *
 * ═══ THE TRIAL CAP IS PRICED THE SAME WAY, FOR THE SAME REASON ════════════
 * `assertTrialEditBudget` counts EDITS, not credits, and it is the authority —
 * but it is enforced one request at a time inside `createEditRequest`'s
 * transaction. A batch of ten against two remaining subsidised edits would
 * therefore succeed twice and fail eight times. Comparing `editCount` against
 * `trialEditsRemaining` up front turns that into one honest refusal. It does
 * NOT replace the server-side cap: a creator can still submit between this read
 * and that transaction, which is exactly why the per-item failure path below it
 * exists.
 *
 * ═══ ORDER IS THE CONTRACT, AND IT MIRRORS `evaluateEditRequestReadiness` ══
 *   1. PLAN — an ineligible plan cannot be offered at all. ⚠️ SINCE 2026-08-15
 *      that no longer HIDES the control: `BatchMaterialScreen` renders it
 *      disabled and unchecked with `BatchEditUnavailable.detail` and an upgrade
 *      link (owner's ruling — see that type). The batch stays fully plannable
 *      with the toggle off, which is what keeps the screen skippable.
 *   2. FROZEN — outranks the balance: a frozen account cannot spend a credit it
 *      holds, so "top up" would be the wrong instruction.
 *   3. THE TRIAL'S SUBSIDISED EDITS — before credits, because a trialing
 *      creator who has spent them usually still HAS credits and selling them
 *      more would not unblock anything.
 *   4. CREDITS.
 *   5. THE BATCH BOUND, then the reference video — assembly problems, reported
 *      last so a money blocker is never hidden behind them.
 *
 * @param gate `null` while the gate fetch is in flight → not offered.
 * @param editCount how many clips carry the mark. **0 is a real answer**: an
 *        unmarked batch quotes nothing and can never render a credit figure.
 * @param hasReferenceVideo whether the batch carries the one reference link
 *        every `EditRequest` needs (Q12.3 — `referenceVideoId` is NOT NULL).
 */
export function evaluateBatchEditAssign(
  gate: BatchEditGate | null,
  editCount: number,
  hasReferenceVideo: boolean,
): BatchEditOffer {
  if (!gate)
    return {
      offered: false,
      reason: "GATE_UNKNOWN",
      detail: "Checking whether your plan includes editing…",
      upgradeRequired: false,
    };
  if (!gate.planEligible)
    return {
      offered: false,
      reason: "PLAN_NOT_ELIGIBLE",
      // Plain words (owner, 2026-08-15), and no credit words (2026-10-23:
      // editing is included with Pro and Max, not bought with credits).
      detail: "Editing comes with Pro and Max.",
      upgradeRequired: true,
    };
  // Paused by an admin: the toggle greys out with the reason and the batch
  // still plans without an editor. No plan change fixes it.
  if (gate.editingPaused)
    return {
      offered: false,
      reason: "EDITING_PAUSED",
      detail: MONTHLY_EDITING_PAUSED_MESSAGE,
      upgradeRequired: false,
    };

  const count = Math.max(0, Math.trunc(editCount));
  const perEditCredits = gate.requiredCredits;
  const creditMetered = gate.creditMetered;
  // Only the clips over the month's included edits are paid (2026-10-23).
  const totalCredits = creditMetered
    ? perEditCredits * paidEditUnits(count, gate.monthlyEditsRemaining)
    : 0;
  const balanceCredits = creditMetered ? gate.balanceCredits : 0;
  const shortfallCredits = Math.max(0, totalCredits - balanceCredits);
  const trialEditsRemaining = gate.trialEditsRemaining ?? null;

  const base = {
    offered: true as const,
    creditMetered,
    perEditCredits,
    editCount: count,
    totalCredits,
    balanceCredits,
    shortfallCredits,
    trialEditsRemaining,
  };

  // Nothing marked ⇒ nothing to refuse. A plain batch must never be blocked by
  // a rule about a product it is not buying.
  if (count === 0) return { ...base, blocked: null };

  if (gate.accountStatus === "FROZEN") {
    return {
      ...base,
      blocked: {
        reason: "ACCOUNT_FROZEN",
        detail:
          "Your account is on hold, so these can't be sent to the editors. " +
          "Contact support to sort it out.",
      },
    };
  }

  if (typeof trialEditsRemaining === "number" && trialEditsRemaining < count) {
    return {
      ...base,
      blocked: {
        reason: "TRIAL_EDIT_LIMIT",
        detail:
          trialEditsRemaining <= 0
            ? "Your free trial's edited videos are all used up. Choose a plan to keep sending videos to the editors."
            : `Your free trial has ${trialEditsRemaining} edited ${
                trialEditsRemaining === 1 ? "video" : "videos"
              } left and you marked ${count}. Un-mark some, or choose a plan.`,
      },
    };
  }

  // The whole batch is refused here, before any post is minted.
  if (shortfallCredits > 0) {
    return {
      ...base,
      blocked: { reason: "MONTHLY_EDIT_LIMIT", detail: MONTHLY_EDIT_LIMIT_MESSAGE },
    };
  }

  if (count > MAX_BATCH_EDIT_ITEMS) {
    return {
      ...base,
      blocked: {
        reason: "TOO_MANY_EDITS",
        detail: `One batch can send at most ${MAX_BATCH_EDIT_ITEMS} clips to the editors. Un-mark ${
          count - MAX_BATCH_EDIT_ITEMS
        } and send those in a second batch.`,
      },
    };
  }

  if (!hasReferenceVideo) {
    return {
      ...base,
      blocked: {
        reason: "NO_REFERENCE_VIDEO",
        detail:
          "Paste one real http(s) reference link for the batch: an editor needs to open the video you want these cut like.",
      },
    };
  }

  return { ...base, blocked: null };
}

/** The mark's label, for N clips. Not the single-post copy — see `batchPremiumLabel`. */
export function batchEditLabel(count: number): string {
  return count === 1
    ? "Send this one to an editor"
    : `Send ${count} of these to an editor`;
}

/**
 * The single sentence quoting what the marked clips will cost, or `null` when
 * there is no number to quote.
 *
 * `null` for "nothing is marked" and for "this plan is not credit-metered".
 *
 * ⚠️ AND FOR EXACTLY ONE BLOCKER, NOT FOR ALL OF THEM.
 * {@link batchPremiumCostNote} suppresses itself whenever its offer is blocked,
 * which is right there because the premium rail's only blockers are about
 * money and its refusal restates the same total — two sentences about one
 * number, stacked. Here only `INSUFFICIENT_CREDITS` does that. The others
 * (a missing reference link, the batch bound) say nothing about price, so
 * hiding the total behind them would delete the number the creator most needs
 * while deciding — the answer to "what will fixing this cost me?".
 *
 * ⚠️ "CHARGED NOW", NOT "CHARGED WHEN EACH ONE GOES OUT". The premium note says
 * the latter and it is right about the premium rail, which stores intent. An
 * edit request debits inside the transaction that creates it, so the money
 * moves when this batch commits. Saying anything softer here would be the one
 * kind of lie this whole module exists to prevent.
 */
export function batchEditCostNote(offer: BatchEditOffer): string | null {
  if (!offer.offered) return null;
  if (!offer.creditMetered) return null;
  if (offer.editCount === 0) return null;
  // Included edits cost nothing, so there is no number to quote (2026-10-23).
  if (offer.totalCredits <= 0) return null;
  if (offer.blocked?.reason === "MONTHLY_EDIT_LIMIT") return null;
  return (
    `${offer.editCount} ${offer.editCount === 1 ? "clip goes" : "clips go"} to the editors, ` +
    `${premiumRailCredits(offer.totalCredits)} in total, charged when the batch commits.`
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// RESULTS
// ═══════════════════════════════════════════════════════════════════════════

export interface BatchSummary {
  readonly total: number;
  readonly planned: number;
  readonly failed: number;
  /** How many of the failures a "Retry the failures" button would re-run. */
  readonly retryable: number;
  /** Rows that landed AND reached the editors. */
  readonly editsCreated: number;
  /** Rows that landed but whose edit request did not. See `BatchOutcome`. */
  readonly editsFailed: number;
}

export function summarizeBatch(
  outcomes: readonly BatchOutcome[],
): BatchSummary {
  let planned = 0;
  let failed = 0;
  let retryable = 0;
  let editsCreated = 0;
  let editsFailed = 0;
  for (const o of outcomes) {
    if (o.status === "planned") {
      planned += 1;
      if (o.editRequestId) editsCreated += 1;
      if (o.editFailure) editsFailed += 1;
      continue;
    }
    failed += 1;
    if (RETRYABLE_FAILURE_CODES.has(o.code)) retryable += 1;
  }
  return { total: outcomes.length, planned, failed, retryable, editsCreated, editsFailed };
}

/**
 * `3 of 20 planned` — the one-line summary above the results list.
 *
 * The editing clause is APPENDED rather than folded in, so a batch that sent
 * nothing to the editors reads exactly as it always did.
 */
export function batchSummaryLine(summary: BatchSummary): string {
  const head =
    summary.total === 0
      ? "Nothing to plan."
      : summary.failed === 0
        ? `All ${summary.total} planned.`
        : summary.planned === 0
          ? `None planned: all ${summary.total} failed.`
          : `${summary.planned} of ${summary.total} planned, ${summary.failed} failed.`;

  if (summary.editsCreated === 0 && summary.editsFailed === 0) return head;
  const sent =
    summary.editsCreated === 0
      ? "None reached the editors"
      : `${summary.editsCreated} sent to the editors`;
  const missed =
    summary.editsFailed === 0 ? "" : `, ${summary.editsFailed} couldn't be sent`;
  return `${head} ${sent}${missed}.`;
}
