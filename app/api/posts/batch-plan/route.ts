/**
 * `POST /api/posts/batch-plan` — mint MANY planner rows in one request.
 *
 * Owner, 2026-08: *a new "Batch plan vids" card on the /posts/create chooser,
 * so a creator can plan MANY videos at once instead of one at a time. Today
 * they add rows one by one — for someone posting 3x/day that is brutal.*
 *
 * ═══ WHAT IT IS, IN ONE LINE ═══════════════════════════════════════════════
 * `POST /api/posts/draft` × N, with a schedule, a per-item outcome, and the
 * day cap applied. Every row it creates is the same shape the "+ Add" button
 * creates — `SCHEDULED`, no `PostTarget`, no `publishJobId` — except that a row
 * MAY arrive with a `videoId` already attached.
 *
 * ═══ WHY IT DOES NOT DOWNLOAD, UPLOAD, OR TOUCH GOOGLE ════════════════════
 * The obvious design — take twenty Drive file ids and import them here, the way
 * `POST /api/videos/from-drive-batch` does — was rejected. That route downloads
 * up to 500 MB PER FILE inside one serverless invocation; at N=20 it is a
 * function timeout with a wholly unpredictable prefix of the batch committed.
 * The deleted `BatchDriveModal` had already worked around exactly this by
 * calling it ONE FILE PER REQUEST from a client loop.
 *
 * So this route takes `videoId`s that ALREADY EXIST, and the browser resolves
 * each source into one before calling it, one item at a time, through the two
 * primitives that already do that job:
 *
 *   upload → `lib/upload/video-upload.ts` (presign / multipart, real progress,
 *            cancellable)
 *   drive  → `POST /api/videos/from-drive` (single share link → `{ videoId }`)
 *
 * The creator therefore sees per-file progress while it happens, a failed file
 * costs only that file, and this route stays a fast, transactional row mint.
 *
 * ⚠️ AND IT IS WHAT KEEPS DRIVE OPTIONAL. The V2 epic deliberately stopped
 * REQUIRING a Drive folder; `BatchDriveModal` made the folder scan step one of
 * a linear flow, so a creator with twenty files on their laptop could not batch
 * at all. Here the two sources are peers — the route cannot even tell them
 * apart, because by the time it runs they are both just a `videoId`.
 *
 * ═══ THE FOUR REFUSALS, AND WHICH ONE LOSES THE BATCH ═════════════════════
 * Exactly ONE class of problem is allowed to refuse the whole request, and it
 * is the one where proceeding would sell the creator something else:
 *
 *   PREMIUM NOT AFFORDABLE / NOT OFFERABLE → 402 / 400, NOTHING CREATED.
 *     The creator was quoted one total for N premium rows before pressing the
 *     button. Planning them anyway on the free API rail delivers a different
 *     product than the one on screen; planning "as many as they can afford"
 *     silently splits their batch across two rails. Both are worse than a
 *     refusal they can act on — the files are still staged in the browser, so
 *     un-marking premium and re-submitting costs one click and no re-upload.
 *
 *   DAY CAP → per item, `DAY_CAP_REACHED`, THE REST STILL PLANNED.
 *     `remainingPostsToday` is the SAME meter `canCreatePost` reads. Seventeen
 *     rows land and three are reported deferred; refusing all twenty because
 *     the eighteenth did not fit is the failure this whole design is against.
 *
 *   A BAD/FOREIGN videoId → per item, `ROW_FAILED`, the rest still planned.
 *   AN INSERT THAT THREW → per item, `ROW_FAILED`, the rest still planned.
 *
 * ═══ CREDITS: A PLAIN BATCH CANNOT COST ANYTHING ══════════════════════════
 * Not by a rule, by SHAPE. Rows land targetless and unenqueued, and `BATCH_PLAN`
 * is absent from `CHARGEABLE_SCHEDULE_ORIGINS` (lib/scheduling/hooks.ts), so
 * `recordScheduledPostsCreated` returns before it reads a plan or a balance.
 * A `premiumRail: true` mark is stored on the row as INTENT; the 2-credit
 * `PREMIUM_POST` debit falls due when the creator actually schedules it, via
 * `recordScheduledPostPublishable` (the `PROMOTION_SEAM`). The batch UI quotes
 * that as a future total, which is what it is.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { PLANNER_OPTIMISTIC_DRAFTS } from "@/lib/feature-flags";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  remainingPostsToday,
  type EffectivePlanUser,
} from "@/lib/plan";
import { resolvePremiumRailGate } from "@/lib/plan/premium-rail-gate";
import {
  MAX_BATCH_ITEMS,
  allocateDayCap,
  dayCapMessage,
  evaluateBatchPremium,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

// ─── Schema ────────────────────────────────────────────────────────────────

const itemSchema = z.object({
  /**
   * The CLIENT's stable key for this item, echoed back on the outcome.
   *
   * Opaque to the server and deliberately not an index: the retry pass
   * re-submits only the failures, so position is not stable across attempts and
   * matching outcomes by index would re-label rows after the first retry.
   */
  ref: z.string().min(1).max(128),
  /**
   * The already-created `Video` row. Optional — a batch of pure planner shells
   * (no footage yet, the Plan path's normal case) is legitimate and is the
   * cheapest possible thing this endpoint can do.
   */
  videoId: z.string().min(1).optional(),
  /** The row's caption. Empty is fine; `lib/planner/post-title.ts` names it. */
  description: z.string().max(2200).optional(),
  scheduledAt: z.string().datetime(),
  /**
   * ⛳ THE RAIL, PER ITEM. Sent only when the creator marked it; the column
   * defaults to false, so an omitted field keeps the free API rail — the same
   * convention `POST /api/posts` documents.
   */
  premiumRail: z.boolean().optional(),
});

const schema = z.object({
  campaignId: z.string().min(1).optional(),
  items: z.array(itemSchema).min(1).max(MAX_BATCH_ITEMS),
});

// ─── GET — what the panel needs BEFORE the creator commits ─────────────────

/**
 * Today's remaining allowance and the batch bound, so the panel can WARN
 * before the button rather than explain after it.
 *
 * Read-only and cheap (one user read + one count). `Infinity` is not
 * representable in JSON, so an uncapped plan reports `remaining: null` — the
 * client renders "no limit" rather than `null`, and a naive `?? 0` fallback
 * would read as "no room left", which is why this is documented rather than
 * left to inference.
 */
export async function GET(): Promise<NextResponse> {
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

// ─── POST ──────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    // Same kill switch as `POST /api/posts/draft`: this endpoint creates rows
    // of the identical shape, so a deployment that has disabled optimistic
    // drafts must not keep a BULK door to them open.
    if (!PLANNER_OPTIMISTIC_DRAFTS) {
      return NextResponse.json({ error: "Endpoint disabled" }, { status: 410 });
    }

    const { userId, error } = await requireSession();
    if (error) return error;

    // One batch is up to 50 rows, so the budget is per-BATCH and much tighter
    // than the draft route's 60 single rows/min. 20/hour is ~1,000 planned rows
    // an hour — far beyond any real creator, far below a runaway script.
    const rl = await checkRateLimit(`posts:batch-plan:${userId}`, {
      maxRequests: 20,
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

    const { campaignId, items } = parsed.data;

    // Duplicate refs would make the outcome list unmatchable on the client and
    // are only reachable from a hand-built request. 400 rather than dedupe:
    // silently collapsing two items would plan fewer rows than were asked for.
    const refs = new Set(items.map((i) => i.ref));
    if (refs.size !== items.length) {
      return NextResponse.json(
        { error: "Duplicate item refs in the batch." },
        { status: 400 },
      );
    }

    // ── Campaign ownership — mirrors POST /api/posts/draft exactly ──────────
    if (campaignId) {
      const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, userId: userId!, archivedAt: null },
        select: { id: true, userId: true, brandId: true },
      });
      if (!campaign || isOrgRootBrandCampaign(campaign)) {
        return NextResponse.json(
          { error: "Campaign not found or is archived" },
          { status: 404 },
        );
      }
    }

    // ── The premium quote, RE-PROVEN SERVER-SIDE ───────────────────────────
    // The panel quoted a total from the same predicate; this is the authority.
    // ⚠️ THE COUNT IS THE BATCH'S, NOT ONE. `evaluatePremiumRailOffer` prices a
    // single post, so re-using it here would let a creator holding 2 credits
    // mark twenty rows premium — see the bug docblock on `evaluateBatchPremium`.
    const premiumCount = items.filter((i) => i.premiumRail === true).length;
    if (premiumCount > 0) {
      const planUser = await prisma.user.findUnique({
        where: { id: userId! },
        select: EFFECTIVE_PLAN_SELECT,
      });
      if (!planUser) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
      const gate = await resolvePremiumRailGate(
        userId!,
        effectivePlan(planUser as EffectivePlanUser),
      );
      const offer = evaluateBatchPremium(gate, premiumCount);

      if (!offer.offered) {
        // PLAN_INELIGIBLE / RAIL_UNAVAILABLE. `resolvePublishRouting` would
        // silently downgrade these rows to the free API rail, so writing
        // `premiumRail: true` and saying nothing is how a creator pays
        // attention to a mark that buys them nothing. Refuse instead — nothing
        // is created, and un-marking is one click.
        return NextResponse.json(
          {
            error:
              "Posting from a real device isn't available on your plan right now. " +
              "Un-mark these and plan them on the normal rail.",
            code: offer.reason,
          },
          { status: 400 },
        );
      }
      if (offer.blocked) {
        return NextResponse.json(
          {
            error: offer.blocked.detail,
            code: offer.blocked.reason,
            requiredCredits: offer.totalCredits,
            balanceCredits: offer.balanceCredits,
            shortfallCredits: offer.shortfallCredits,
          },
          { status: 402 },
        );
      }
    }

    // ── The videos, verified as THIS creator's ─────────────────────────────
    // One query for the whole batch. A `videoId` the session user does not own
    // fails ITS item and no other — an enumeration attempt gets 50 identical
    // per-item refusals and learns nothing about which ids exist.
    const requestedVideoIds = [
      ...new Set(items.map((i) => i.videoId).filter((v): v is string => !!v)),
    ];
    const ownedVideoIds = new Set(
      requestedVideoIds.length === 0
        ? []
        : (
            await prisma.video.findMany({
              where: { id: { in: requestedVideoIds }, userId: userId! },
              select: { id: true },
            })
          ).map((v) => v.id),
    );

    // ── The day cap ────────────────────────────────────────────────────────
    // ⚠️ ONLY ITEMS THAT CARRY A VIDEO CONSUME IT. `countPostsCreatedToday`
    // counts rows with `videoId != null`, so a videoless planner shell has
    // never metered against `postsPerDay` on ANY path — charging one here would
    // invent a second, stricter cap that no other create path applies and that
    // the pricing page does not advertise.
    const allowance = await remainingPostsToday(userId!);
    const videoedIndices = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !!item.videoId && ownedVideoIds.has(item.videoId))
      .map(({ index }) => index);
    const capped = allocateDayCap({
      count: videoedIndices.length,
      remaining: allowance.remaining,
    });
    const deniedByCap = new Set(capped.denied.map((i) => videoedIndices[i]));

    // ── Create, one row at a time, each failure its own ────────────────────
    const outcomes: BatchOutcome[] = [];
    // Unique-per-row sortOrder offset, same convention as the draft route and
    // ensure-daily: one batch must not stack fifty rows on one value.
    const offsetBase = Date.now() % 1_000_000;

    for (const [index, item] of items.entries()) {
      if (item.videoId && !ownedVideoIds.has(item.videoId)) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "ROW_FAILED",
          message: "That video couldn't be found. Re-upload it and try again.",
        });
        continue;
      }

      if (deniedByCap.has(index)) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "DAY_CAP_REACHED",
          message: dayCapMessage(allowance.limit),
        });
        continue;
      }

      try {
        const row = await createScheduledPostRow(
          {
            // The EIGHTH origin (lib/scheduling/types.ts). FREE: no targets, no
            // publish job, so nothing can go out and nothing is owed until the
            // creator schedules the row. NO `tx` and NO `plan` are passed
            // because the charge path returns before it reads either — exactly
            // as `CREATOR_DRAFT` does.
            origin: "BATCH_PLAN",
            userId: userId!,
            campaignId: campaignId ?? null,
            hasVideo: Boolean(item.videoId),
            hasTargets: false,
            willPublish: false,
          },
          () =>
            prisma.scheduledPost.create({
              data: {
                userId: userId!,
                description: item.description ?? "",
                scheduledAt: new Date(item.scheduledAt),
                status: "SCHEDULED",
                creativePhase: "NOT_STARTED",
                sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + index,
                ...(item.videoId ? { videoId: item.videoId } : {}),
                ...(campaignId ? { campaignId } : {}),
                // Stored INTENT, not a charge. See the header.
                ...(item.premiumRail ? { premiumRail: true } : {}),
              },
              select: { id: true },
            }),
        );
        outcomes.push({ ref: item.ref, status: "planned", postId: row.id });
      } catch (err) {
        // ⚠️ ONE ITEM'S THROW MUST NOT UNWIND THE BATCH. Each row is its own
        // insert with no surrounding transaction precisely so that item 13
        // failing leaves items 1-12 committed and lets 14-20 continue.
        console.error("[posts/batch-plan] item failed:", item.ref, err);
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "ROW_FAILED",
          message: "Couldn't create this row. Retry it.",
        });
      }
    }

    const planned = outcomes.filter((o) => o.status === "planned").length;
    return NextResponse.json(
      { outcomes, planned, failed: outcomes.length - planned },
      // 200 even when every item failed: the REQUEST succeeded and its body is
      // the per-item report. A 4xx/5xx here would make a client's `!res.ok`
      // branch discard the very outcomes that say what to retry.
      { status: 200 },
    );
  } catch (err: unknown) {
    console.error("[posts/batch-plan] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
