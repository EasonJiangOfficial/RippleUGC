/**
 * POST /api/posts  — create a scheduled post and enqueue the BullMQ job
 * GET  /api/posts  — list all scheduled posts for the user
 */
import { NextRequest, NextResponse } from "next/server";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { usesSwelloTikTokDefaults, swelloTikTokDefaultsAccountIds, lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal } from "@/lib/swello/tiktok-settings";
import { manualTikTokSettingsSchema as tikTokSettingsSchema, manualTikTokTargetFields as tikTokTargetFields } from "@/lib/swello/tiktok-sound-settings";
import { youtubeCreateSettingsSchema, youtubeTargetFields, swelloYouTubeDefaultsAccountIds, lockSwelloYouTubeDefaultsInTx } from "@/lib/swello/youtube-settings";
import { instagramSettingsSchema, instagramTargetFields, swelloInstagramAccountIds, lockSwelloInstagramInTx } from "@/lib/swello/instagram-settings";
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";
import {
  EDIT_HOLD_REQUEST_SELECT,
  EDIT_REQUEST_OPEN_STATUSES,
} from "@/lib/posts/editor-hold";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import {
  BOOSTED_HELD_MIN_LEAD_CODE,
  earliestScheduleMs,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import { getBoostedLimits } from "@/lib/swello/capabilities";
import { assertBoostedSlotInTx, BoostedSlotRefusal } from "@/lib/swello/boosted-slot-guard";
import { submitReadySwelloPost, type SwelloReadyPostResult } from "@/lib/swello/ready-post";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";

import { resolveActingUserId } from "@/lib/community";
import {
  scopeRowAdmission,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  isPostingPaused,
  POSTING_PAUSED_STATUS,
  postingPausedResponseBody,
} from "@/lib/posting/maintenance";
import { canCreatePost, EFFECTIVE_PLAN_SELECT, type EffectivePlanUser } from "@/lib/plan";
import {
  unpaidTrialOverAt,
  boostedBeyondTrialReason,
  BOOSTED_BEYOND_TRIAL_CODE,
} from "@/lib/trial-gate";
import { checkRateLimit } from "@/lib/rate-limit";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import { toNumOrNull } from "@/lib/money";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { TERMINAL_PHASES } from "@/lib/planner/creative-phase";
import { comparePlannerWireOrder } from "@/lib/planner/wire-order";
import { PLANNER_ROW_CAP, PLANNER_HIDDEN_HEADER } from "@/lib/planner/window";
import { postNeedsApproval } from "@/lib/approval/gate";
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";
import { notifyApprovalRequest } from "@/lib/messaging";
import {
  isCreatorScopedCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  buildReviewLinkSurface,
  REVIEW_LINK_RAW_COLUMNS,
} from "@/lib/review-link/surface";
import { formatHandle } from "@/lib/platform-display";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { effectiveCreatorPlan } from "@/lib/plan-entitlement";
import { requireLinkedAccountCampaign } from "@/lib/posts/require-linked-account-campaign";
import { CAMPAIGN_FULFILMENT, boostedDealUncoveredBody } from "@/lib/plan/boosted-campaigns";
import { loadBoostedDealCoverage } from "@/lib/plan/boosted-coverage";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { railMismatchRefusal } from "@/lib/connected-account/rail-mismatch";
import { isScheduleCreditsRefusedError } from "@/lib/scheduling/hooks";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import {
  enqueueScheduledPublish,
  ExternalSheetHandoffError,
} from "@/lib/scheduling/enqueue";
import {
  MANAGED_FULFILMENT_SELECT,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";
import {
  batchOperationKey,
  beginBatchOperation,
  claimBatchOperation,
  readBatchOperation,
  releaseBatchOperation,
} from "@/lib/idempotency/batch-operations";
import {
  findBatchOperation,
  isDuplicateBatchOperation,
  recordBatchOperation,
} from "@/lib/idempotency/batch-operation-record";

const createSchema = z.object({
  /**
   * ⛳ THE BULK CALLER'S LOGICAL OPERATION ID (2026-08, Codex HIGH).
   *
   * `runBatchPost` calls this route once per video and used to have no way to
   * say "this is the SAME video I already asked you to schedule". A response
   * lost after the insert committed was reported as retryable, and the retry
   * created a second `ScheduledPost` — with a second `PREMIUM_POST` debit,
   * because `scheduledPostChargeKey` is derived from the NEW row's id.
   *
   * Together with `batchItemRef` this identifies the operation independently of
   * anything the server minted, so a replay can be answered with the ORIGINAL
   * post. Both are OPTIONAL: every single-post caller omits them and behaves
   * exactly as before.
   *
   * Length-capped because they are opaque client strings used as a store key.
   */
  batchRunId: z.string().min(1).max(64).optional(),
  /** The batch item's stable `ref`. Meaningless without `batchRunId`. */
  batchItemRef: z.string().min(1).max(128).optional(),
  videoId: z.string().min(1),
  // Caption is optional — a post may be published with no caption at all
  // (empty string allowed). Only the length ceiling is enforced beyond the
  // system-owned prefix below.
  //
  // ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX HERE TOO (2026-08-14 — MONEY).
  // `PATCH /api/posts/[id]` already 400s any request that introduces this
  // prefix (route.ts, "the two sources cannot diverge") — it is what freezes
  // a tutorial row (`isExistingTutorialPost`) against real publishing/charging
  // and what `POST /api/tutorial/cleanup` reads to find legacy demo data to
  // delete. This door had zero tutorial awareness: a creator could POST a
  // brand-new premium, boosted-campaign post captioned "[Tutorial] …", get
  // charged normally at creation (nothing in `recordScheduledPostsCreated`
  // reads the description), and the row would then be frozen by PATCH's guard
  // and deleted outright by cleanup — charged, then deleted, no refund. Same
  // rule as PATCH, same message, so the prefix is system-owned at every door.
  description: z.string().max(2200).refine(
    (val) => !val.startsWith("[Tutorial] "),
    { message: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  script: z.string().max(5000).optional(),
  scheduledAt: z.string().datetime(), // ISO 8601
  accountIds: z.array(z.string()).min(1, "Select at least one account"),
  campaignId: z.string().optional(),
  hashtags: z.string().max(2200).optional().refine(
    (val) => !val || countHashtags(val) <= MAX_HASHTAGS,
    { message: "Maximum 5 hashtags allowed" }
  ),
  firstComment: z.string().max(2200).optional(),
  // TOMBSTONE (2026-08-08): `recordWarmup` (record the bot's warmup session)
  // and `runWarmup` (per-post opt-out of pre/post warmup) were accepted here.
  // Both were dead — the composer hard-coded them to `false` — and both went
  // with the in-app warmup product. UNKNOWN KEYS ARE IGNORED by this schema, so
  // an old client that still posts them gets a 201, not a 400.
  /**
   * ⛳ THE FULFILMENT RAIL (owner, 2026-08-08). `false`/absent = the API rail
   * (Post-for-Me): free on every plan, bounded only by
   * `PLAN_LIMITS[plan].postsPerDay`. `true` = the PREMIUM rail: the partner
   * warms the connected accounts up and posts by hand, for 0.5 credits per platform.
   *
   * ⚠️ DEFAULTS TO FALSE, AND THAT DEFAULT IS THE PRODUCT. The owner: *"I keep
   * the normal api posting for all plans … then have OPTION to do the higher
   * quality posting with warmup"*. Every existing client omits the field and
   * therefore keeps posting free, which is exactly right.
   *
   * ⚠️ NOT A GRANT OF ANYTHING. An opt-in from a tier that cannot reach the
   * partner (LITE/FREE/ADMIN), or on a service where the handoff Sheet is
   * unconfigured, is silently DOWNGRADED to the API rail and not charged —
   * `resolvePublishRouting` (lib/plan/publish-routing.ts) is the one place that
   * decides, and both the destination and the charge read it.
   *
   * ⛳ THE CREATOR'S PER-POST RAIL CHOICE. THREE-STATE, AND OMITTING IT IS A
   * REAL VALUE (owner 2026-08-29: *"for boosted camapigns they should be able
   * to post normally with api or boosted, with boosted posting being defualt
   * on toggle"*).
   *
   * ⚠️ `.optional()`, NEVER `.default(false)` — that default was correct only
   * while the column was a pure stamp of `Campaign.fulfilment` and this field
   * was ignored. Now that an explicit `false` exits the rail, a zod default of
   * `false` would make EVERY existing client — none of which send this field —
   * silently opt every boosted post onto the free API rail and stop the
   * charge. Absent must keep meaning "follow the campaign"; `stampPremiumRail`
   * resolves it with `?? true`.
   *
   * A client `true` on a normal campaign is still refused below.
   */
  premiumRail: z.boolean().optional(),
  /**
   * Override the minimum-future-time buffer. When true, the only floor
   * is the bare minimum BullMQ needs to pick up the job (~10 seconds).
   * Set by the "Post Now" UI affordance for users who want immediate
   * publishing. Has no effect when approval is required — approval needs real
   * lead time and can't be skipped.
   */
  postNow: z.boolean().default(false),
  /**
   * Per-post CREATOR self-hold — the Auto Poster slideout's "Require approval
   * before publishing" toggle.
   *
   * `.optional()` with NO `.default(true)`, deliberately. "On by default" is a
   * property of the COMPOSER, not of this API: defaulting it true here would
   * silently start holding posts created by POST /api/posts/draft, the Drive
   * batch import, AddToPlannerSlideout, and every script — none of which has a
   * user standing by to release them.
   */
  /**
   * Per-post creator self-hold. **DEFAULTS TO `true`** (owner directive,
   * repeated): a client that says nothing gets the hold. `.default()` rather
   * than `.optional()` is the entire fix for this route — the parsed value then
   * flows unchanged into BOTH the `postNeedsApproval` call and the `create`
   * below, so the status the row is born at and the column it stores can never
   * disagree.
   *
   * ⚠️ This defaults the REQUEST, not the COLUMN. See NEW_POST_REQUIRE_APPROVAL
   * (lib/approval/gate.ts) for why a `@default` on the column would be an
   * outage. A client that genuinely wants no hold sends `false` explicitly.
   */
  creatorRequireApproval: z.boolean().default(NEW_POST_REQUIRE_APPROVAL),
  // Per-account TikTok settings keyed by connectedAccountId. Required for
  // every TIKTOK accountId in `accountIds` — validated below. No default
  // values per TikTok's content sharing guidelines; the user must select
  // them explicitly in the UI.
  tiktokSettings: z.record(z.string(), tikTokSettingsSchema).optional(),
  // Per-account YouTube settings keyed by connectedAccountId. Required for
  // every YOUTUBE accountId in `accountIds` — validated below. `madeForKids`
  // has no default: COPPA requires an explicit user choice.
  youtubeSettings: z
    .record(
      z.string(),
      youtubeCreateSettingsSchema,
    )
    .optional(),
  // Per-account Instagram settings keyed by connectedAccountId. OPTIONAL for
  // every INSTAGRAM accountId (unlike TikTok/YouTube there are no required
  // IG fields) — a missing entry simply publishes a normal reel. Native entries
  // for other platforms stay ignored; explicit Swello entries must name a
  // selected, verified Instagram account and are checked under locks.
  //   trialReel:     UI toggle — publish as an IG Trial Reel (shown only to
  //                  non-followers until it graduates).
  //   trialReelType: graduation strategy, persisted only when trialReel is
  //                  true. Matches PFM's trial_reel_type enum exactly.
  instagramSettings: z
    .record(
      z.string(),
      instagramSettingsSchema,
    )
    .optional(),
});

// ─── POST ─────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
  const { userId, error } = await requireSession();
  if (error) return error;

  // ⛔ NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // THIS DOOR SPENDS. `origin: "CREATOR_API"` is in
  // `CHARGEABLE_SCHEDULE_ORIGINS` (lib/scheduling/hooks.ts), so the row this
  // handler inserts carries a real `PREMIUM_POST` debit against the CREATOR's
  // balance, posted through `debitCreditsInTx` inside the same transaction.
  // Under act-as that money moved with nothing on the post, the ledger row or
  // any notification naming the admin — `CreditLedgerEntry` has no actor
  // column — so the creator's only record of it is a balance that went down.
  //
  // ⚠️ THE LINE IS "DOES IT COST", NOT "IS IT A WRITE". `POST
  // /api/posts/batch-plan` (plain, non-confirm) stays deliberately UNGUARDED
  // and must: its rows land targetless and unenqueued and `BATCH_PLAN` is
  // absent from `CHARGEABLE_SCHEDULE_ORIGINS`, so a support admin staging
  // files spends nothing. Same for `POST /api/posts/draft`. That route's own
  // docblock states the rule this follows: staging is a visible thing the
  // admin just typed; spending is the creator's assent, and an admin cannot
  // manufacture it.
  //
  // PATCH /api/posts/[id] carries the same guard for the same reason — it is
  // where a free BATCH_PLAN/draft row's DEFERRED charge falls due, so guarding
  // only this door would leave "create free, then promote" as the bypass.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const rl = await checkRateLimit(`posts:${userId}`, { maxRequests: 30, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests. Please slow down." }, { status: 429 });
  }

  const body = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { videoId, description, script, scheduledAt, accountIds, campaignId, hashtags, firstComment, postNow, creatorRequireApproval, premiumRail, batchRunId, batchItemRef } = parsed.data;

  // ═══ REPLAY OF A BATCH ITEM THAT ALREADY COMMITTED ════════════════════════
  // Answered BEFORE any gate, any read and any write, so a retry of an item
  // whose first attempt committed can never reach the insert — and therefore
  // can never reach the debit. It is deliberately AFTER the rate limit: a 429
  // is a pre-commit refusal and must stay freely retryable.
  //
  // ⚠️ THE KEY IS ONLY CLAIMED BY A COMMITTED CREATE (below), so a 402/403/404
  // /409 leaves nothing behind and the creator can fix the cause and retry.
  const batchOpKey =
    batchRunId && batchItemRef
      ? batchOperationKey("batch-post", userId!, batchRunId, batchItemRef)
      : null;
  /** The SAME identity, for the durable Postgres record. */
  const batchOpId = batchOpKey
    ? ({
        flow: "batch-post" as const,
        userId: userId!,
        batchRunId,
        ref: batchItemRef!,
      })
    : null;
  if (batchOpKey && batchOpId) {
    // Redis first (cheap, and the common case), then Postgres. The DB read is
    // what answers a retry whose 15-minute lease already expired — the residual
    // window lib/idempotency/batch-operations.ts documents and could not close.
    const prior =
      (await readBatchOperation(batchOpKey)) ??
      (await findBatchOperation(batchOpId));
    if (prior) {
      // 200, not 201: nothing was created by THIS request. The body carries the
      // original id, which is all `runBatchPost` reads — so the item reports as
      // `planned` against the post that already exists.
      return NextResponse.json(
        { id: prior.postId, idempotentReplay: true },
        { status: 200 },
      );
    }
  }
  // `let` so Post Now can override it to "as soon as possible" below (the UI's
  // time picker is minute-granular, so without this Post Now waits for the next
  // whole-minute slot instead of publishing immediately).
  let scheduledDate = new Date(scheduledAt);

  // Sanity: must be in the future at all (more nuanced buffer check happens
  // after campaign lookup, since approval requirements affect it). Post Now is
  // exempt — its time is overridden to now + the minimal buffer below, so the
  // client may legitimately send the current minute.
  if (!postNow && scheduledDate.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "Schedule time must be in the future" },
      { status: 400 }
    );
  }

  // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
  // lib/posts/require-linked-account-campaign.ts. AFTER the batch-replay
  // short-circuit above (a retry of an already-committed item must still
  // return that item, never a fresh refusal) and BEFORE any other create
  // precondition, same tier as the plan check right below.
  const linkedAccountRefusal = await requireLinkedAccountCampaign(userId!);
  if (linkedAccountRefusal) return linkedAccountRefusal;

  // Check plan limits
  const planCheck = await canCreatePost(userId!);
  if (!planCheck.allowed) {
    return NextResponse.json({ error: planCheck.reason, upgradeRequired: true }, { status: 403 });
  }

  const planUser = await prisma.user.findUnique({
    where: { id: userId! },
    // Both the effective PLAN (credit/limit checks) and roster MEMBERSHIP (the
    // VA-grid snap) are read off this row — two different questions since spec
    // Q17; see lib/va/managed-creator.ts.
    select: { ...EFFECTIVE_PLAN_SELECT, ...MANAGED_FULFILMENT_SELECT, adminRole: true } as const,
  });

  /**
   * ⛳ THE ROUTING DECISION, RESOLVED ONCE FOR THIS REQUEST.
   *
   * Read from ONE snapshot and then threaded — never re-derived — through the
   * creation charge, the promotion seam's charge, the destination choice and
   * the compensation refund. It is the `plan` field of every `ScheduleIntent`
   * this handler builds.
   *
   * ⚠️ THREE INDEPENDENT READS USED TO ANSWER THE SAME QUESTION HERE, and with
   * stable inputs they always agreed — which is exactly why the bug was silent.
   * A plan or trial transition landing mid-request split them:
   *
   *   · creation charged on this snapshot's PRO/MAX and debited credits, then
   *     `resolvePublishDestination` reloaded a lapsed FREE and sent the post to
   *     the free API queue — paid for, not delivered, NOT REFUNDED;
   *   · or the charge seam saw an ineligible plan and skipped the debit while a
   *     later read saw an eligible one, putting the post on the paid partner
   *     rail UNBILLED;
   *   · or a downstream failure after charging left the refund re-reading a
   *     downgraded plan and DECLINING TO REFUND.
   *
   * `null` means "no User row" and is deliberately the same sentinel both
   * consumers already use (`intent.plan ?? loadEffectivePlan(…)` in
   * lib/scheduling/hooks.ts): it falls back to a fail-CLOSED database read
   * rather than silently skipping a charge.
   */
  const requestEffectivePlan = planUser ? effectiveCreatorPlan(planUser) : null;

  // Verify the video belongs to the user
  const video = await prisma.video.findFirst({
    where: { id: videoId, userId: userId! },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  // Verify all account IDs belong to the user AND are still connected.
  // GET /api/accounts filters `disconnectedAt: null`, so without this filter
  // the planner and the create-check disagree: a post could be scheduled to
  // an account disconnected in another tab, then silently CANCELLED by the
  // worker with the user none the wiser (scenarios P0-4).
  const accounts = await prisma.connectedAccount.findMany({
    where: { id: { in: accountIds }, userId: userId!, disconnectedAt: null },
  });
  if (accounts.length !== accountIds.length) {
    const foundIds = new Set(accounts.map((a) => a.id));
    const missingIds = accountIds.filter((id) => !foundIds.has(id));
    console.warn(`[posts] Missing/disconnected account IDs: ${missingIds.join(", ")}`);
    return NextResponse.json(
      { error: `${missingIds.length} account(s) are no longer connected. They may have been disconnected. Please re-select your accounts.` },
      { status: 404 }
    );
  }

  // If campaignId provided, verify it belongs to the user AND is not archived.
  // Archived campaigns are read-only — they cannot accept new posts. Excluding
  // archivedAt here means a post can never be scheduled into a soft-archived
  // (downgrade-dropped) campaign, even if the client still references its id.
  // Widen the select to load the brand fields + approval config the Auto
  // Feedback gate needs (brand.orgType is REQUIRED — isBrandSponsoredCampaign
  // fails closed without it, so omitting it would silently route every post to
  // SCHEDULED).
  let postCampaign: {
    id: string;
    userId: string;
    brandId: string | null;
    name: string;
    requireApproval: boolean;
    approvalMode: string;
    brand: { orgType: string } | null;
    fulfilment: string;
  } | null = null;
  if (campaignId) {
    postCampaign = await prisma.campaign.findFirst({
      where: { id: campaignId, ...plannableCampaignWhere(userId!) },
      select: {
        id: true,
        // userId is loaded so the org-root guard below can compare it to
        // brandId (dual-account F1). Not exposed on the wire.
        userId: true,
        brandId: true,
        name: true,
        requireApproval: true,
        approvalMode: true,
        brand: { select: { orgType: true } },
        // ⛳ THE BOOSTED-CAMPAIGN GATE (owner, 2026-08-12) — see the refusal
        // right below.
        fulfilment: true,
      },
    });
    // Dual-account F1: an `isCreatorEnabled` brand owner's session userId IS the
    // brand id, so the `userId` match above ALSO matches the org's ROOT program
    // campaign (userId === brandId). A creator post must NEVER be scheduled into
    // it — once published it would mint a pay-cycle entry with creatorId ===
    // brandId (the org paying its own owner). Reject with the SAME 404 the
    // not-found/archived branch returns, so the org-root row is indistinguishable
    // from a non-existent one (no enumeration signal).
    if (!postCampaign || !isCreatorScopedCampaign(postCampaign)) {
      return NextResponse.json(
        { error: "UGC Deal not found or is archived" },
        { status: 404 },
      );
    }
  }

  // ⛳ THE BOOSTED-CAMPAIGN GATE (owner, 2026-08-12, verbatim): "premium posts
  // are boosted posts from boosted campaigns enabled, if it's a normal
  // campaign it shouldnt allow the premium boosted posting only the api
  // posting". EXPLICIT REFUSAL, not the silent downgrade
  // `resolvePublishRouting` performs internally — this is the fresh, creator-
  // facing request `resolvePublishRouting`'s own docblock says must reject
  // rather than downgrade, so a customer never believes they bought warmup
  // and did not. No campaign at all ⇒ nothing backs a boost either.
  const postCampaignBoosted = postCampaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
  // ⛳ THE CAMPAIGN GATES, THE CREATOR CHOOSES (owner 2026-08-29). This line
  // read `= postCampaignBoosted` from 2026-08-15 to 2026-08-29, with the
  // comment "the request body's per-post toggle does not decide the column —
  // the campaign does". The owner reversed that half: a boosted deal now
  // carries both rails. The campaign still GATES (a NORMAL deal can never be
  // stamped true), and an ABSENT choice still follows the campaign, so nothing
  // that does not send the field changes behaviour. Shared with the Drive
  // worker so the two paths cannot disagree — see `stampPremiumRail`.
  const stampedPremiumRail = stampPremiumRail(postCampaignBoosted, premiumRail);
  if (premiumRail && !postCampaignBoosted) {
    return NextResponse.json(
      {
        error:
          "Boosted posting is only on boosted UGC deals. Boost this UGC deal, or " +
          "turn off Boosted posting to post the normal way.",
        code: "PREMIUM_REQUIRES_BOOSTED_CAMPAIGN",
      },
      { status: 400 },
    );
  }

  // ⛳ THE PLAN MUST STILL COVER BOOSTED POSTING ON THIS DEAL (owner,
  // 2026-10-19: *"naw it'll just be there but u cant post more vids unless u
  // switch it back to normal campaign"*). Refused BEFORE any write, with both
  // ways out. Without this the row was SAVED and the Swello send refused it
  // afterwards, leaving a stuck post the creator had to clean up.
  if (stampedPremiumRail && postCampaign) {
    const coverage = await loadBoostedDealCoverage(postCampaign.id);
    if (!coverage.covered) {
      return NextResponse.json(boostedDealUncoveredBody(postCampaign.id, coverage.reason), { status: 403 });
    }
  }

  // Snapchat posts only through Boosted posting (D1); never on the normal rail.
  if (!stampedPremiumRail && accounts.some((a) => a.platform === "SNAPCHAT")) {
    return NextResponse.json(
      { error: "Snapchat posts only through Boosted posting. Remove the Snapchat account, or post this with Boosted posting.", code: "SNAPCHAT_BOOSTED_ONLY" },
      { status: 400 },
    );
  }
  // Billable Boosted targets (every platform, Snapchat included): this is the unit
  // count both charge seams below price against.
  const billableTargetCount = billableBoostedTargetCount(accounts.map((a) => a.platform));

  // ⛳ THE TARGETS MUST BE ON THE STAMPED RAIL — see
  // lib/connected-account/rail-mismatch.ts for why. `accounts` above is
  // resolved by OWNERSHIP ONLY, so without this a boosted-stamped post could
  // carry the creator's own API accounts (and a normal one the partner's
  // handles). Asked of Postgres with `sameRailWhere` — the ONE predicate — so
  // the token itself is never projected into this handler.
  const onRailIds = new Set(
    (
      await prisma.connectedAccount.findMany({
        where: {
          id: { in: accountIds },
          userId: userId!,
          ...sameRailWhere(!stampedPremiumRail),
        },
        select: { id: true },
      })
    ).map((a) => a.id),
  );
  if (onRailIds.size !== accountIds.length) {
    // MIXED refuses whole — silently dropping the off-rail half would publish
    // to fewer places than the creator chose.
    return NextResponse.json(
      railMismatchRefusal(
        stampedPremiumRail,
        accounts.filter((a) => !onRailIds.has(a.id)),
      ),
      { status: 400 },
    );
  }

  // Approval gate. TWO ways a post is HELD at PENDING_APPROVAL instead of
  // SCHEDULED (it does NOT publish until released):
  //   1. BRAND — a brand-managed campaign whose brand force-enabled approval.
  //      Brand-managed ONLY (isBrandSponsoredCampaign); the creator can't opt
  //      out and the flag below is not even consulted.
  //   2. CREATOR — this post carries an explicit `creatorRequireApproval:true`
  //      from the composer AND no brand owns the campaign.
  // The value is request input; there is no row to select it from yet.
  // Fails closed (see lib/approval/gate.ts).
  const needsApproval = postNeedsApproval(postCampaign, {
    creatorRequireApproval,
  });
  // R2: held posts start at PENDING_APPROVAL; everything else starts SCHEDULED.
  const initialStatus = needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

  // Buffer logic — needs 5 min only when something has to happen BEFORE the
  // scheduled time:
  //   - Approval: a held post that's later approved publishes via a 5-min
  //     buffer, so reserve the lead time up front and ignore postNow.
  // Otherwise 30 sec is enough for BullMQ to pick up the publish job.
  const needsLeadTime = needsApproval;
  // postNow opts into the absolute minimum buffer (10 sec) — barely
  // enough for BullMQ to pick up the job. Only honored when there's
  // no lead-time requirement, since approval needs real lead time and can't
  // be skipped. The UI should disable the Post Now checkbox in that case.
  //
  // ⚠️ BOOSTED OVERRIDES ALL THREE (owner, 2026-08-31): a boosted post is
  // posted BY HAND by a partner off the Google Sheet, so it needs 3 hours of
  // lead time and "Post Now" is not a thing that can be honoured on that rail.
  // The ladder itself now lives in `lib/scheduling/lead-time.ts` so this route,
  // PATCH /api/posts/[id], the batch door and the two compose surfaces all read
  // ONE constant. Do not re-inline it here.
  const lead = scheduleLeadTime({
    boosted: stampedPremiumRail,
    needsApproval: needsLeadTime,
    postNow,
  });
  const minBufferMs = lead.ms;
  // Post Now = publish as soon as BullMQ can pick the job up. The time picker is
  // minute-granular, so the UI rounds "now" up to the next whole minute (up to
  // ~60s away) — overriding to now + the minimal buffer makes it genuinely
  // immediate. Only when no lead time is required (approval can't be
  // skipped). This also means the early "must be in the future" sanity check
  // never blocks Post Now even if the client sends the current minute.
  // ⚠️ NOT on the boosted rail — there `minBufferMs` is 3 hours, and silently
  // rewriting the creator's time three hours forward is exactly the "silently
  // rewrite it" behaviour the ruling forbids. Boosted falls through to the
  // refusal below, which NAMES the earliest time it would accept.
  if (postNow && !needsLeadTime && !stampedPremiumRail) {
    scheduledDate = new Date(Date.now() + minBufferMs);
  }

  if (scheduledDate.getTime() - Date.now() < minBufferMs) {
    const nowMs = Date.now();
    return NextResponse.json(
      {
        error: leadTimeRefusal(lead, nowMs),
        // A HELD Boosted post needs 4 hours (lead-time.ts HELD_BOOSTED_MIN_LEAD_MS):
        // refused here, before anything is sent to the posting partner or charged.
        code: lead.heldBoosted ? BOOSTED_HELD_MIN_LEAD_CODE : stampedPremiumRail ? "BOOSTED_MIN_LEAD_TIME" : undefined,
        // The instant, so a browser can re-say it in the creator's own zone.
        earliestAt: new Date(earliestScheduleMs(lead, nowMs)).toISOString(),
      },
      { status: 400 }
    );
  }

  // ═══ ⛳ BOOSTED MAY NOT BE BOOKED PAST THE TRIAL (owner, 2026-09-06) ══════
  //
  // Verbatim: *"for boosted posting it should know if a person is scheudlign a
  // post outside of their trial period and prevent them from doing that"*.
  //
  // ⛔ THE RULING IS SCOPED TO BOOSTED AND SO IS THIS GATE. A trialing creator
  // may still PLAN ordinary API posts as far ahead as they like — refusing
  // those would break the planner for every trial account, and the owner did
  // not ask for it. An ordinary post booked past the trial is handled at the
  // OTHER end by the same rule: the worker pauses it instead of publishing
  // (lib/posts/trial-hold.ts). Boosted is refused at the door instead because
  // it is the rail that spends the partner's money and the creator's credits.
  //
  // ⛳ IT SITS DIRECTLY AFTER THE LEAD-TIME REFUSAL AND BEFORE EVERY WRITE.
  // `scheduledDate` is FINAL here — the Post Now override ~15 lines up has
  // already run — so this judges the instant that would actually be stored, not
  // the one the client sent. Nothing below has been created or charged yet.
  //
  // ⛳ AND IT COSTS NO QUERY: `planUser` is the EFFECTIVE_PLAN_SELECT row read
  // once at the top of this handler, which already carries all four columns
  // `unpaidTrialOverAt` reads.
  //
  // A creator with NO trial (a subscriber, an ADMIN, a team seat) short-
  // circuits FALSE on the predicate's own first lines and never reaches this.
  if (
    stampedPremiumRail &&
    planUser &&
    planUser.adminRole !== "ADMIN" &&
    unpaidTrialOverAt(planUser, scheduledDate)
  ) {
    return NextResponse.json(
      {
        error: boostedBeyondTrialReason(),
        code: BOOSTED_BEYOND_TRIAL_CODE,
        upgradeRequired: true,
        // The instant, so the browser can say the date in the creator's own
        // zone — see `boostedBeyondTrialReason`'s note on why we name none.
        trialEndsAt: planUser.trialEndsAt?.toISOString(),
      },
      { status: 403 },
    );
  }

  // TikTok compliance: every TIKTOK target must have user-selected
  // privacy/interaction/disclosure settings. The UI fetches creator_info,
  // requires the user to select privacy + opt-in to comment/duet/stitch
  // individually, then sends the per-account settings here.
  const tiktokAccounts = accounts.filter((a) => a.platform === "TIKTOK");
  const tiktokSettingsMap = parsed.data.tiktokSettings ?? {};
  const swelloDefaultsIds = swelloTikTokDefaultsAccountIds(tiktokSettingsMap, accounts.filter(a => a.platform === "TIKTOK").map(a => a.id));
  for (const a of tiktokAccounts) {
    const s = tiktokSettingsMap[a.id];
    if (!s) {
      return NextResponse.json(
        {
          error: `TikTok account ${formatHandle(a.username)} requires privacy + interaction settings. Please review the TikTok section in the planner.`,
        },
        { status: 400 },
      );
    }
    if (usesSwelloTikTokDefaults(s)) continue;
    if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
      return NextResponse.json(
        {
          error: `TikTok ${formatHandle(a.username)}: branded content cannot use the private (Only Me) privacy level. Choose a public privacy level or turn off branded content.`,
        },
        { status: 400 },
      );
    }
    // Point 3: if disclosure toggle is on, at least one sub-checkbox is
    // required. Mirrors the UI's disabled-publish-button rule on the server
    // so a crafted request can't bypass.
    if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
      return NextResponse.json(
        {
          error: `TikTok ${formatHandle(a.username)}: indicate whether your content promotes yourself ("Your brand"), a third party ("Branded content"), or both before posting.`,
        },
        { status: 400 },
      );
    }
  }

  // YouTube compliance: every YOUTUBE target must have per-account
  // settings (title + privacy + category + an explicit made-for-kids
  // choice). madeForKids has no default — COPPA requires the user to
  // pick. The UI sends the per-account settings keyed by accountId.
  // Instagram settings need NO required-per-account validation loop (unlike
  // TikTok/YouTube above): every field is optional and absence = a normal
  // reel, so there is nothing that can be "missing" for an IG target.
  const instagramSettingsMap = parsed.data.instagramSettings ?? {};
  const swelloInstagramIds = swelloInstagramAccountIds(instagramSettingsMap, accounts.filter(a => a.platform === "INSTAGRAM").map(a => a.id));

  const youtubeAccounts = accounts.filter((a) => a.platform === "YOUTUBE");
  const youtubeSettingsMap = parsed.data.youtubeSettings ?? {};
  const swelloYouTubeDefaultsIds = swelloYouTubeDefaultsAccountIds(youtubeSettingsMap, youtubeAccounts.map(a => a.id));
  for (const a of youtubeAccounts) {
    const s = youtubeSettingsMap[a.id];
    if (!s) {
      return NextResponse.json(
        {
          error: `YouTube account ${a.username} requires a title, visibility, category, and a made-for-kids choice. Please review the YouTube section in the planner.`,
        },
        { status: 400 },
      );
    }
  }

  // initialStatus was decided by the Auto Feedback gate above (PENDING_APPROVAL
  // when held for brand approval, else SCHEDULED). The SAME status is written to
  // the parent post AND every PostTarget so the worker's per-target claim never
  // publishes a held target.

  const buildCreateData = (
    scheduledAt: Date,
  ): Prisma.ScheduledPostUncheckedCreateInput => ({
      userId: userId!,
      videoId,
      description,
      ...(script ? { script } : {}),
      scheduledAt,
      // ⛳ STAMP THE RAIL FROM THE CAMPAIGN (worker shape, no folder).
      // The 3-hour freeze reads this column, not live fulfilment.
      premiumRail: stampedPremiumRail,
      status: initialStatus,
      // Explicit sortOrder so new posts never inherit the 0 sentinel
      // from the column default — see lib/planner/sort-order.ts. New
      // rows always land at the top of their section, matching the
      // /api/posts/draft endpoint's behaviour.
      sortOrder: INITIAL_TOP_SORT_ORDER,
      ...(hashtags ? { hashtags } : {}),
      ...(firstComment ? { firstComment } : {}),
      ...(campaignId ? { campaignId } : {}),
      // Per-post creator self-hold. Persisted so a later re-queue (a rejected
      // post sent back to SCHEDULED, a campaign move) re-derives the SAME hold
      // decision from the row instead of silently un-holding it.
      //
      // ALWAYS written now — the schema above defaults an absent field to
      // `NEW_POST_REQUIRE_APPROVAL`, so there is no longer an "omitted" case to
      // guard and a new row never lands on NULL. Pre-existing NULL rows are not
      // touched by this route and keep behaving exactly as they do today.
      creatorRequireApproval,
      targets: {
        create: accounts.map((a) => {
          const tiktok =
            a.platform === "TIKTOK" ? tiktokSettingsMap[a.id] : null;
          const youtube =
            a.platform === "YOUTUBE" ? youtubeSettingsMap[a.id] : null;
          // Platform-specific native or explicit Swello settings. Swello means
          // a standard Reel with a separately recorded Facebook choice.
          const instagram =
            a.platform === "INSTAGRAM" ? instagramSettingsMap[a.id] : null;
          return {
            connectedAccountId: a.id,
            status: initialStatus,
            ...(tiktok
              ? tikTokTargetFields(tiktok)
              : {}),
            ...(youtube
              ? youtubeTargetFields(youtube, { caption: description, videoName: video.filename })
              : {}),
            ...(instagram ? instagramTargetFields(instagram, { boosted: stampedPremiumRail }) : {}),
          };
        }),
      },
  });
  const createInclude = {
    targets: true,
    campaign: true,
    user: { select: { name: true, email: true } },
  } as const;
  // Row creation goes through the shared scheduling layer
  // (lib/scheduling/create.ts) — the one chokepoint every ScheduledPost
  // creator now shares. The payload, the client (`prisma` or the managed-snap
  // `tx`) and the `include` are all unchanged, so the row written and the
  // shape returned are identical to before.
  //
  // On the managed path this runs INSIDE createManagedUltraPost's
  // advisory-locked snap transaction.
  //
  // ⚠️ `db` IS PASSED AS `intent.tx` — that is what makes the 1-credit POST
  // charge (owner spec Q1/Q3) commit with the row instead of beside it. The
  // charge is posted by lib/scheduling/hooks.ts through `debitCreditsInTx`, so
  // an insufficient balance throws and the insert unwinds with it: there is no
  // half-created post to reconcile and no unbilled post to find later.
  // `plan` is the EFFECTIVE plan, never the stored column — a lapsed trial
  // still STORES `MAX` (see lib/plan.ts:150), and metering those users would
  // charge people the product treats as FREE.
  // ⛳ SWELLO'S POSTING WINDOW AND SPACING (incident 2026-10-04). Read before
  // the transaction (network), enforced inside it under BOOSTED_SLOT_LOCK.
  const boostedLimits = stampedPremiumRail ? await getBoostedLimits() : null;
  const createScheduledPost = (
    db: typeof prisma | Prisma.TransactionClient,
    scheduledAt: Date,
  ) =>
    createScheduledPostRow(
      {
        origin: "CREATOR_API",
        userId: userId!,
        campaignId: campaignId ?? null,
        hasVideo: true,
        hasTargets: accounts.length > 0,
        // ⛳ PER-PLATFORM PRICING (2026-08-12): PREMIUM_POST now costs 1 credit
        // PER PLATFORM TARGET, not a flat charge — see lib/credits/rates.ts v3
        // and ScheduleIntent.targetCount's docblock. `accounts` is exactly the
        // set of PostTarget rows this create writes (see `targets: { create:
        // accounts.map(...) }` above), so its length IS the unit count.
        targetCount: billableTargetCount,
        willPublish: !needsApproval,
        // The rail decides the CHARGE as well as the destination — one
        // predicate, `resolvePublishRouting`, read by both. Passing it here is
        // what makes an opted-in post cost `accounts.length` credits and an
        // API-rail post cost nothing.
        premiumRail: stampedPremiumRail,
        // ⛳ THE CAMPAIGN GATE, RESOLVED ONCE, ABOVE. Threaded so the charge
        // (recordScheduledPostsCreated) and the destination
        // (resolvePublishDestination, via enqueueScheduledPublish below) read
        // the identical answer this request's own 400 refusal already used —
        // never a second, independently-timed read.
        campaignBoosted: postCampaignBoosted,
        tx: db,
        plan: requestEffectivePlan,
      },
      async () => {
        if (boostedLimits) {
          await assertBoostedSlotInTx(db as Prisma.TransactionClient, { connectedAccountIds: accountIds, scheduledAt, limits: boostedLimits });
        }
        await lockSwelloTikTokDefaultsInTx(db, { userId: userId!, campaignId: campaignId ?? null, premiumRail: stampedPremiumRail, accountIds: swelloDefaultsIds });
        await lockSwelloYouTubeDefaultsInTx(db, { userId: userId!, campaignId: campaignId ?? null, premiumRail: stampedPremiumRail, accountIds: swelloYouTubeDefaultsIds });
        await lockSwelloInstagramInTx(db, { userId: userId!, campaignId: campaignId ?? null, premiumRail: stampedPremiumRail, accountIds: swelloInstagramIds, settings: instagramSettingsMap });
        const created = await db.scheduledPost.create({
          data: buildCreateData(scheduledAt),
          include: createInclude,
        });
        // ⛳ THE DURABLE IDENTITY, IN THE SAME TRANSACTION AS THE ROW AND ITS
        // DEBIT. A duplicate raises P2002 here and unwinds BOTH — Postgres
        // refuses the second post, rather than a code path remembering to. This
        // is what closes the window the Redis lease could not: a process that
        // died after committing and before claiming leaves this row behind, so
        // the retry finds it however long it takes.
        if (batchOpId) {
          await recordBatchOperation(db, batchOpId, { postId: created.id });
        }
        return created;
      },
    );

  // ⛳ TAKE THE OPERATION KEY, IMMEDIATELY BEFORE THE FIRST WRITE.
  //
  // Not at the top of the handler: every refusal above this line (a 400 on the
  // schedule time, a 403 plan cap, a 404 account, a 409) is a pre-commit refusal
  // and must leave the key free so the creator can fix the cause and retry. Not
  // after the commit either — that was the defect. `SET NX` is what makes two
  // CONCURRENT submits of the same `(batchRunId, ref)` resolve to ONE row; the
  // replay read at the top of the handler cannot, because both attempts pass it.
  const opClaim = batchOpKey ? await beginBatchOperation(batchOpKey) : null;
  if (opClaim?.state === "replay") {
    return NextResponse.json(
      { id: opClaim.result.postId, idempotentReplay: true },
      { status: 200 },
    );
  }
  if (opClaim?.state === "in-flight") {
    // Another attempt is mid-write and may already have committed. 409 rather
    // than a fabricated success: there is no id to hand back, and retrying is
    // safe — it resolves to the replay above once the other attempt finishes.
    return NextResponse.json(
      {
        error: "This post is already being created. Give it a moment, then retry.",
        reason: "in-flight",
      },
      { status: 409 },
    );
  }
  const opToken = opClaim?.state === "claimed" ? opClaim.token : null;
  /** Give the key back — ONLY on a path that proves nothing was committed. */
  const releaseOpKey = async () => {
    if (batchOpKey && opToken) await releaseBatchOperation(batchOpKey, opToken);
  };

  let post: Awaited<ReturnType<typeof createScheduledPost>>;
  try {
    // ⚠️ WRAPPED IN A TRANSACTION *ONLY* SO THE DEBIT AND THE DURABLE CLAIM
    // HAVE ONE TO JOIN. The insert itself is a single statement with a nested
    // `targets.create`, which Postgres already runs atomically — this adds no
    // atomicity to the row. What it adds is a handle: `intent.tx` is what lets
    // lib/scheduling/hooks.ts post the charge through `debitCreditsInTx` in the
    // SAME transaction, and it is what makes the `BatchOperation` P2002 unwind
    // the post instead of leaving an orphan row behind.
    //
    // Explicit non-default timings (CREDIT_TX_OPTIONS) because this transaction
    // takes the per-account advisory lock and can genuinely queue behind another
    // writer on the same balance; Prisma's 2s/5s defaults are not sized for that.
    post = await prisma.$transaction(
      (tx) => createScheduledPost(tx, scheduledDate),
      CREDIT_TX_OPTIONS,
    );
  } catch (err) {
    // ── THE DURABLE CONSTRAINT FIRED: THIS ITEM ALREADY COMMITTED ─────────
    // Checked FIRST, because it is the one throw that proves the opposite of a
    // failure. The unique index on (userId, flow, batchRunId, ref) rejected the
    // insert, so the whole transaction — post AND debit — rolled back and the
    // ORIGINAL post is still there. Answer with it, exactly as the replay above
    // would have if the Redis lease had survived.
    //
    // ⛔ AND DO NOT RELEASE THE KEY HERE. A row exists; handing the lease back
    // would invite a retry that races this same constraint again.
    if (batchOpId && isDuplicateBatchOperation(err)) {
      const prior = await findBatchOperation(batchOpId);
      if (prior) {
        return NextResponse.json(
          { id: prior.postId, idempotentReplay: true },
          { status: 200 },
        );
      }
      // The index fired but the row is unreadable — do not fabricate a success.
      // 409 keeps it retryable, and the retry resolves to the replay above.
      return NextResponse.json(
        {
          error: "This post was already created. Refresh, then retry if it is missing.",
          reason: "in-flight",
        },
        { status: 409 },
      );
    }
    // Swello would refuse or question this slot. Nothing committed.
    if (err instanceof BoostedSlotRefusal) {
      await releaseOpKey();
      return NextResponse.json(err.body(), { status: err.status });
    }
    // A credit refusal is an ORDINARY, EXPECTED outcome, not a server fault, so
    // it gets 402 and the exact numbers the upsell needs. The debit and the
    // insert shared a transaction and both unwound, so this is a
    // proven-nothing-committed path and the key goes back — a creator who tops
    // up must be able to retry the same batch item.
    if (isScheduleCreditsRefusedError(err)) {
      await releaseOpKey();
      return NextResponse.json(
        {
          error: err.message,
          reason: err.reason,
          requiredCredits: err.requiredCredits,
          balanceCredits: err.balanceCredits,
          shortfallCredits: err.shortfallCredits,
          buyCreditsUrl: "/pricing",
        },
        { status: 402 },
      );
    }
    // ⛔ AND THE UNKNOWN FAILURE IS NOT RELEASED, DELIBERATELY. A throw that is
    // not the typed refusal is not proof the transaction rolled back — and a
    // wrongly-released key turns the next Retry into a second post with a second
    // debit. Holding the lease costs the creator a wait (PENDING_TTL_SECONDS),
    // which is the recoverable side of the trade.
    throw err;
  }

  // ⛳ CLAIM THE OPERATION — the row and its debit are committed, so from here
  // on a replay must be answered with THIS post rather than a second one. Done
  // immediately after the create and before any of the non-fatal tail below
  // (enqueue, review link), because every one of those can throw and the
  // creator's retry must not become a duplicate. Best-effort by construction:
  // `claimBatchOperation` never throws, it logs.
  if (batchOpKey) await claimBatchOperation(batchOpKey, { postId: post.id });

  // ⚠️ NO TRIAL-POST INCREMENT HERE (2026-08-13). `incrementPostUsage(userId!)`
  // used to sit on this line. The trial budget is now a COUNT of posts that
  // ACTUALLY PUBLISHED (lib/trial-posts.ts) — creating a post spends nothing,
  // because a post created here may never go out. `canCreatePost` above is what
  // refuses the sixth.

  // Set ONLY by the D3 branch below — a truthful, Q10-safe note that the post
  // exists but its schedule is unconfirmed. Null on every ordinary create, so
  // the response body is byte-identical to before for every non-handoff post.
  let scheduleWarning: string | null = null;
  // ⛳ B8: the boosted outcome the composer branches on, documented at the
  // response below. `swello` is the Swello submit status; `held` is true when
  // the post waits for approval (it is scheduled with Swello either way).
  let swelloOutcome: SwelloReadyPostResult["status"] | "ERROR" | null = null;
  const swelloWarning = (result: SwelloReadyPostResult | { status: "ERROR" }): string =>
    result.status === "REFUSED"
      ? result.message
      : result.status === "RECEIPT_PENDING"
      ? "Your post was saved and is awaiting publishing confirmation. Check back before its scheduled time."
      : result.status === "BLOCKED"
      // B7: the real reason, never a promise to retry a lead-time block.
      ? `Your post was saved, but it is not confirmed with the posting partner yet. ${swelloRefusalCopy(result.reason)}`
      : "Your post was saved, but its publishing schedule is not confirmed. It will not be sent through another service. Please contact support before changing or resubmitting it.";

  // Enqueue jobs after post creation — failures here shouldn't return 500
  // since the post is already saved in the database.
  try {
    // Auto Feedback: a HELD post (PENDING_APPROVAL) does NOT get a publish job
    // here — the brand's approve action mints the publishJobId + enqueues it
    // later (lib/messaging.handleApprovalDecision). Enqueuing now would let the
    // worker publish before the brand ever decided. Instead, notify the brand
    // (per-creator channel — R1) for DISCORD/SLACK modes; ON_SITE needs no send
    // (it surfaces in the on-site queue). The publish reminder is also skipped
    // for held posts (it's a pre-publish nudge; there's nothing scheduled yet).
    if (needsApproval) {
      if (postCampaign && (postCampaign.approvalMode === "DISCORD" || postCampaign.approvalMode === "SLACK")) {
        // Fire-and-forget: notify never throws, and a still-stubbed provider or
        // an unmapped channel just leaves the post decidable on-site.
        notifyApprovalRequest({
          id: post.id,
          userId: post.userId,
          description: post.description,
          scheduledAt: post.scheduledAt,
          videoId: post.videoId,
          status: post.status,
          campaign: post.campaign
            ? { id: post.campaign.id, name: post.campaign.name }
            : null,
          user: post.user,
        }).catch((err) => {
          console.error("[posts] notifyApprovalRequest failed (post still held):", err);
        });
      }
      // ⛳ SPEC §2.1 (owner, 2026-10-16): "Even without approval, it should
      // still schedule it with Swello, and then, obviously, if it's not
      // approved, don't post it." Creation selected a held Boosted post for
      // Swello (lib/scheduling/create.ts); it is scheduled there NOW, so a long
      // approval can no longer run it past the 3-hour window. Approval later
      // only flips the row. A BLOCKED submit is persisted and announced by the
      // submit itself; the pending sweep retries it.
      if (stampedPremiumRail) {
        const owner = await prisma.scheduledPost.findUnique({ where: { id: post.id }, select: { publishTransport: true } });
        if (owner?.publishTransport === "SWELLO_PENDING") {
          let held: SwelloReadyPostResult | { status: "ERROR" };
          try {
            held = await submitReadySwelloPost({ userId: userId!, scheduledPostId: post.id });
          } catch {
            held = { status: "ERROR" };
          }
          swelloOutcome = held.status;
          if (held.status !== "RECEIPT_PENDING") scheduleWarning = swelloWarning(held);
        }
      }
    } else if (isPostingPaused()) {
      // POSTING MAINTENANCE MODE. Deliberately placed AFTER the row is
      // created and BEFORE the publish job is minted: the creator keeps their
      // work (the post exists, SCHEDULED, with its targets and caption) and
      // gets a plain sentence instead of a silent no-op. `publishJobId` stays
      // null, so once POSTING_PAUSED is removed the overdue-recovery sweep
      // (lib/posts/recover-scheduled.ts) enqueues it and it publishes normally.
      return NextResponse.json(postingPausedResponseBody(), {
        status: POSTING_PAUSED_STATUS,
      });
    } else {
      // ⛳ THE DESTINATION SEAM, NOT A RAW ENQUEUE (restored in the V2 merge).
      // This block briefly minted the `publish-post` job inline again —
      // `prisma.scheduledPost.update({ publishJobId })` + `postQueue.add(...)`
      // — while the file kept importing `enqueueScheduledPublish`, describing
      // it two comments above, and catching its `ExternalSheetHandoffError`
      // below. That is defect D2 re-opened: a post spec Q4 routes to the staff
      // Sheet auto-published to the platforms anyway, and the D3 catch branch
      // was unreachable. `enqueueScheduledPublish` mints the versioned
      // publishJobId, persists it, charges once and enqueues — see
      // lib/scheduling/enqueue.ts.
      const delivery = await enqueueScheduledPublish({
        postId: post.id,
        scheduledAt: scheduledDate,
        intent: {
          origin: "CREATOR_API",
          userId: userId!,
          campaignId: campaignId ?? null,
          hasVideo: true,
          hasTargets: accounts.length > 0,
          // Matches the creation charge's unit count — see the comment there.
          // This call replay-acks the same idempotency key when already
          // charged, but must still resolve to a positive integer.
          targetCount: billableTargetCount,
          willPublish: true,
          premiumRail: stampedPremiumRail,
          // ⛳ THE SAME CAMPAIGN DECISION THE CREATION CHARGE WAS POSTED
          // AGAINST — see the comment on the `createScheduledPostRow` intent
          // above.
          campaignBoosted: postCampaignBoosted,
          // ⛳ THE SAME DECISION THE CREATION CHARGE WAS POSTED AGAINST, so the
          // promotion seam and `resolvePublishDestination` cannot each reload
          // it and disagree with the debit above.
          plan: requestEffectivePlan,
        },
      });

      if (delivery.destination === "SWELLO") {
        // The saved post and local credit debit are not confirmed publication.
        // Do not promise automatic retry of an unknown provider outcome.
        swelloOutcome = delivery.swello?.status ?? "ERROR";
        scheduleWarning = swelloWarning(delivery.swello ?? { status: "ERROR" });
      }

      // ⛔ NO `enqueuePostReminder` HERE — `enqueueScheduledPublish` ALREADY
      // SENT IT. The merge restored the destination seam above but left
      // production's own reminder call standing beside it, so every creator
      // post enqueued TWO warm-up reminders and got the notification twice.
      // The seam's docblock lists that exact call as one of the five steps it
      // absorbed from this file; re-adding it here re-opens the duplicate.
    }

    // TOMBSTONE (2026-08-08): this route used to RECORD the per-post warmup
    // decision by stamping `ScheduledPost.warmupScheduled` (true iff the
    // per-post `runWarmup` override was on AND at least one selected account was
    // warmup-eligible). That column, the flag, and the publish worker's
    // warmup-enqueue site are all gone with the in-app warmup product.
  } catch (queueErr) {
    // ── D3: THE STAFF-SHEET HANDOFF FAILURE IS NOT AN ORDINARY QUEUE BLIP ────
    //
    // `ExternalSheetHandoffError` (lib/scheduling/enqueue.ts) had ZERO catchers
    // anywhere in the repo: it fell into this generic branch, which logs
    // "queue/warmup failures are non-fatal" and returns 201 with a fully normal
    // post body. That sentence is TRUE of a Redis blip — the overdue sweep heals
    // it — and FALSE of this error. The row is `SHEET_PENDING`: excluded from
    // every recovery sweep, blocked at the worker, and absent from the Sheet.
    // The creator was told their post was scheduled and it was not going out.
    //
    // What is honest to say, and no more. Spec Q10 is explicit that "the
    // customer is never told a human is involved", so the response must NOT
    // mention staff, a sheet, or a fulfilment queue — the trade Q10 made was
    // customer-facing silence IN EXCHANGE FOR internal alerting, and this branch
    // pays both halves: a loud, kind-tagged operator alert, and a truthful
    // customer-facing warning that the schedule is unconfirmed.
    //
    // STILL 201, deliberately. The post EXISTS, the credit was already refunded
    // by `enqueueScheduledPublish`, and the row is durably parked in a state
    // `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts) retries and
    // alerts on. A 500 would tell the creator to re-create a post that is
    // already there, which is how you get duplicates.
    if (queueErr instanceof ExternalSheetHandoffError) {
      console.error(
        `[posts] staff-Sheet handoff FAILED for post ${queueErr.postId} ` +
          `(${queueErr.kind})` +
          (queueErr.missing.length > 0 ? ` missing: ${queueErr.missing.join(", ")}` : "") +
          `: ${queueErr.message} — the post is SHEET_PENDING and will NOT ` +
          `auto-publish; the handoff recovery sweep owns it from here.`,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_POSTS_CREATE,
        code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
        message:
          `A scheduled post could not be handed to the staff Sheet (${queueErr.kind}). ` +
          `It is marked SHEET_PENDING: it will NOT auto-publish and no human has ` +
          `been shown it yet.`,
        context: {
          postId: queueErr.postId,
          kind: queueErr.kind,
          missing: [...queueErr.missing],
        },
        entityType: "ScheduledPost",
        entityId: queueErr.postId,
      });
      // Flagged rather than returned here: the review-link mint + the campaign
      // money serialisation below still have to run, and duplicating that tail
      // inside a catch is how the two responses drift apart.
      scheduleWarning =
        "This post was saved, but we could not confirm its publishing " +
        "schedule. Our team has been alerted and it will be retried " +
        "automatically. Please check back before its scheduled time.";
    } else {
      // Post was created — queue/warmup failures are non-fatal
      console.error("[posts] Failed to enqueue jobs (post was still created):", queueErr);
    }
  }

  // ATTACH PATH 1 of 7 — creator direct upload, row born WITH a video.
  // `POST /api/posts` requires a non-null videoId by schema, so every row this
  // route creates qualifies for a link the moment it exists. Awaited (not
  // fire-and-forget) so the very next GET of this post already shows the URL in
  // the slide-out; `...Safe` keeps a mint failure from failing a post that was
  // already created and enqueued.
  await syncReviewLinkForPostSafe(post.id);

  // `campaign.paymentPerVideo` is a Decimal money column — serialize it to a
  // plain number so it doesn't JSON-stringify to a quoted string (audit P1-8).
  const serializedPost = post.campaign
    ? {
        ...post,
        campaign: {
          ...post.campaign,
          paymentPerVideo: toNumOrNull(post.campaign.paymentPerVideo),
        },
      }
    : post;
  return NextResponse.json(
    // `post` was read BEFORE the mint above, so its `reviewPublicId` is still
    // null — but stripping the raw link columns makes that a structural
    // guarantee rather than an ordering coincidence. The token reaches a client
    // only as the derived `reviewLink` URL on the post-detail GET.
    //
    // ⛳ B8 — THE BOOSTED OUTCOME (201), for every save the UI must not toast
    // as plain success. Present only on a Boosted (Swello) save:
    //   held     true: waiting for approval (still scheduled with Swello)
    //   swello   RECEIPT_PENDING (Swello took it) | PENDING_CONFIRMATION |
    //            REFUSED | BLOCKED | DISABLED | ERROR
    //   scheduleWarning  the sentence to show instead of "Locked in"
    {
      ...serializedPost,
      ...REVIEW_LINK_RAW_COLUMNS,
      ...(swelloOutcome ? { held: needsApproval, swello: swelloOutcome } : {}),
      // A held save past its approval cutoff says so (approvalTooLate).
      ...(swelloOutcome && needsApproval ? await heldApprovalSaveFields(post.id).catch(() => ({})) : {}),
      ...(scheduleWarning ? { scheduleWarning } : {}),
    },
    { status: 201 },
  );
  } catch (err: unknown) {
    if (err instanceof SwelloTikTokSettingsRefusal) return NextResponse.json({ error: err.message, code: "SWELLO_TIKTOK_DEFAULTS_REFUSED" }, { status: 409 });
    console.error("[posts] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status"); // optional filter

  const validStatuses = ["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED", "FAILED", "CANCELLED", "REJECTED"] as const;
  if (status && !validStatuses.includes(status as typeof validStatuses[number])) {
    return NextResponse.json({ error: "Invalid status filter" }, { status: 400 });
  }

  // REASSIGNMENT ESCAPE (codex F3-r4): the per-post `targets` serialize each
  // target's connectedAccount id/handle. Post-level campaign scoping
  // (`scopedPosts`, below) keys on the post's immutable `campaignId` and does NOT
  // protect a target whose connectedAccount was later reassigned to a foreign
  // org's campaign. Embed the scope as a RELATION predicate on the target's
  // connectedAccount so its CURRENT campaign is read ATOMICALLY with the target
  // (no snapshot-set check/use race). `null` off-impersonation → no-op,
  // byte-identical self-listing.
  const accountScopeWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : null;

  const listWhere: Prisma.ScheduledPostWhereInput = {
    userId: userId!,
    ...(status ? { status: status as typeof validStatuses[number] } : {}),
    // Hide soft-cancelled empty auto-shells (user dismissed today's slot).
    // Legit cancelled posts with video/content still list normally.
    //
    // ⛳ AND NEVER A ROW THAT IS OUT AT AN EDITOR. The Plan flow mints its
    // planner row lazily and sends the clips off BEFORE the caption, platform
    // and schedule steps are answered, so an abandoned flow leaves a row that
    // matches every column above. It was dismissable as an empty slot and then
    // hidden here forever, while `EditRequest` held 4 charged EDIT credits
    // pointing at it. `plannedEditRequests` is the same fact
    // `isAutoGeneratedShell` reads (lib/planner/orphan-filter.ts) — one rule,
    // spelled here in Prisma because this hide is a query, not a predicate.
    NOT: {
      status: "CANCELLED",
      videoId: null,
      targets: { none: {} },
      description: "",
      creativePhase: "NOT_STARTED",
      plannedEditRequests: { none: {} },
      // ⛳ AND NEVER A ROW WHOSE HASHTAGS SOMEBODY TYPED. The composer now
      // autosaves the caption step as it is typed, and hashtags are the one
      // field it can save that no other arm here reads — a row carrying only
      // them was still a disposable shell. `null` is exact rather than
      // approximate: neither `POST /api/posts/draft` nor `ensureDailyRows`
      // writes this column, so every real shell has it NULL. Same rule as
      // `isAutoGeneratedShell`'s `hashtags` arm (lib/planner/orphan-filter.ts)
      // — the two are a pair and must be changed together.
      hashtags: null,
    },
  };

  // FIX 4: sortOrder DESC so the DnD-driven planner order is the
  // canonical order on the wire. scheduledAt is a tiebreaker for
  // legacy rows that haven't been touched since the backfill.
  //
  // Hardening #9: sortOrder can legitimately collide (computeSortOrder
  // concedes a duplicate when the gap is tight, and the draft route's
  // Date.now()-based initial value can collide outright), and
  // scheduledAt can too (multiple posts scheduled for the same slot).
  // Without a final tiebreak a full tie's row order is whatever
  // Postgres happens to return, which is NOT guaranteed stable between
  // otherwise-identical polls. `id` is unique, so it makes the order
  // deterministic; client-side comparators (grouping.ts, post-sort.ts)
  // mirror this same id tiebreak since Array.sort's stability alone
  // can't fix a server order that isn't already deterministic.
  const plannerOrderBy: Prisma.ScheduledPostOrderByWithRelationInput[] = [
    { sortOrder: "desc" },
    { scheduledAt: "asc" },
    { id: "asc" },
  ];

  const plannerInclude = {
    video: { select: { id: true, filename: true, storagePath: true, thumbnailPath: true } },
    targets: {
      // Reassignment escape: under View-as admit only targets whose
      // connectedAccount is STILL owned by the bound org, read atomically via
      // the relation predicate. `where: {}` off-impersonation → byte-identical.
      // MUST be spread into BOTH legs below — scoping one leg and not the
      // other leaks a foreign org's target handles under View-as.
      where: accountScopeWhere ? { connectedAccount: accountScopeWhere } : {},
      select: {
        id: true,
        viewCount: true,
        status: true,
        platformPostId: true,
        // Preserve all three intent states on the planner wire: true, false,
        // and null (unset/account default) are semantically different.
        igFacebookCrosspost: true,
        swelloTrialReel: true,
        connectedAccount: {
          select: { id: true, platform: true, username: true },
        },
      },
    },
    /**
     * ⛳ IS THIS ROW OUT AT AN EDITOR? One `take: 1` per row, projected to the
     * boolean `atEditors` below.
     *
     * The Plan flow sends the clips off from the CLIPS step — before caption,
     * platforms and schedule are answered — and a hand-off to Ripple's editor
     * pool stamps no job marker on the post (its intake only moves the card to
     * Editing, which is a label; the pool has no worker that reads
     * `ScheduledPost`). So a creator who abandons the flow there had a row that
     * said nothing at all about the 4 EDIT credits it had just cost. A
     * named-editor hand-off says it through its claim clock; this is the same
     * sentence for the pool rail, and it is a READ, so no lifecycle, no hold,
     * and nothing to unwind on a cancel.
     *
     * Status literals rather than the `EDIT_REQUEST_STATUS` map for the same
     * reason `lib/editor/videos.ts` uses one: this file must not pull the
     * editing domain module in for a `where`.
     */
    plannedEditRequests: {
      // ⛳ WAS A FOURTH HAND-WRITTEN COPY OF THE OPEN PAIR. It is now the
      // exported constant, because this list also feeds the review-link gate
      // below (reason 3 of the editor hold) and a publish decision must not
      // depend on a literal that can drift. `EDIT_HOLD_REQUEST_SELECT` carries
      // `status`, which the old `select: { id: true }` did not — without it
      // `hasOpenPaidEditRequest` reads `undefined` and fails open.
      select: EDIT_HOLD_REQUEST_SELECT,
    },
    batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
  } satisfies Prisma.ScheduledPostInclude;

  /**
   * ── WHY TWO LEGS INSTEAD OF ONE `take: 500` (2026-08-02) ──
   *
   * The cap used to fall on a single `sortOrder DESC` list, and `sortOrder`
   * is NOT a recency proxy: a never-dragged planner row keeps `sortOrder 0`
   * (the schema default) while published/errored rows carry `Date.now()`-scale
   * values from the draft route. So the cap sorted EVERY finished row ahead of
   * EVERY untouched planner row and then cut from the bottom — i.e. it threw
   * away exactly the work the planner exists to show.
   *
   * Measured on production 2026-08-02 for the reporting account: 609 listable
   * rows → the 500-row window admitted all 147 ERROR + all 289 POSTED rows and
   * only 64 of the 173 NOT_STARTED ones. 109 active rows were silently
   * dropped, split 64/45 across two campaigns whose CARDS correctly said 67
   * and 70 — which is the whole "the count disagrees with the planner" report.
   * The card was right and the planner was lying.
   *
   * So: budget the cap on ACTIVE phases first, then spend whatever is left on
   * terminal (POSTED) rows. The phase split is driven off
   * `TERMINAL_PHASES` (derived from CREATIVE_PHASES minus ACTIVE_PHASES) so
   * adding a phase can't silently re-arm this bug. Same account after the fix:
   * leg A = 320 active rows (well under the cap, all visible), leg B = the
   * remaining 180 of 289 POSTED. Row volume on the wire is unchanged.
   *
   * Splitting on `creativePhase` rather than `status` is deliberate: phase is
   * user-editable, so it reflects the creator's own "this one is done" — and
   * `status` would sacrifice the 147 ERROR/PARTIALLY_PUBLISHED rows, which are
   * the most actionable rows on the board. The tradeoff is that a row the user
   * manually dragged to POSTED but which is still SCHEDULED sits in the
   * sacrificial leg; that is the user's own declaration, so it is fine.
   *
   * Two round-trips, not one, on a 15s-polled endpoint — leg B is skipped
   * entirely when leg A already fills the cap, which is the only case where
   * the second query would be doing pure waste.
   */
  const activePosts = await prisma.scheduledPost.findMany({
    where: { ...listWhere, creativePhase: { notIn: [...TERMINAL_PHASES] } },
    orderBy: plannerOrderBy,
    take: PLANNER_ROW_CAP,
    include: plannerInclude,
  });
  const terminalBudget = PLANNER_ROW_CAP - activePosts.length;
  const terminalPosts =
    terminalBudget > 0
      ? await prisma.scheduledPost.findMany({
          where: { ...listWhere, creativePhase: { in: [...TERMINAL_PHASES] } },
          orderBy: plannerOrderBy,
          take: terminalBudget,
          include: plannerInclude,
        })
      : [];

  // Re-merge into the SINGLE wire order the old single-query `orderBy`
  // produced, so a user under the cap sees a byte-identical list.
  const posts = [...activePosts, ...terminalPosts].sort(comparePlannerWireOrder);

  /**
   * The cap is now spent on the right rows, but it is still a cap — and the
   * deep cause of the owner's confusion was that the planner rendered a bare
   * "500 posts" with no hint that anything had been dropped. Tell the client.
   * The count query only runs in the case that is already pathological (the
   * window is full), so the 15s poll pays nothing in the normal case.
   *
   * Skipped under impersonation: `listWhere` is pre-tenant-scope, so a count
   * taken from it would describe rows the View-as session may not even be
   * allowed to know exist.
   */
  const hiddenFromWindow =
    !impersonating && posts.length >= PLANNER_ROW_CAP
      ? Math.max(0, (await prisma.scheduledPost.count({ where: listWhere })) - posts.length)
      : 0;

  // Impersonation scope (TENANT-BOUND): under "View as" only posts whose
  // CAMPAIGN is owned by the bound org (`scopeOrgId`) are visible — a leader
  // viewing member M must never see M's other-brand posts.
  //
  // Campaignless posts follow the SHARED rule (lib/community/session-scope.ts,
  // `scopeRowAdmission`): admitted under a COMMUNITY scope, still denied under a
  // BRAND one. This used to deny them unconditionally, which is what made an
  // impersonated Analytics page read 164 posts where the creator's own read 367.
  // No-op / byte-identical when not impersonating.
  const admission = impersonating
    ? await scopeRowAdmission(scopeOrgId!, posts.map((p) => p.campaignId))
    : null;
  const scopedPosts = admission
    ? posts.filter((p) => admission.admits(p.campaignId))
    : posts;

  // Ultra viral-script P3 (creator surface) — join TrendingFormat name +
  // description for rows the daily script-drop stamped with a
  // `trendingFormatId` (P1 provenance, see prisma/schema.prisma). ONE batched
  // lookup for every distinct format id across the whole page, never a
  // per-row query — most rows carry no format at all (sparse column), and
  // rows that share a format (the day's drop can reuse one format across
  // several slots) share the same query result too.
  const formatIds = [
    ...new Set(
      scopedPosts
        .map((post) => post.trendingFormatId)
        .filter((id): id is string => !!id),
    ),
  ];
  const formats = formatIds.length > 0
    ? await prisma.trendingFormat.findMany({
        where: { id: { in: formatIds } },
        select: { id: true, name: true, description: true },
      })
    : [];
  const formatById = new Map(
    formats.map((f) => [f.id, { name: f.name, description: f.description }]),
  );

  /**
   * ── THE REVIEW LINK ON EVERY ROW WITH A VIDEO (owner ruling 2026-07-26) ──
   *
   * This list is what draws the planner — the "Ripple rows" the owner meant by
   * "the link itself should be just on all posts, on all Ripple rows if a
   * Creator has a video attached to the row". Until now it was the ONE post
   * surface that shipped no link at all: the post-detail GET and the campaign
   * GET both derive `reviewLink`, this one only stripped the raw columns. The
   * feature was therefore invisible on the screen the ruling was about.
   *
   * WHAT IS SHIPPED IS STILL THE DERIVED SURFACE, NEVER THE BARE TOKEN.
   * `REVIEW_LINK_RAW_COLUMNS` below is UNCHANGED and still strips
   * `reviewPublicId` &c from the `...post` spread. `buildReviewLinkSurface`
   * emits a URL only for an ACTIVE link, so an expired or revoked token never
   * reaches the browser in any form.
   *
   * IMPERSONATION STILL GETS NOTHING — `null`, so the row renders no
   * affordance. This is the leak #1111 closed and it stays closed: under
   * "View as", `actingUserId` is the MEMBER, so every row here belongs to the
   * member while the human at the keyboard is the org leader. Handing that
   * leader a live, approve-capable capability URL for a member's video is not
   * something the owner's ruling asked for — the ruling is about the creator
   * seeing and sharing links on their OWN rows.
   *
   * ONE extra query, not 500. Every row in this response has the same
   * `userId` (see the `where` above), so the account-wide kill switch is a
   * single PK lookup, skipped entirely when no row has a video and when
   * impersonating. Loading it through `include: { user: ... }` would instead
   * have attached a `user` object to all 500 rows AND shipped it to the client
   * via the `...post` spread.
   */
  const needsOwnerKillSwitch =
    !impersonating && scopedPosts.some((p) => p.videoId != null);
  const ownerLinksDisabled = needsOwnerKillSwitch
    ? ((
        await prisma.user.findUnique({
          where: { id: userId! },
          select: { reviewLinksDisabled: true },
        })
      )?.reviewLinksDisabled ?? false)
    : false;

  const providerTimes = await loadSwelloTargetDetails(scopedPosts.map(post => ({ ...post, visibleAccountIds: post.targets.map(t => t.connectedAccount.id) })));
  // Held Boosted rows carry the SAME approval deadline the post GET serves
  // (spec §2.7), from ONE batched journal read for the whole page, so the
  // planner row and the slideout never disagree.
  const heldBoosted = scopedPosts.filter(post => post.status === "PENDING_APPROVAL" && post.premiumRail && (post.publishTransport === "SWELLO" || post.publishTransport === "SWELLO_PENDING"));
  const heldOps = heldBoosted.length
    ? await prisma.swelloOperation.findMany({ where: { scheduledPostId: { in: heldBoosted.map(post => post.id) } }, select: { ...APPROVAL_DEADLINE_OP_SELECT, scheduledPostId: true }, orderBy: { id: "asc" } })
    : [];
  const listNow = new Date();
  const approvalByPost = new Map(heldBoosted.map(post => {
    const ops = heldOps.filter(op => op.scheduledPostId === post.id);
    const deadline = swelloApprovalDeadline(post, ops);
    return [post.id, { approvalDeadline: deadline?.toISOString() ?? null, approvalTooLate: isApprovalTooLate(post, ops, listNow) }] as const;
  }));
  const postsWithThumbnails = scopedPosts.map((post) => {
    // getPublicUrlSafe, not getPublicUrl: this maps EVERY planner row, so a
    // single unresolvable thumbnail used to throw out of the map and 500 the
    // whole GET — the planner showed "Couldn't load your planner" while the
    // posts sat intact in the database.
    const thumbnailUrl = getPublicUrlSafe(post.video?.thumbnailPath);
    return {
      ...post,
      targets: post.targets.map(target => ({ ...target, ...(providerTimes.get(post.id)?.get(target.connectedAccount.id) ?? { remoteScheduledFor: null }) })),
      ...approvalByPost.get(post.id),
      video: post.video
        ? { id: post.video.id, filename: post.video.filename, thumbnailUrl }
        : post.video,
      // Null for every row with no trendingFormatId, and also for a stamped
      // id whose TrendingFormat has since been deleted/unpublished — the
      // planner treats both the same way (no format context rendered).
      trendingFormat: post.trendingFormatId
        ? (formatById.get(post.trendingFormatId) ?? null)
        : null,
      /**
       * TRUE while this row has a live `EditRequest` (AVAILABLE or CLAIMED) —
       * see `plannedEditRequests` in `plannerInclude`. The planner renders it
       * as "With editors" so a row whose clips are out at Ripple's pool says
       * so before its plan is finished. The relation itself is dropped from
       * the wire: the planner needs the FACT, not the request ids.
       */
      atEditors: post.plannedEditRequests.some((r) => EDIT_REQUEST_OPEN_STATUSES.some((status) => status === r.status)),
      plannedEditRequests: undefined,
      // The planner row's affordance. `null` means "this row may not have a
      // public link at all" (no video, or a kill switch) OR "you are viewing
      // somebody else's planner" — the row renders nothing in both cases.
      reviewLink: impersonating
        ? null
        : buildReviewLinkSurface({
            videoId: post.videoId,
            autoFeedbackOverride: post.autoFeedbackOverride,
            ownerLinksDisabled,
            creativePhase: post.creativePhase,
            editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
            editedVideoId: post.editedVideoId,
            plannedEditRequests: post.plannedEditRequests,
            batchEditRequest: post.batchEditRequest,
            reviewPublicId: post.reviewPublicId,
            reviewLinkExpiresAt: post.reviewLinkExpiresAt,
            reviewLinkRevokedAt: post.reviewLinkRevokedAt,
          }),
      // LAST, so it wins over the `...post` spread above. The fetch is an
      // `include:` (the FULL row, no `select`), so every schema column rides
      // the wire by default — and since this branch auto-mints on attach,
      // `reviewPublicId` is now populated on ordinary rows instead of being
      // null everywhere. This list is the most-requested post endpoint (every
      // board load and poll), and it runs under View-as: without this strip an
      // org leader viewing member M would be handed M's live approve-capable
      // capability URLs. The client's shareable link is the derived,
      // ACTIVE-only `reviewLink` above — never a bare token, and never one at
      // all under impersonation.
      ...REVIEW_LINK_RAW_COLUMNS,
    };
  });

  return NextResponse.json(postsWithThumbnails, {
    headers: { [PLANNER_HIDDEN_HEADER]: String(hiddenFromWindow) },
  });
}
import { loadSwelloTargetDetails } from "@/lib/swello/target-schedule";
import { APPROVAL_DEADLINE_OP_SELECT, heldApprovalSaveFields, isApprovalTooLate, swelloApprovalDeadline } from "@/lib/swello/approval-deadline";
