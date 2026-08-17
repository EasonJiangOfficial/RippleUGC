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
 *   TRIAL BUDGET SPENT → 403 when ZERO slots remain (only items carrying video).
 *     `remainingTrialPosts` is the QUANTITY behind `canCreatePost`'s trial
 *     half, which `remainingPostsToday` cannot see: a trialing creator
 *     resolves to MAX, so the day cap answers 100 to someone who has already
 *     posted all five free videos. At 0 remaining the whole batch is refused
 *     because nothing they wait for makes it pass. At 1–5 remaining the batch
 *     is TRUNCATED like the day cap — plan what fits, refuse extras per item —
 *     so 4/5 used cannot mint 50 rows. Already-planned replays do not consume
 *     a slot.
 *
 *   EDITOR ASSIGNMENT NOT ALLOWED / NOT AFFORDABLE → 403 / 402, NOTHING CREATED.
 *     Added 2026-08 for the owner's third leg (*"assigning vids for auto
 *     editing"*). The SAME argument as the premium refusal and then some: an
 *     `EditRequest` is CHARGED AT SUBMIT, not quoted for later, so a batch
 *     allowed to run as far as the balance stretches would take real money for
 *     the first few clips and refuse the rest. The Discord membership gate and
 *     the whole-batch credit/trial quote are therefore both proven BEFORE the
 *     first row is inserted. See `evaluateBatchEditAssign`.
 *
 *   A BAD/FOREIGN videoId → per item, `ROW_FAILED`, the rest still planned.
 *   AN INSERT THAT THREW → per item, `ROW_FAILED`, the rest still planned.
 *   AN EDIT REQUEST THAT WAS REFUSED AFTER ITS ROW LANDED → the row stays
 *     `planned` and carries `editFailure`. NOT a failed item: the row is
 *     committed, so re-running it would mint a second one for the same video.
 *
 * ═══ CREDITS: A PLAIN BATCH CANNOT COST ANYTHING ══════════════════════════
 * Not by a rule, by SHAPE. Rows land targetless and unenqueued, and `BATCH_PLAN`
 * is absent from `CHARGEABLE_SCHEDULE_ORIGINS` (lib/scheduling/hooks.ts), so
 * `recordScheduledPostsCreated` returns before it reads a plan or a balance.
 * A `premiumRail: true` mark is stored on the row as INTENT; the PREMIUM_POST
 * debit (0.5 credits per platform) falls due when the creator actually schedules it, via
 * `recordScheduledPostPublishable` (the `PROMOTION_SEAM`). The batch UI quotes
 * that as a future total, which is what it is.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Plan } from "@prisma/client";
import { createId } from "@paralleldrive/cuid2";

import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { PLANNER_OPTIMISTIC_DRAFTS } from "@/lib/feature-flags";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  hasLinkedAccountCampaign,
  LINKED_ACCOUNT_CAMPAIGN_REFUSAL,
} from "@/lib/posts/require-linked-account-campaign";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  remainingPostsToday,
  remainingTrialPosts,
  trialPostBudgetExtraReason,
  trialPostBudgetSpentReason,
  type EffectivePlanUser,
} from "@/lib/plan";
import { resolvePremiumRailGate } from "@/lib/plan/premium-rail-gate";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import { assertAutoEditingAllowed } from "@/lib/discord/auto-edit-gate";
import { discordJoinBlocks } from "@/lib/discord/creator-join-gate";
import { resolveCreatorEditRequestGate } from "@/lib/editor/creator-requests";
import { isCreditMeteredUser } from "@/lib/credits/plans";
import { assignBatchEditRequest } from "@/lib/editor/batch-edit-assign";
import {
  batchOperationKey,
  beginBatchOperation,
  claimBatchOperation,
  readBatchOperation,
  releaseBatchOperation,
} from "@/lib/idempotency/batch-operations";
import {
  attachEditRequestToBatchOperation,
  findBatchOperation,
  isDuplicateBatchOperation,
  recordBatchOperation,
} from "@/lib/idempotency/batch-operation-record";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import {
  MAX_BATCH_ITEMS,
  allocateDayCap,
  dayCapMessage,
  evaluateBatchEditAssign,
  evaluateBatchPremium,
  isValidReferenceUrl,
  resolveRowDeal,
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
  /**
   * The row's caption. Empty is fine; `lib/planner/post-title.ts` names it.
   *
   * ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX HERE TOO (2026-08-14). This
   * route is FREE at creation by shape (`BATCH_PLAN` is absent from
   * `CHARGEABLE_SCHEDULE_ORIGINS` — see the header), so it cannot reproduce
   * the "charged, no rail, no refund" money defect on its own. It could
   * still MINT the prefix the PATCH promotion guard and the tutorial-cleanup
   * janitor both treat as a fact about the row, permanently freezing a
   * planner shell the creator can never finalize. Same rule, same message,
   * as `POST /api/posts` and `PATCH /api/posts/[id]` — the prefix stays
   * system-owned at every door, not just the chargeable ones.
   */
  description: z.string().max(2200).optional().refine(
    (val) => val === undefined || !val.startsWith("[Tutorial] "),
    { message: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  scheduledAt: z.string().datetime(),
  /**
   * ⛳ THIS ROW'S UGC DEAL, overriding the batch's (owner, 2026-08-10:
   * *"campaign should be adjustable per video for batch upload"*).
   *
   * Omitted means "follow the batch", which is what almost every row does — the
   * absence IS the default, so there is no reconciliation between a row that
   * chose and a row that did not. Every distinct id here is ownership-checked
   * with exactly the same query the batch-level one gets: a per-row id is
   * client input and must not be a way around that check.
   *
   * ⚠️ `null` IS A THIRD, DISTINCT ANSWER: the creator explicitly picked "No
   * UGC Deal" for this row. `.nullish()` rather than `.optional()` is what lets
   * the wire carry that choice at all — while it was merely optional, the only
   * shapes were "an id" and "absent", so an explicit no-deal was indistinguish-
   * able from never having chosen and `resolveRowDeal`'s fallback handed the
   * row the batch's deal. With a brand-owned batch deal that silently moves the
   * row onto `postNeedsApproval`'s BRAND branch, which never reads the
   * creator's own `creatorRequireApproval`.
   */
  campaignId: z.string().min(1).nullish(),
  /**
   * ⛳ THE RAIL, PER ITEM. Sent only when the creator marked it; the column
   * defaults to false, so an omitted field keeps the free API rail — the same
   * convention `POST /api/posts` documents.
   */
  premiumRail: z.boolean().optional(),
  /**
   * ⛳ SEND THIS CLIP TO THE EDITORS (owner: *"assigning vids for auto
   * editing"*). Per item, because a creator marks SOME of a batch, not all of
   * it. Sent only when marked; omitted means a plain planner row, exactly as
   * before this field existed.
   *
   * ⚠️ NOT LIKE `premiumRail`, WHICH IS STORED INTENT. This one SPENDS: it
   * raises a real `EditRequest` through `createEditRequest`, which debits the
   * creator inside the transaction that creates it. See the batch quote below.
   */
  autoEdit: z.boolean().optional(),
  /**
   * ⛳ THE ORGANISER'S GROUPING, ON THE WIRE (owner, 2026-08-12: *"theres a
   * organzing tool that assigns clips to certain videos so the editors know
   * what clips to use for the video"*).
   *
   * When auto-editing is ON, an item is not a file — it is a VIDEO the creator
   * assembled out of raw material, and these are the storage keys they filed
   * under it. They were uploaded by the browser through
   * `POST /api/editing/requests/upload-url`, so they already live under
   * `edit-requests/<userId>/…`; `verifyIngredientObjects` re-asserts that prefix
   * per key, which is what stops a hand-built request naming someone else's
   * object. There is no `videoId` on such an item — no `Video` row exists yet,
   * and the editor's finished cut is what lands on the row later.
   *
   * ⚠️ THE CAP IS THE EDIT REQUEST'S, NOT A NEW ONE. A group IS one request, so
   * it can hold at most `MAX_INGREDIENTS_PER_REQUEST` files — refused HERE as
   * well as at submit, because the alternative is quoting a creator for a batch
   * the domain layer then rejects group by group.
   */
  assetPaths: z
    .array(z.string().trim().min(1).max(1024))
    .max(MAX_INGREDIENTS_PER_REQUEST)
    .optional(),
  /**
   * ⛳ THIS VIDEO'S OWN REFERENCE LINK, overriding the batch's (owner,
   * 2026-08-16: every video in a bulk send gets its own reference video).
   *
   * Omitted means "follow the batch" — the same convention `campaignId` above
   * already uses, so the absence IS the default and there is nothing to
   * reconcile between a video that chose and one that did not. A batch where
   * nobody overrode anything is byte-for-byte the payload this route took
   * before the field existed, which is what keeps
   * `lib/planner/batch-plan-run.ts` (the composer's Plan and Post paths, which
   * send only the batch-level link) working unchanged.
   *
   * ⚠️ PRESENT-BUT-UNOPENABLE IS NOT "ABSENT". Blank or whitespace is refused
   * at the schema by `.trim().min(1)`; a non-blank value that is not an http(s)
   * URL is refused below by `isValidReferenceUrl`, NOT quietly replaced by the
   * batch default. Falling back would hand the editors a reference the creator
   * never picked for this video.
   */
  referenceVideoId: z.string().trim().min(1).max(255).optional(),
});

const schema = z.object({
  /**
   * ⛳ THE CLIENT'S LOGICAL OPERATION ID FOR THIS RUN (2026-08, Codex HIGH).
   *
   * Minted once when the batch is staged and re-sent UNCHANGED by every retry.
   * With each item's `ref` it forms `(userId, batchRunId, ref)` — the identity
   * that lets a replay return the ORIGINAL planner row and edit request instead
   * of minting a second row and taking a second 4-credit `EDIT` debit.
   *
   * Optional: without it the identity degrades to `(userId, ref)`, which is
   * still stable across a retry because `ref` is minted at staging time and
   * every retry path preserves it. `BatchPlanPanel` does not send one yet.
   */
  batchRunId: z.string().min(1).max(64).optional(),
  campaignId: z.string().min(1).optional(),
  /**
   * THE BATCH'S DEFAULT reference link — used by every `autoEdit` item that
   * did not send its own, and meaningless when nothing is marked.
   *
   * ⚠️ IT IS NO LONGER THE ONLY ONE (owner, 2026-08-16). `itemSchema.
   * referenceVideoId` overrides it per video; this stays because a creator
   * cutting ten clips from ONE reference should still type it once. What is
   * required is not this field but the RESOLUTION: every marked item must end
   * up with an openable link, its own or this one — see `resolveItemReference`
   * and the `NO_REFERENCE_VIDEO` refusal below.
   *
   * `EditRequest.referenceVideoId` is NOT NULL by design (Q12.3), so every
   * request needs one; asking per clip would be N pastes, which is precisely
   * the one-at-a-time chore batching exists to remove. The two existing
   * reference pickers (`InspirationPickerPanel`, `ReferenceFromUrlInput`) both
   * PATCH an existing post, so neither can run before this request has created
   * any — hence a plain link, stored verbatim with a null
   * `referenceVideoType`, which is the shape the editor board already renders
   * as a hyperlink.
   */
  referenceVideoId: z.string().trim().min(1).max(255).optional(),
  /**
   * ⛳ ONE BRIEF FOR THE WHOLE BATCH (owner, 2026-08-12: reference video plus
   * "notes for the editor"). Batch-level for the same reason the reference is:
   * asking per video would be N essays, which is the one-at-a-time chore
   * batching exists to remove. Bounded by the same 5000 the single-request
   * route uses, so the two cannot drift into a silent 400.
   */
  notes: z.string().max(5000).optional(),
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

    const { campaignId, items, batchRunId } = parsed.data;
    const referenceVideoId = (parsed.data.referenceVideoId ?? "").trim();
    const batchNotes = (parsed.data.notes ?? "").trim();

    /**
     * ⛳ THE RESOLUTION RULE: this video's own link, else the batch's default.
     *
     * One function, used by BOTH the refusal below and the `assignBatchEditRequest`
     * call that actually stores the value, so what is validated is exactly what
     * is written. A second copy of this expression at the write site is how a
     * batch could be admitted on one reference and persist another.
     */
    const resolveItemReference = (item: { referenceVideoId?: string }): string =>
      (item.referenceVideoId ?? "").trim() || referenceVideoId;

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

    // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
    // lib/posts/require-linked-account-campaign.ts. Resolved ONCE here
    // (one query, not one per item) but APPLIED PER ITEM, inside the loop
    // below, AFTER that item's own replay check — never as a whole-batch
    // pre-refusal. A whole-batch pre-check was tried and reverted (Codex
    // review, 2026-08-14): "the gate belongs on creating NEW work, never on
    // completing or retrying work that already exists" — a MIXED batch
    // (some items already committed, some genuinely new) must still let the
    // already-committed items replay even when every account has since
    // disconnected; only the genuinely-new items in that same batch are
    // refused. Matches the file's own "one row failing does not unwind the
    // batch" isolation.
    const hasLinkedAccount = await hasLinkedAccountCampaign(userId!);

    // ── Campaign ownership — mirrors POST /api/posts/draft exactly ──────────
    // EVERY distinct id in play, batch-level and per-row alike: a per-row deal
    // is client input, so exempting it would make the override the way around
    // this check. Deduped so a batch of twenty rows on one deal is still one
    // query, and refused WHOLE — a batch that planned the good rows and dropped
    // the rest would leave the creator reconciling by hand.
    const campaignIdsInPlay = new Set(
      [campaignId, ...items.map((i) => i.campaignId)].filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    );
    // fulfilment rides along on this ownership read so the rail stamp and the
    // premium quote cannot disagree about which campaigns are boosted.
    const campaignBoostedById = new Map<string, boolean>();
    for (const id of campaignIdsInPlay) {
      const campaign = await prisma.campaign.findFirst({
        where: { id, userId: userId!, archivedAt: null },
        select: { id: true, userId: true, brandId: true, fulfilment: true },
      });
      if (!campaign || isOrgRootBrandCampaign(campaign)) {
        return NextResponse.json(
          { error: "Campaign not found or is archived" },
          { status: 404 },
        );
      }
      campaignBoostedById.set(
        id,
        campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
      );
    }

    // ── The premium quote, RE-PROVEN SERVER-SIDE ───────────────────────────
    // Campaign-stamped rows (Unit 4) AND an explicit premiumRail mark (epic
    // rail gate). The mark on a NORMAL / missing campaign must still 400
    // PREMIUM_REQUIRES_BOOSTED_CAMPAIGN rather than silently downgrade.
    const premiumCount = items.filter((i) => {
      const id = resolveRowDeal(i.campaignId, campaignId);
      return i.premiumRail === true || Boolean(id && campaignBoostedById.get(id));
    }).length;
    const editCount = items.filter((i) => i.autoEdit === true).length;

    // ⛳ THE `/auto-edit` DELIVERIES PAGE'S BATCH-FOLDER ID (EditRequest.
    // batchGroupId). Minted ONCE for this whole call, and ONLY when it is
    // sending MORE THAN ONE video to the editors — a batch of exactly one is,
    // to the creator, indistinguishable from a single send from the composer
    // or the slideout, and grouping it into its own one-item folder would
    // clutter the deliveries view with folders that organise nothing. See the
    // column's doc comment in schema.prisma.
    const batchGroupId = editCount > 1 ? createId() : null;

    // Resolved ONCE for both paid marks. It MUST be the EFFECTIVE plan: a
    // lapsed trial still stores MAX while `effectivePlan` collapses it to FREE.
    let plan: Plan | null = null;
    // Is this ACCOUNT credit-metered? Resolved alongside `plan` from the SAME
    // row, because a TRIALING creator resolves to MAX and is nonetheless
    // outside the credit system (owner, 2026-08-13) — see
    // `isCreditMeteredUser`, lib/credits/plans.ts.
    let creditMetered = false;
    if (premiumCount > 0 || editCount > 0) {
      const planUser = await prisma.user.findUnique({
        where: { id: userId! },
        select: EFFECTIVE_PLAN_SELECT,
      });
      if (!planUser) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
      plan = effectivePlan(planUser as EffectivePlanUser);
      creditMetered = isCreditMeteredUser({ ...planUser, plan });
    }

    if (premiumCount > 0) {
      // ⛳ THE SHARED PREDICATE, IN ITS REAL ORDER (2026-08-15).
      //
      // `evaluatePremiumRailOffer` answers plan → rail → campaign → money.
      // This door used to 400 CAMPAIGN_NOT_BOOSTED FIRST, so a creator whose
      // plan cannot offer the rail at all (or whose rail is down) was told
      // "boost this campaign" — a lie, and a 400 that hid the real reason.
      // `evaluateBatchPremium` already forwards that order; we just have to
      // let it run instead of short-circuiting the campaign check.
      //
      // `POST /api/posts` has refused a premium post on a normal campaign
      // since 2026-08-12 (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`). THIS door
      // still must refuse that case — after plan/rail, and as a 400 with
      // the same copy, not a 402. No campaign at all ⇒ nothing backs a
      // boost either.
      //
      // ⛔ THE WHOLE BATCH, EVEN FOR ONE ROW. Each row's deal is its own
      // (`resolveRowDeal`). Planning the boosted rows and dropping the rest
      // is the half-sold batch this route refuses everywhere else.
      const everyPremiumRowIsBoosted = items.every(
        (i) =>
          i.premiumRail !== true ||
          campaignBoostedById.get(resolveRowDeal(i.campaignId, campaignId) ?? "") ===
            true,
      );

      const gate = await resolvePremiumRailGate(userId!, plan!, creditMetered);
      // ⛳ BOTH EXTRA ARGUMENTS ARE REQUIRED — see `evaluateBatchPremium`.
      //
      // `platformCount: null` is the honest answer HERE: a batch row lands
      // TARGETLESS by construction, so the quote is a FLOOR. The real
      // per-platform debit falls later, at `recordScheduledPostPublishable`.
      //
      // `campaignBoosted` is the shared predicate's third input, not a
      // pre-proven `true`. The campaign 400 below reads the blocked reason
      // the predicate already computed.
      const offer = evaluateBatchPremium(
        gate,
        premiumCount,
        null,
        everyPremiumRowIsBoosted,
      );

      if (!offer.offered) {
        // PLAN_INELIGIBLE / RAIL_UNAVAILABLE. These outrank the campaign
        // check — `resolvePublishRouting` would silently downgrade, so
        // writing `premiumRail: true` and saying nothing sells the wrong
        // product. Refuse instead; un-marking is one click.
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
      if (offer.blocked?.reason === "CAMPAIGN_NOT_BOOSTED") {
        return NextResponse.json(
          {
            error:
              "Premium posting is part of a boosted campaign. Boost this campaign, or " +
              "un-mark these rows to plan them on the normal API rail.",
            code: "PREMIUM_REQUIRES_BOOSTED_CAMPAIGN",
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

    // ── THE EDIT ASSIGNMENT, GATED AND PRICED FOR THE WHOLE BATCH ──────────
    //
    // ⚠️ THIS IS THE SECOND REFUSAL THAT LOSES THE WHOLE BATCH, AND IT LOSES IT
    // HARDER THAN THE PREMIUM ONE. A premium mark is stored intent — nothing is
    // owed when the batch commits. An edit request is CHARGED AT SUBMIT, inside
    // `createEditRequest`'s transaction. So a batch that were allowed to run
    // "as far as the balance stretches" would take the creator's money for the
    // first two clips and refuse the other eight, having already committed
    // their planner rows. Refusing up front costs one click (un-mark, or top
    // up) and no re-upload, because the files are still staged in the browser.
    //
    // Nothing here runs for a batch that marked nothing — a plain batch must
    // never touch the credit engine, the Discord API, or the editor gate.
    let editBrandId: string | null = null;
    if (editCount > 0) {
      // Material is the whole point of an assignment, and it arrives through
      // one of TWO doors (see lib/editor/batch-edit-assign.ts): a `videoId` the
      // clip already became, or the organiser's `assetPaths` — the material the
      // creator filed under THIS video. An item with neither is only reachable
      // from a hand-built request, or from an organiser group left empty.
      if (
        items.some(
          (i) =>
            i.autoEdit === true &&
            !i.videoId &&
            (i.assetPaths?.length ?? 0) === 0,
        )
      ) {
        return NextResponse.json(
          {
            error:
              "Every video sent to the editors needs at least one clip, image or sound assigned to it.",
            code: "AUTO_EDIT_WITHOUT_MATERIAL",
          },
          { status: 400 },
        );
      }

      // ⛳ DEDUPE ACROSS GROUPS — RULE ①, RE-PROVEN SERVER-SIDE. The organiser
      // makes "one material belongs to exactly ONE video" structural
      // (lib/planner/material-groups.ts), but that is a browser fact. Two groups
      // naming one key would hand the editors the same clip twice and charge
      // for both, so the batch is refused WHOLE rather than silently
      // de-duplicated: dropping it from one group would quietly change which
      // video the creator built.
      const assignedPaths = items.flatMap((i) => i.assetPaths ?? []);
      if (new Set(assignedPaths).size !== assignedPaths.length) {
        return NextResponse.json(
          {
            error:
              "One of your files is assigned to more than one video. Put it in a single video and try again.",
            code: "MATERIAL_IN_TWO_VIDEOS",
          },
          { status: 400 },
        );
      }

      // ⛳ THE DISCORD PRE-FLIGHT (owner: *"for autoediting the user must be in
      // the discord server, add a check to see if theyre in there"*).
      // Batch-level, because it is a fact about the creator and not about a
      // clip, and up here so a refused batch writes NO planner rows at all
      // rather than planning twenty and failing twenty handoffs.
      //
      // ⚠️ NOT THE AUTHORITY, AND IT NO LONGER FAILS CLOSED. `createEditRequest`
      // holds the real gate (step 2d) and every door runs through it. This
      // check exists only to fail the batch early, and it asks the SAME
      // predicate: `discordJoinBlocks`.
      //
      // ⚠️ IT USED TO READ `!discordGate.allowed`, AND THAT WAS A LAUNCH
      // BLOCKER. `allowed` is false for SEVEN reasons; five of them are about
      // OUR infrastructure, not about the creator. One rate limit on our bot
      // token and every batch every creator submitted was 403'd. Only a
      // DEFINITIVE refusal — they have not linked, or Discord answered 404 —
      // may block a person. Do not "restore fail-closed" here.
      const discordGate = await assertAutoEditingAllowed(userId!);
      if (discordJoinBlocks(discordGate)) {
        return NextResponse.json(
          { error: discordGate.message, code: "AUTO_EDIT_GATE_CLOSED", gate: discordGate },
          { status: 403 },
        );
      }

      const editGate = await resolveCreatorEditRequestGate(userId!, plan!, creditMetered);
      // ⛳ VALIDATE BEFORE THE CHARGE, NOT AFTER (Codex finding). A non-blank
      // string is not a reference an editor can open — see
      // `isValidReferenceUrl`'s doc for why a scheme allowlist is the floor.
      //
      // ⛳ EVERY MARKED VIDEO, NOT JUST THE BATCH. Since the per-video override
      // exists, "the batch has a link" is no longer the question — `Edit
      // Request.referenceVideoId` is NOT NULL (Q12.3) and each item creates its
      // OWN request, so the question is whether each item RESOLVES to one.
      // Refused WHOLE and up here, before the first insert: dropping the
      // reference-less items would silently plan fewer videos than were asked
      // for, and letting them through would surface as a database constraint
      // error after some of the batch had already been charged.
      const reflessRefs = items
        .filter((i) => i.autoEdit === true && !isValidReferenceUrl(resolveItemReference(i)))
        .map((i) => i.ref);
      const offer = evaluateBatchEditAssign(
        editGate,
        editCount,
        reflessRefs.length === 0,
      );

      if (!offer.offered) {
        return NextResponse.json(
          {
            error:
              "Sending videos to the editors is available on the Pro and Max plans. " +
              "Un-mark these and plan them without an editor.",
            code: offer.reason,
          },
          { status: 403 },
        );
      }
      if (offer.blocked) {
        // TRIAL_EDIT_LIMIT is an ENTITLEMENT refusal, not a payment one, and it
        // shares 403 with the plan gate for the reason the submit route states:
        // a trialing creator who has spent their subsidised edits usually still
        // HAS credits, so the buy-top-ups upsell would sell them something that
        // does not unblock them.
        const status =
          offer.blocked.reason === "TRIAL_EDIT_LIMIT"
            ? 403
            : offer.blocked.reason === "INSUFFICIENT_CREDITS" ||
                offer.blocked.reason === "ACCOUNT_FROZEN"
              ? 402
              : 400;
        const missingReference = offer.blocked.reason === "NO_REFERENCE_VIDEO";
        return NextResponse.json(
          {
            // ⛳ NAME THEM. `evaluateBatchEditAssign` is shared with the
            // browser's live preview and knows nothing about which items the
            // wire carried, so the per-video sentence is written here — and
            // the refs go with it, because `ref` is the client's own stable
            // key (see `itemSchema.ref`): a POSITION would re-label the wrong
            // trays the moment a retry re-submits only the failures.
            error: missingReference
              ? `${
                  reflessRefs.length === 1
                    ? "One of these videos has"
                    : `${reflessRefs.length} of these videos have`
                } no reference link an editor can open. Give ${
                  reflessRefs.length === 1 ? "it" : "each of them"
                } one, or set a reference link for the whole batch.`
              : offer.blocked.detail,
            code: offer.blocked.reason,
            ...(missingReference ? { missingReferenceRefs: reflessRefs } : {}),
            requiredCredits: offer.totalCredits,
            balanceCredits: offer.balanceCredits,
            shortfallCredits: offer.shortfallCredits,
          },
          { status },
        );
      }

      // Snapshotted at submit, exactly as `POST /api/editing/requests` does —
      // brand editors read this column; a brand-null request is served by
      // GLOBAL editors.
      const creator = await prisma.user.findUnique({
        where: { id: userId! },
        select: { brandId: true },
      });
      editBrandId = creator?.brandId ?? null;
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

    // ── The TRIAL's 5-post budget — the refusal the day cap cannot make ────
    // `remainingPostsToday` reads `PLAN_LIMITS[effectivePlan].postsPerDay` and
    // nothing else, and a trialing creator resolves to MAX — so it answers 100
    // to someone who has already posted all five of their free videos. This is
    // the SHARED meter `canCreatePost` reads, as a QUANTITY: a yes/no at 4/5
    // used would admit a 50-item batch and overshoot the five.
    //
    // ⚠️ ZERO REMAINING IS A WHOLE-BATCH REFUSAL. Nothing the creator waits
    // for makes it pass, so trimming to "as many as fit" would silently plan
    // zero new rows. ONE-TO-FIVE REMAINING TRUNCATES, like the day cap: plan
    // what fits, refuse extras per item. Already-planned replays do not take
    // a slot — they are skipped before the decrement in the loop below.
    //
    // The two conditions narrow the trial half:
    //   • video only — a videoless planner shell has never metered on ANY path
    //     (`POST /api/posts/draft` does not call this gate at all), and the
    //     PATCH that later attaches its video runs the gate itself.
    //   • day-cap room only — the OTHER refusal inside `canCreatePost` is the
    //     day cap, already applied per item above, and losing the whole batch
    //     to it is the failure this route is designed against.
    const trialAllowance = await remainingTrialPosts(userId!);
    let trialRoom = trialAllowance.remaining;
    if (
      videoedIndices.length > 0 &&
      allowance.remaining > 0 &&
      Number.isFinite(trialAllowance.limit) &&
      trialAllowance.remaining === 0
    ) {
      return NextResponse.json(
        { error: trialPostBudgetSpentReason(), upgradeRequired: true },
        { status: 403 },
      );
    }

    // ── Create, one row at a time, each failure its own ────────────────────
    const outcomes: BatchOutcome[] = [];
    // Unique-per-row sortOrder offset, same convention as the draft route and
    // ensure-daily: one batch must not stack fifty rows on one value.
    const offsetBase = Date.now() % 1_000_000;

    for (const [index, item] of items.entries()) {
      // ═══ REPLAY OF AN ITEM THAT ALREADY COMMITTED ════════════════════════
      // FIRST in the loop, so an item whose row already exists can never reach
      // the insert or `assignBatchEditRequest` — which is what stops a second
      // planner row and a second 4-credit `EDIT` debit for the same clip.
      //
      // Reported as `planned`, carrying the ORIGINAL ids, because that is what
      // is true: the row exists and the editors already have the clip.
      const opKey = batchOperationKey("batch-plan", userId!, batchRunId, item.ref);
      /** The SAME identity, for the durable Postgres record. */
      const opId = {
        flow: "batch-plan" as const,
        userId: userId!,
        batchRunId,
        ref: item.ref,
      };
      // Redis first (cheap, the common case), then Postgres. The DB read is what
      // answers a retry whose 15-minute lease already expired — the residual
      // window lib/idempotency/batch-operations.ts documents.
      const prior =
        (await readBatchOperation(opKey)) ?? (await findBatchOperation(opId));
      if (prior) {
        outcomes.push({
          ref: item.ref,
          status: "planned",
          postId: prior.postId,
          ...(prior.editRequestId ? { editRequestId: prior.editRequestId } : {}),
        });
        continue;
      }

      // ⛳ THE ACCOUNTS GATE, PER ITEM — only items that are NOT already a
      // replay (the check right above) reach here, so this only ever
      // refuses genuinely NEW work. See the resolution note above the loop.
      // `REFUSED` — the server applied a rule and said no; the creator has
      // to change something (link an account) before retrying identically
      // would do anything different, so it is correctly NOT in
      // RETRYABLE_FAILURE_CODES.
      if (!hasLinkedAccount) {
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "REFUSED",
          message: LINKED_ACCOUNT_CAMPAIGN_REFUSAL.error,
        });
        continue;
      }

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

      // Trial slots are consumed only by NEW videoed rows. Replays above
      // already continued. Videoless shells never meter. A paying account
      // has remaining Infinity and skips this.
      if (
        item.videoId &&
        ownedVideoIds.has(item.videoId) &&
        Number.isFinite(trialRoom)
      ) {
        if (trialRoom <= 0) {
          outcomes.push({
            ref: item.ref,
            status: "failed",
            phase: "plan",
            code: "REFUSED",
            message: trialPostBudgetExtraReason(trialAllowance.remaining),
          });
          continue;
        }
        trialRoom -= 1;
      }

      // This row's deal: its own if it overrode, else the batch's. Resolved
      // ONCE so the scheduling intent, the row and the editor handoff below
      // cannot disagree about which deal this video belongs to.
      //
      // ⚠️ `resolveRowDeal`, NOT `??`: an explicit `null` from the client means
      // "No UGC Deal" and must NOT fall through to the batch's. `??` treated
      // that choice as an absence.
      const rowCampaignId = resolveRowDeal(item.campaignId, campaignId);

      // ⛳ TAKE THE KEY, HERE AND NOT EARLIER. Everything above this line is a
      // pre-commit refusal (an unowned video, the day cap) and must leave the
      // key free for a later retry; everything below writes. `SET NX` is what
      // stops two CONCURRENT submits of the same item from both reaching the
      // insert — the replay read above cannot, because both attempts pass it.
      const claim = await beginBatchOperation(opKey);
      if (claim.state === "replay") {
        outcomes.push({
          ref: item.ref,
          status: "planned",
          postId: claim.result.postId,
          ...(claim.result.editRequestId
            ? { editRequestId: claim.result.editRequestId }
            : {}),
        });
        continue;
      }
      if (claim.state === "in-flight") {
        // Another attempt is mid-write and may already have committed. Saying
        // `ROW_FAILED` here would assert "no row exists", which is exactly what
        // is not known. `UNKNOWN_COMMIT` stays retryable, and the retry is safe:
        // it resolves to a replay once the other attempt claims its result.
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "UNKNOWN_COMMIT",
          message:
            "This one is still being created from another attempt. Give it a moment, then retry.",
        });
        continue;
      }
      // `null` when Redis could not answer: the operation runs unprotected
      // (logged by `beginBatchOperation`) and there is no lease to give back.
      const claimToken = claim.state === "claimed" ? claim.token : null;

      let row: { id: string };
      try {
        // ⚠️ WRAPPED IN A TRANSACTION *ONLY* SO THE DURABLE IDENTITY COMMITS
        // WITH THE ROW. BATCH_PLAN is the free rail (no targets, no publish
        // job, no debit — see the intent below), so there is no charge to join;
        // what the transaction buys is that a committed planner row and the
        // record saying "this item is done" can never exist apart. Without it,
        // a crash between the two re-opens the exact window this table closes.
        //
        // Still one transaction PER ITEM, never one for the batch: item 13
        // failing must leave items 1-12 committed.
        row = await prisma.$transaction(async (tx) => {
          const created = await createScheduledPostRow(
          {
            // The EIGHTH origin (lib/scheduling/types.ts). FREE: no targets, no
            // publish job, so nothing can go out and nothing is owed until the
            // creator schedules the row. NO `tx` and NO `plan` are passed
            // because the charge path returns before it reads either — exactly
            // as `CREATOR_DRAFT` does.
            origin: "BATCH_PLAN",
            userId: userId!,
            campaignId: rowCampaignId,
            hasVideo: Boolean(item.videoId),
            hasTargets: false,
            willPublish: false,
          },
          () =>
            tx.scheduledPost.create({
              data: {
                userId: userId!,
                description: item.description ?? "",
                scheduledAt: new Date(item.scheduledAt),
                status: "SCHEDULED",
                creativePhase: "NOT_STARTED",
                sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + index,
                // Approval is opt-out — same default, same reasoning, as
                // POST /api/posts/draft. A batch-planned row is targetless by
                // design and opens in the same slide-out, whose toggle reads
                // the persisted column; without this it renders OFF. It also
                // hardens the concern __tests__/design/batch-plan-not-auto-
                // publishable.test.ts exists for: a planned row that somehow
                // acquires targets is now held rather than published.
                creatorRequireApproval: true,
                ...(item.videoId ? { videoId: item.videoId } : {}),
                ...(rowCampaignId ? { campaignId: rowCampaignId } : {}),
                // Stamp from the campaign, same as POST /api/posts.
                premiumRail: Boolean(
                  rowCampaignId && campaignBoostedById.get(rowCampaignId),
                ),
              },
              select: { id: true },
            }),
          );
          await recordBatchOperation(tx, opId, { postId: created.id });
          return created;
        });
      } catch (err) {
        // ── THE DURABLE CONSTRAINT FIRED: THIS ITEM ALREADY COMMITTED ──────
        // Checked FIRST, because it is the one throw that proves a row EXISTS.
        // The transaction rolled back, so nothing was duplicated; report the
        // ORIGINAL ids as `planned`, exactly as the replay at the top of the
        // loop would have if the lease had survived.
        if (isDuplicateBatchOperation(err)) {
          const committed = await findBatchOperation(opId);
          outcomes.push(
            committed
              ? {
                  ref: item.ref,
                  status: "planned",
                  postId: committed.postId,
                  ...(committed.editRequestId
                    ? { editRequestId: committed.editRequestId }
                    : {}),
                }
              : {
                  // The index fired but the row is unreadable. `UNKNOWN_COMMIT`,
                  // never `ROW_FAILED` — the latter's docblock ASSERTS no row
                  // exists, and one demonstrably does.
                  ref: item.ref,
                  status: "failed",
                  phase: "plan",
                  code: "UNKNOWN_COMMIT",
                  message:
                    "This one was already created. Refresh the planner, then retry it if it is missing.",
                },
          );
          continue;
        }
        // ⚠️ ONE ITEM'S THROW MUST NOT UNWIND THE BATCH. Each row is its own
        // transaction precisely so that item 13 failing leaves items 1-12
        // committed and lets 14-20 continue.
        //
        // ⛳ THIS CATCH IS NOW ROW-CREATION ONLY, AND THAT IS THE FIX. It used
        // to wrap the editor handoff as well, so a throw from `createEditRequest`
        // — AFTER the planner row had committed — was reported as `ROW_FAILED`,
        // a code whose docblock states it "ASSERTS no row exists". The creator's
        // Retry then bought a second row and a second 4-credit EDIT.
        console.error("[posts/batch-plan] item failed:", item.ref, err);
        // Nothing committed: the insert threw. Give the key back so the retry
        // this outcome invites can actually take it.
        if (claimToken) await releaseBatchOperation(opKey, claimToken);
        outcomes.push({
          ref: item.ref,
          status: "failed",
          phase: "plan",
          code: "ROW_FAILED",
          message: "Couldn't create this row. Retry it.",
        });
        continue;
      }

      // ═══ COMMITTED. NOTHING BELOW MAY REPORT "no row was created". ════════
      {
        // ── The editor handoff, per item, AFTER the row exists ─────────────
        // The row is the link target (`EditRequest.scheduledPostId`), so it has
        // to exist first — that column is what makes `addDeliveredEditToPlanner`
        // return THIS row instead of minting a second one for the same video.
        //
        // ⚠️ A FAILED ASSIGNMENT DOES NOT UN-PLAN THE ROW. The row is committed
        // and re-running the item would mint a duplicate; the failure is
        // reported ON that row with the server's own sentence, and the recovery
        // is the per-row "Send this to an editor" the slideout already carries.
        // The commonest cause is the trial-subsidy cap, which is counted under
        // an advisory lock inside `createEditRequest` and so can still bite
        // between the batch quote above and this call.
        if (item.autoEdit === true) {
          // Belt-and-suspenders: `assignBatchEditRequest` is contractually
          // non-throwing, but THIS route's invariant — a committed row is never
          // reported as "nothing was created" — must not rest on another
          // module's promise. An escape degrades to the same per-row failure
          // sentence, on the row, which is what the creator can act on.
          let assigned: Awaited<ReturnType<typeof assignBatchEditRequest>>;
          try {
            assigned = await assignBatchEditRequest({
              creatorUserId: userId!,
              plan: plan!,
              // EXACTLY ONE DOOR PER ITEM. The organiser's groups carry
              // `assetPaths` and no video; the auto-edit-off-shaped path
              // carries a `videoId` that is copied into the ingredient
              // namespace. The guard above proved one of them is present.
              ...(item.assetPaths?.length
                ? { assetPaths: item.assetPaths }
                : { videoId: item.videoId! }),
              // THIS video's own link, else the batch default. Proven openable
              // by the whole-batch guard above, which asks the same function.
              referenceVideoId: resolveItemReference(item),
              brandId: editBrandId,
              campaignId: rowCampaignId,
              scheduledPostId: row.id,
              caption: item.description || null,
              notes: batchNotes || null,
              batchGroupId,
            });
          } catch (err) {
            console.error(
              "[posts/batch-plan] editor handoff threw for a COMMITTED row:",
              item.ref,
              row.id,
              err,
            );
            assigned = {
              ok: false,
              message:
                "The row was planned, but handing the clip to the editors failed. Send it from the planner row.",
            };
          }
          // ⛳ CLAIM IT. The row is committed and — when the assignment
          // succeeded — the 4 credits are spent, so a replay must be answered
          // with THESE ids. Claimed even when the assignment FAILED: the row
          // still exists, and re-running the item would mint a duplicate of it.
          await claimBatchOperation(opKey, {
            postId: row.id,
            ...(assigned.ok ? { editRequestId: assigned.editRequestId } : {}),
          });
          // Enrich the DURABLE record too, so a replay answered from Postgres
          // (after the lease expires) still names the edit request rather than
          // inviting the creator to send the same clip a second time.
          if (assigned.ok) {
            await attachEditRequestToBatchOperation(opId, assigned.editRequestId);
          }
          outcomes.push(
            assigned.ok
              ? {
                  ref: item.ref,
                  status: "planned",
                  postId: row.id,
                  editRequestId: assigned.editRequestId,
                }
              : {
                  ref: item.ref,
                  status: "planned",
                  postId: row.id,
                  editFailure: assigned.message,
                },
          );
          continue;
        }

        // Committed — a replay of this item returns this row, never a second.
        await claimBatchOperation(opKey, { postId: row.id });
        outcomes.push({ ref: item.ref, status: "planned", postId: row.id });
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
