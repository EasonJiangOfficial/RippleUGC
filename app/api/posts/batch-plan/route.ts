/**
 * POST /api/posts/batch-plan — MINT N PLANNER ROWS FROM ONE PRESS.
 *
 * The bulk counterpart of `POST /api/posts/draft`. That route makes ONE stub
 * row; this one makes up to `MAX_BATCH_ITEMS` (50), with their times already
 * spread across days, because a creator posting several times a day was adding
 * them one at a time.
 *
 * ═══ TWO PROPERTIES, AND THEY ARE THE WHOLE ROUTE ═════════════════════════
 *
 *   1. REFUSED AS ONE THING. Every per-item rule on main fires one row at a
 *      time — `canCreatePost` most of all. A creator with three posts left who
 *      stages ten would succeed three times and be refused seven, having
 *      already committed three rows they cannot undo in one press. So the batch
 *      is measured by {@link evaluateBatchPlan} BEFORE the first insert, and
 *      refused whole with ONE sentence and a shortfall number.
 *
 *   2. COMMITTED AS ONE THING. Every row and every `BatchOperation` claim goes
 *      in ONE `$transaction`. There is no half-planned batch to reconcile, and
 *      a replay of the same `(userId, flow, batchRunId, ref)` returns the
 *      ORIGINAL row rather than minting a second. A dropped response is the
 *      normal failure at N=50 and the browser cannot tell it from "never
 *      landed" (see `BatchFailureCode.UNKNOWN_COMMIT`), so the safety is here.
 *
 * ── Ported from V2's `app/api/posts/batch-plan/route.ts` (1,751 lines) ───────
 * V2's route was that long because THREE unrelated features ran through it, and
 * none of them came across. Named so nobody re-adds one believing it was an
 * oversight:
 *
 *   1. CREDITS / THE PREMIUM RAIL — `evaluateBatchPremium` and the whole
 *      premium-quote branch (402 `INSUFFICIENT_CREDITS`, `premiumRail` on the
 *      item schema, the boosted-campaign entitlement read). DELETED. Production
 *      has no per-post charge and credits are permanently forbidden on main.
 *   2. AUTO-EDIT / EDITOR-POOL ASSIGNMENT — `autoEdit`, `assetPaths`,
 *      `referenceVideoId`, `notes`, `verifyIngredientObjects` and the whole
 *      `assignBatchEditRequest` block. DROPPED. `EditRequest` does not exist on
 *      main and the editing substrate here is owned elsewhere.
 *   3. THE ASK-AGENT CONFIRM DOOR — the `proposalId` branch, `openConfirmDoor`
 *      and `confirmSchema`. Separate feature, not this route.
 *
 * `lib/scheduling/*` is NOT imported and is NOT ported: it existed to route a
 * credit charge across eight row-creators so the charge could not drift. There
 * is no charge here, so the rows are written directly.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  batchGateRemaining,
  remainingPostsToday,
  remainingTrialPosts,
  trialPostBudgetSpentReason,
} from "@/lib/plan";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { PLANNER_OPTIMISTIC_DRAFTS } from "@/lib/feature-flags";
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";
import {
  isCreatorScopedCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import {
  MAX_BATCH_ITEMS,
  evaluateBatchPlan,
  resolveRowDeal,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

/** The `BatchOperation.flow` value this route claims under. CHECK-constrained. */
const BATCH_PLAN_FLOW = "batch-plan";

/**
 * A COARSE BODY-SIZE GUARD, NOT THE BATCH LIMIT.
 *
 * ⛳ The batch limit is `MAX_BATCH_ITEMS` (50) and it is applied by
 * `evaluateBatchPlan`, NOT here, deliberately: the gate is the single authority
 * on "is this batch allowed", and it answers with ONE sentence the creator can
 * act on ("take out 3"). A `.max(50)` in Zod would answer the same question
 * first, with a `fieldErrors` blob, and the batch would then have two rules for
 * its size. This bound exists only so a hand-built request cannot post a 10 MB
 * body to be parsed before anything looks at it.
 */
const HARD_ITEM_CEILING = 200;

const itemSchema = z.object({
  /** Stable per-item key, minted at staging and preserved by every retry. */
  ref: z.string().min(1).max(128),
  /**
   * The `Video` this row carries, when phase 1 resolved one.
   *
   * ⛳ ITS PRESENCE IS WHAT THE DAY CAP CHARGES. `countPostsCreatedToday`
   * (lib/plan.ts) counts rows with `videoId: { not: null }`, so a videoless
   * planning row costs ZERO quota — the existing rule `POST /api/posts/draft`
   * already documents. Optional because a creator may batch out an empty week's
   * skeleton, which is free and must stay free.
   */
  videoId: z.string().min(1).optional(),
  /**
   * The row's caption. Empty is fine; `lib/planner/post-title.ts` names it.
   *
   * ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX AT THIS DOOR TOO. This route is
   * FREE at creation by shape, so it cannot reproduce the "charged, no rail,
   * no refund" money defect its siblings guard against. It could still MINT
   * the prefix that `PATCH /api/posts/[id]`'s promotion guard and the
   * tutorial-cleanup janitor both treat as a FACT about the row, permanently
   * freezing a planner shell the creator can never finalize. Same rule and
   * same sentence as `POST /api/posts` and `PATCH /api/posts/[id]` — the
   * prefix is system-owned at EVERY door, not only the chargeable ones.
   */
  description: z
    .string()
    .max(2200)
    .optional()
    .refine(
      (val) => val === undefined || !val.startsWith("[Tutorial] "),
      {
        message:
          'Captions cannot start with "[Tutorial] " — that prefix is reserved for the onboarding demo.',
      },
    ),
  scheduledAt: z.string().datetime(),
  /**
   * ⛳ THIS ROW'S UGC DEAL, overriding the batch's.
   *
   * ⚠️ `.nullish()` RATHER THAN `.optional()` IS LOAD-BEARING: `null` is the
   * creator's explicit "No UGC Deal", a CHOICE, and it must stay distinguishable
   * from never having chosen. While it was merely optional the only shapes were
   * "an id" and "absent", so an explicit no-deal was indistinguishable from an
   * absence and inherited the batch's deal — which, with a brand-owned batch
   * deal, silently moves the row onto `postNeedsApproval`'s BRAND branch, away
   * from the creator's own hold. See `resolveRowDeal`.
   */
  campaignId: z.string().min(1).nullish(),
})
  /**
   * ⛳ STRICT, BECAUSE SILENCE WAS THE FAILURE MODE.
   *
   * V2's item carried `autoEdit`, `assetPaths`, `premiumRail` and a per-item
   * `referenceVideoId`; this route deliberately does not (see the header). Zod
   * objects are NON-strict by default, so a caller that still sends them got a
   * 201 and a planner row while its material grouping, its editor hand-off and
   * its rail mark were dropped ON THE FLOOR with no error anywhere — the
   * creator is told "planned" and gets something else.
   *
   * `lib/planner/batch-plan-run.ts` still SENDS those fields, so this is not
   * hypothetical. A loud 400 naming the unknown key is the honest answer to a
   * feature this route does not have; a quiet 201 is a lie. This does NOT
   * re-add the feature, it only stops the silence.
   */
  .strict();

const schema = z.object({
  /**
   * ⛳ THE CLIENT'S LOGICAL OPERATION ID FOR THIS RUN. REQUIRED.
   *
   * Minted once when the batch is staged and re-sent UNCHANGED by every retry.
   * With each item's `ref` it forms `(userId, flow, batchRunId, ref)` — the
   * `BatchOperation` unique key claimed in the same transaction as the row.
   *
   * ⚠️ V2 MADE IT OPTIONAL AND MAIN DOES NOT. V2's panel did not mint one, so
   * its route degraded to a weaker `(userId, ref)` identity and its retry
   * semantics had to be described in two cases. There is no shipped caller to
   * keep compatible here, so the contract is simply required: one identity, one
   * retry semantic, no degraded mode to reason about.
   */
  batchRunId: z.string().min(1).max(64),
  /** The batch's default UGC deal. A row may override it — see `itemSchema`. */
  campaignId: z.string().min(1).optional(),
  items: z.array(itemSchema).min(1).max(HARD_ITEM_CEILING),
})
  // Batch-level counterpart of the item-level `.strict()` above: V2's
  // `referenceVideoId` / `notes` / `proposalId` are not accepted here, and a
  // caller that sends one must be told so rather than have it dropped.
  .strict();

/**
 * GET /api/posts/batch-plan — TODAY'S REMAINING ALLOWANCE, FOR THE CAP LINE.
 *
 * `components/posts/composer/BatchPostPanel.tsx` reads this on mount to render
 * the "N left today" warning, and its `DayAllowance` docblock points AT this
 * handler ("NOT zero — see the route's GET"). The catch-up merge kept only the
 * POST, so that fetch has been answering 405 and the panel has silently
 * rendered no cap line at all.
 *
 * ⚠️ `null` MEANS UNCAPPED, NEVER ZERO. `remainingPostsToday` answers
 * `Infinity` for an uncapped plan and `Infinity` does not survive JSON, so it
 * is mapped to `null` explicitly. Letting it serialise would send the client
 * `null` anyway but by accident, and a future `?? 0` on either side would then
 * block a creator who has no cap at all.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const allowance = await remainingPostsToday(userId!);
  return NextResponse.json({
    maxItems: MAX_BATCH_ITEMS,
    limit: Number.isFinite(allowance.limit) ? allowance.limit : null,
    usedToday: allowance.usedToday,
    remaining: Number.isFinite(allowance.remaining) ? allowance.remaining : null,
  });
}

export async function POST(req: NextRequest) {
  try {
    // Same kill switch as `POST /api/posts/draft`: this endpoint creates rows of
    // the identical shape, so a deployment that has disabled optimistic drafts
    // must not keep a BULK door to them open.
    if (!PLANNER_OPTIMISTIC_DRAFTS) {
      return NextResponse.json({ error: "Endpoint disabled" }, { status: 410 });
    }

    const { userId, error } = await requireSession();
    if (error) return error;

    /**
     * ⛳ THE BUDGET IS PER ROW, BECAUSE THE CALLER SENDS ONE ROW PER REQUEST.
     *
     * ⚠️ FIXED 2026-08-23, FOUND BY PRESSING THE BUTTON. This was `maxRequests:
     * 20` with a comment reading "one batch is up to 50 rows, so the budget is
     * per-BATCH … ~1,000 planned rows an hour". The intent was right and the
     * number was wrong: the route accepts up to 50 items, but the composer
     * submits ONE item per request on purpose, so it can report and retry each
     * video on its own. So the real budget was 20 VIDEOS an hour, and a plan of
     * three came back "2 of 3 are in your planner" with the third refused
     * "Too many batches" — a rate limit the creator had no way to read as one.
     *
     * 1,000/hour is the number the original comment already intended, applied
     * to the unit the caller actually spends: 20 batches of 50. The day cap
     * still counts real posts per row, and `HARD_ITEM_CEILING` still bounds one
     * request, so nothing about the runaway-script floor changed.
     */
    const rl = await checkRateLimit(`posts:batch-plan:${userId}`, {
      maxRequests: 1000,
      windowSec: 3600,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many batches. Please wait a few minutes." },
        { status: 429 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { batchRunId, campaignId, items } = parsed.data;

    // ── Campaign admission — THE SAME ROW SET THE PICKER OFFERS ─────────────
    // EVERY distinct id in play, batch-level and per-row alike: a per-row deal
    // is client input, so exempting it would make the override the way around
    // this check. The admission rule is not spelled out here — it is
    // `plannableCampaignWhere` + `isCreatorScopedCampaign`, the same pair GET
    // /api/campaigns builds the creator's UGC Deal picker from, so a deal the
    // picker offers is a deal this door accepts (and a master template it
    // never offers is one this door now refuses).
    //
    // Checked per ROW, on the deal the row RESOLVES to (`resolveRowDeal` — its
    // own override when it sent one, else the batch's), because that is exactly
    // the id that gets written. A batch-level deal that every row overrode is
    // never stored, so it is not in play and does not refuse the batch.
    const rowDeals = items.map((i) => resolveRowDeal(i.campaignId, campaignId));
    const campaignIdsInPlay = [
      ...new Set(
        rowDeals.filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];
    if (campaignIdsInPlay.length > 0) {
      // ONE query for the whole batch. The old loop issued one findFirst per
      // distinct deal and returned on the first refusal, so a batch naming two
      // dead deals could only ever report one of them.
      const rows = await prisma.campaign.findMany({
        where: { id: { in: campaignIdsInPlay }, ...plannableCampaignWhere(userId!) },
        select: { id: true, userId: true, brandId: true },
      });
      // Dual-account F1 (userId === brandId) is a two-COLUMN comparison Prisma
      // cannot express in a `where`, so it is applied here — see
      // `plannableCampaignWhere`.
      const admitted = new Set(
        rows.filter(isCreatorScopedCampaign).map((c) => c.id),
      );
      const refusedCampaignIds = campaignIdsInPlay.filter(
        (id) => !admitted.has(id),
      );
      if (refusedCampaignIds.length > 0) {
        /**
         * ⛳ STILL REFUSED WHOLE — BUT NO LONGER SILENTLY.
         *
         * The batch stays all-or-nothing on purpose (see the commit block
         * below): planning the good rows and dropping the rest leaves the
         * creator reconciling by hand. What was wrong before was not the
         * atomicity, it was the LEGIBILITY — fifty rows all vanished behind
         * one bare "UGC Deal not found or is archived" with no way to tell
         * WHICH row named the dead deal. So the refusal now names the
         * offending rows by `ref` (the client's stable per-item key) and
         * echoes the ids back.
         *
         * `refusedRefs` echoes ids the CALLER sent, so it is not an
         * enumeration oracle, and the reason stays the SAME neutral sentence
         * for "not yours", "archived", "master template" and "org-root" alike
         * — those four must stay indistinguishable.
         */
        const refused = new Set(refusedCampaignIds);
        const refusedRefs = items
          .filter((_, idx) => {
            const deal = rowDeals[idx];
            return deal !== null && refused.has(deal);
          })
          .map((i) => i.ref);
        return NextResponse.json(
          {
            error:
              refusedRefs.length === items.length
                ? "Nothing was planned: this UGC Deal isn't available any more. Pick a different one, then try again."
                : `Nothing was planned: ${refusedRefs.length} of ${items.length} rows use a UGC Deal that isn't available any more. Change the deal on those rows, then try again.`,
            reason: "CAMPAIGN_UNAVAILABLE",
            refusedCampaignIds,
            refusedRefs,
          },
          { status: 404 },
        );
      }
    }

    // ── Replays, resolved BEFORE the gate ──────────────────────────────────
    // ⛳ ORDER MATTERS AND THIS IS THE REASON. A retry of a batch that already
    // committed must not be refused by a day cap ITS OWN FIRST ATTEMPT already
    // consumed — the rows exist, re-reporting them creates nothing, and a
    // creator whose connection dropped would otherwise be told they are over
    // quota for work they already did. So the gate below measures only the
    // GENUINELY NEW items.
    const claims = await prisma.batchOperation.findMany({
      where: {
        userId: userId!,
        flow: BATCH_PLAN_FLOW,
        batchRunId,
        ref: { in: items.map((i) => i.ref) },
      },
      select: { ref: true, postId: true },
    });
    const claimedPostByRef = new Map(claims.map((c) => [c.ref, c.postId]));
    const newItems = items.filter((i) => !claimedPostByRef.has(i.ref));

    // ── THE WHOLE-BATCH GATE ───────────────────────────────────────────────
    if (newItems.length > 0) {
      // `remainingPostsToday` is two queries, so it is only asked for when
      // something in the batch could actually consume the cap. A batch of fifty
      // videoless planning rows is free by construction and asks nothing.
      const needsDayCap = newItems.some((i) => Boolean(i.videoId));
      // ⛳ THE TRIAL'S FIVE ARE A SECOND CEILING ON THE SAME GATE.
      //
      // The day cap is not enough on its own: a trialing creator resolves to
      // MAX, so `remainingPostsToday` answers 100 and the five free posts were
      // never consulted on this path at all. That was ~50 free posts per
      // request for the whole trial window (u05).
      //
      // The two ceilings go through ONE gate deliberately, so property 1 in
      // this file's header still holds: whichever binds, the batch is measured
      // BEFORE the first insert and refused WHOLE with one sentence and a
      // shortfall. Owner ruling 2026-08-26, choosing this over per-item
      // truncation — a partial batch leaves rows the creator "cannot undo in
      // one press", and the day cap beside it already refuses whole, so
      // truncating here would make the same "too many" answer differ by which
      // ceiling you happened to hit.
      //
      // `remainingTrialPosts` returns Infinity for anyone not on a trial, and
      // `batchGateRemaining` maps Infinity to null (uncapped), so `min` of the
      // two nulls stays null and a paying creator is untouched.
      const [dayCap, trialCap] = needsDayCap
        ? await Promise.all([
            remainingPostsToday(userId!).then(batchGateRemaining),
            remainingTrialPosts(userId!).then((t) =>
              Number.isFinite(t.remaining) ? t.remaining : null,
            ),
          ])
        : [null, null];
      const binding =
        dayCap === null ? trialCap : trialCap === null ? dayCap : Math.min(dayCap, trialCap);
      // ⛔ A SPENT TRIAL IS AN ENTITLEMENT REFUSAL, NOT A CAPACITY ONE.
      //
      // 403 + `upgradeRequired`, not the gate's 409, and it is checked BEFORE
      // `evaluateBatchPlan` so the sentence names the trial rather than a day
      // cap the creator has not actually hit. A day cap clears by waiting; this
      // one only clears by choosing a plan, and the client routes on the code.
      if (trialCap === 0) {
        return NextResponse.json(
          { error: trialPostBudgetSpentReason(), upgradeRequired: true },
          { status: 403 },
        );
      }
      const offer = evaluateBatchPlan(
        {
          remainingPostsToday: binding,
        },
        newItems.map((i) => ({ ref: i.ref, hasVideo: Boolean(i.videoId) })),
      );
      // `offered: false` is the browser's in-flight state and cannot happen
      // here (the gate is built synchronously above), but the union has to be
      // narrowed and a silent `else` would be the wrong shape if it ever could.
      if (!offer.offered) {
        return NextResponse.json({ error: offer.detail }, { status: 409 });
      }
      if (offer.blocked) {
        // ⛳ ONE SENTENCE, ONE REASON, AND THE SHORTFALL. The client shows this
        // verbatim on every item's row — replacing it with a generic "couldn't
        // plan" would delete the only actionable thing on screen.
        return NextResponse.json(
          {
            error: offer.blocked.detail,
            reason: offer.blocked.reason,
            shortfallPosts: offer.shortfallPosts,
          },
          { status: 409 },
        );
      }
    }

    // ── THE COMMIT — ALL OF IT, OR NONE OF IT ──────────────────────────────
    // ⚠️ ONE TRANSACTION FOR EVERY ROW AND EVERY CLAIM. A per-item transaction
    // is the tempting shape (one bad row does not lose the other 49) and it is
    // wrong here: it commits a partial batch nobody asked for, and the creator
    // is left reconciling which files landed. Partial failure belongs in phase
    // 1, in the browser, where an upload really can drop on its own — see
    // lib/planner/batch-plan-run.ts. Phase 2 is fast, local, and atomic.
    //
    // The claim is created in the SAME transaction as its row, so there is no
    // window in which a row exists unclaimed and a retry could duplicate it.
    // That is strictly stronger than V2's Redis lease, which expired after 15
    // minutes and left exactly that window open.
    const sortBase = INITIAL_TOP_SORT_ORDER + (Date.now() % 1_000_000);
    let createdByRef = new Map<string, string>();
    if (newItems.length > 0) {
      try {
        const created = await prisma.$transaction(
          newItems.map((item, index) =>
            prisma.scheduledPost.create({
              data: {
                userId: userId!,
                videoId: item.videoId ?? null,
                description: item.description ?? "",
                scheduledAt: new Date(item.scheduledAt),
                status: "SCHEDULED",
                // Approval defaults ON for every brand-new row, batch
                // included — a default that applied on some creation paths and
                // not others would make the behaviour unpredictable. Written
                // explicitly, never as a column default (NEW_POST_REQUIRE_APPROVAL).
                creatorRequireApproval: NEW_POST_REQUIRE_APPROVAL,
                // A brand-new row cannot already be at an editor, so the batch
                // never mints the editor-hold phase — see POST /api/posts/draft.
                creativePhase: "NOT_STARTED",
                // `+ index` so fifty rows minted in the same millisecond get
                // fifty DISTINCT sort orders. The draft route's `Date.now() %
                // 1_000_000` alone separates two clicks, not fifty inserts.
                sortOrder: sortBase + index,
                campaignId: resolveRowDeal(item.campaignId, campaignId),
                batchOperations: {
                  create: {
                    userId: userId!,
                    flow: BATCH_PLAN_FLOW,
                    batchRunId,
                    ref: item.ref,
                  },
                },
              },
              select: { id: true },
            }),
          ),
        );
        createdByRef = new Map(
          newItems.map((item, index) => [item.ref, created[index].id]),
        );
      } catch (err: unknown) {
        // ⛳ THE CONCURRENT DOUBLE-POST. Two identical requests raced past the
        // replay read above; the unique index refused the loser and rolled its
        // WHOLE transaction back, so nothing partial exists. 409 rather than
        // 500 because it is not an error, it is the guard working: the client's
        // retry with the same batchRunId reads the winner's rows as replays.
        if (
          typeof err === "object" &&
          err !== null &&
          (err as { code?: string }).code === "P2002"
        ) {
          return NextResponse.json(
            {
              error:
                "This batch is already being created. Wait a moment, then retry.",
            },
            { status: 409 },
          );
        }
        throw err;
      }
    }

    // ⚠️ ONE OUTCOME PER SUBMITTED ITEM, IN THE SUBMITTED ORDER. "The batch
    // reported 37 outcomes for 50 items" is the shape of a bug that looks like
    // success, so the response is built from `items` and never from the insert
    // result.
    const outcomes: BatchOutcome[] = items.map((item) => {
      const replayedPostId = claimedPostByRef.get(item.ref);
      if (replayedPostId !== undefined) {
        return {
          ref: item.ref,
          status: "planned",
          postId: replayedPostId,
          replayed: true,
        };
      }
      return {
        ref: item.ref,
        status: "planned",
        postId: createdByRef.get(item.ref)!,
      };
    });

    return NextResponse.json({ outcomes }, { status: 201 });
  } catch (err: unknown) {
    console.error("[posts/batch-plan] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
