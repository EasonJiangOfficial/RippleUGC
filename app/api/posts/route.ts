/**
 * POST /api/posts  — create a scheduled post and enqueue the BullMQ job
 * GET  /api/posts  — list all scheduled posts for the user
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { postQueue, warmupQueue } from "@/lib/queue";
import type { PublishJobData, WarmupJobData } from "@/lib/queue";
import { canCreatePost, incrementPostUsage } from "@/lib/plan";
import { getSiteSettings } from "@/lib/site-settings";
import { notifyNewPost, resolveMessagingSourceCampaignId } from "@/lib/messaging";
import { checkRateLimit } from "@/lib/rate-limit";
import { getPublicUrl } from "@/lib/storage";
import { createNotification } from "@/lib/notification-service";
import { isValidYouTubeCategoryId } from "@/lib/youtube/categories";
import { toNumOrNull } from "@/lib/money";
import { computeNewRowSortOrder } from "@/lib/planner/sort-order";

const createSchema = z.object({
  videoId: z.string().min(1),
  description: z.string().min(1).max(2200),
  script: z.string().max(5000).optional(),
  scheduledAt: z.string().datetime(), // ISO 8601
  accountIds: z.array(z.string()).min(1, "Select at least one account"),
  campaignId: z.string().optional(),
  feedback: z.boolean().default(true),
  hashtags: z.string().max(2200).optional().refine(
    (val) => !val || (val.match(/#\S+/g) ?? []).length <= 5,
    { message: "Maximum 5 hashtags allowed" }
  ),
  firstComment: z.string().max(2200).optional(),
  recordWarmup: z.boolean().default(false),
  // Per-post override: if false, skip pre/post warmup sessions for this
  // post even when the connected account has autoWarmup=true. Defaults
  // to true so existing behavior is preserved.
  runWarmup: z.boolean().default(true),
  /**
   * Override the minimum-future-time buffer. When true, the only floor
   * is the bare minimum BullMQ needs to pick up the job (~10 seconds).
   * Set by the "Post Now" UI affordance for users who want immediate
   * publishing. Has no effect when warmup or approval is required —
   * those need real lead time and can't be skipped.
   */
  postNow: z.boolean().default(false),
  // Per-account TikTok settings keyed by connectedAccountId. Required for
  // every TIKTOK accountId in `accountIds` — validated below. No default
  // values per TikTok's content sharing guidelines; the user must select
  // them explicitly in the UI.
  tiktokSettings: z
    .record(
      z.string(),
      z.object({
        privacyLevel: z.enum([
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "FOLLOWER_OF_CREATOR",
          "SELF_ONLY",
        ]),
        allowComment: z.boolean(),
        allowDuet: z.boolean(),
        allowStitch: z.boolean(),
        disclosureEnabled: z.boolean(),
        isBrandOrganic: z.boolean(),
        isBrandedContent: z.boolean(),
      }),
    )
    .optional(),
  // Per-account YouTube settings keyed by connectedAccountId. Required for
  // every YOUTUBE accountId in `accountIds` — validated below. `madeForKids`
  // has no default: COPPA requires an explicit user choice.
  youtubeSettings: z
    .record(
      z.string(),
      z.object({
        title: z.string().trim().min(1, "Title is required").max(100),
        privacy: z.enum(["public", "unlisted", "private"]),
        // Must be one of the curated videoCategory ids — rejecting unknown
        // ids here keeps a crafted request from scheduling a post that only
        // fails later inside the worker / YouTube Data API call.
        categoryId: z
          .string()
          .min(1)
          .refine(isValidYouTubeCategoryId, "Unknown YouTube category"),
        madeForKids: z.boolean(),
      }),
    )
    .optional(),
});

// ─── POST ─────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
  const { userId, error } = await requireSession();
  if (error) return error;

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

  const { videoId, description, script, scheduledAt, accountIds, campaignId, feedback, hashtags, firstComment, recordWarmup, runWarmup, postNow } = parsed.data;
  const scheduledDate = new Date(scheduledAt);

  // Sanity: must be in the future at all (more nuanced buffer check happens
  // after campaign lookup, since brand approval requirements affect it).
  if (scheduledDate.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "Schedule time must be in the future" },
      { status: 400 }
    );
  }

  // Check plan limits
  const planCheck = await canCreatePost(userId!);
  if (!planCheck.allowed) {
    return NextResponse.json({ error: planCheck.reason, upgradeRequired: true }, { status: 403 });
  }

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
      { error: `${missingIds.length} account(s) are no longer connected — they may have been disconnected. Please re-select your accounts.` },
      { status: 404 }
    );
  }

  // If campaignId provided, verify it belongs to the user
  let hasMessagingConnected = false;
  let brandRequiresApproval = false;
  let brandApprovalMode: string | null = null;
  let campaignBrandId: string | null = null;
  let campaignName = "";
  if (campaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
    });
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }
    // Resolve the source-of-truth messaging campaign — brand's master for
    // brand campaigns, this campaign for personal ones — and check if any
    // integrations are connected there.
    const sourceId =
      (await resolveMessagingSourceCampaignId(campaign.id)) ?? campaign.id;
    const integrationCount = await prisma.campaignMessaging.count({
      where: { campaignId: sourceId },
    });
    hasMessagingConnected = integrationCount > 0;
    brandRequiresApproval = campaign.requireApproval === true && campaign.brandId !== null;
    brandApprovalMode = campaign.approvalMode ?? null;
    campaignBrandId = campaign.brandId;
    campaignName = campaign.name;
  }

  // Buffer logic — needs 5 min only when something has to happen BEFORE the
  // scheduled time:
  //   - Pre-post warmup (any selected account with autoWarmup + cookies on a
  //     warmup-eligible platform AND runWarmup=true for this post)
  //   - Reviewer approval (feedback flag OR brand-required approval)
  // Otherwise 30 sec is enough for BullMQ to pick up the publish job.
  const willRunWarmup =
    runWarmup &&
    accounts.some(
      (a) =>
        a.autoWarmup &&
        !!a.browserCookies &&
        (a.platform === "INSTAGRAM" || a.platform === "TIKTOK"),
    );
  const needsApproval = feedback || brandRequiresApproval;
  const needsLeadTime = willRunWarmup || needsApproval;
  // postNow opts into the absolute minimum buffer (10 sec) — barely
  // enough for BullMQ to pick up the job. Only honored when there's
  // no warmup or approval requirement, since those need real lead
  // time and can't be skipped. The UI should disable the Post Now
  // checkbox in those cases.
  let minBufferMs: number;
  let minBufferLabel: string;
  if (needsLeadTime) {
    minBufferMs = 5 * 60 * 1000;
    minBufferLabel = "5 minutes";
  } else if (postNow) {
    minBufferMs = 10 * 1000;
    minBufferLabel = "10 seconds";
  } else {
    minBufferMs = 30 * 1000;
    minBufferLabel = "30 seconds";
  }
  if (scheduledDate.getTime() - Date.now() < minBufferMs) {
    return NextResponse.json(
      { error: `Posts must be scheduled at least ${minBufferLabel} in the future` },
      { status: 400 }
    );
  }

  // Messaging is only needed when approval actually routes through Discord/Slack.
  // Brand campaigns with approvalMode=ON_SITE (or personal campaigns with feedback
  // enabled but no brand approval) don't need a messaging channel.
  const needsMessagingChannel =
    feedback &&
    (brandApprovalMode === "DISCORD" || brandApprovalMode === "SLACK" || !campaignBrandId);
  if (needsMessagingChannel && !hasMessagingConnected) {
    return NextResponse.json(
      { error: "Feedback requires a Discord or Slack channel connected to this campaign. Connect one in campaign settings or turn off feedback." },
      { status: 400 }
    );
  }

  // TikTok compliance: every TIKTOK target must have user-selected
  // privacy/interaction/disclosure settings. The UI fetches creator_info,
  // requires the user to select privacy + opt-in to comment/duet/stitch
  // individually, then sends the per-account settings here.
  const tiktokAccounts = accounts.filter((a) => a.platform === "TIKTOK");
  const tiktokSettingsMap = parsed.data.tiktokSettings ?? {};
  for (const a of tiktokAccounts) {
    const s = tiktokSettingsMap[a.id];
    if (!s) {
      return NextResponse.json(
        {
          error: `TikTok account @${a.username} requires privacy + interaction settings — please review the TikTok section in the planner.`,
        },
        { status: 400 },
      );
    }
    if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
      return NextResponse.json(
        {
          error: `TikTok @${a.username}: branded content cannot use the private (Only Me) privacy level. Choose a public privacy level or turn off branded content.`,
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
          error: `TikTok @${a.username}: indicate whether your content promotes yourself ("Your brand"), a third party ("Branded content"), or both before posting.`,
        },
        { status: 400 },
      );
    }
  }

  // YouTube compliance: every YOUTUBE target must have per-account
  // settings (title + privacy + category + an explicit made-for-kids
  // choice). madeForKids has no default — COPPA requires the user to
  // pick. The UI sends the per-account settings keyed by accountId.
  const youtubeAccounts = accounts.filter((a) => a.platform === "YOUTUBE");
  const youtubeSettingsMap = parsed.data.youtubeSettings ?? {};
  for (const a of youtubeAccounts) {
    const s = youtubeSettingsMap[a.id];
    if (!s) {
      return NextResponse.json(
        {
          error: `YouTube account ${a.username} requires a title, visibility, category, and a made-for-kids choice — please review the YouTube section in the planner.`,
        },
        { status: 400 },
      );
    }
  }

  // Brand campaigns with requireApproval always start as PENDING_APPROVAL
  const initialStatus = needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

  // FIX (codex audit P1): newly-created posts must land at the TOP of
  // the planner section (`ORDER BY sortOrder DESC`). Without an explicit
  // sortOrder the schema default `0` would push them BELOW every
  // legacy/backfilled row (the 20260524 migration seeds historical rows
  // with their epoch-second sortOrder, ~1.7e9 in 2026). Fresh posts
  // default to creativePhase=NOT_STARTED, so we read the max in that
  // section (per-user) and step above it.
  const topMaxRow = await prisma.scheduledPost.aggregate({
    where: { userId: userId!, creativePhase: "NOT_STARTED" },
    _max: { sortOrder: true },
  });
  const newSortOrder = computeNewRowSortOrder(topMaxRow._max.sortOrder).sortOrder;

  const post = await prisma.scheduledPost.create({
    data: {
      userId: userId!,
      videoId,
      description,
      ...(script ? { script } : {}),
      scheduledAt: scheduledDate,
      recordWarmup,
      status: initialStatus,
      sortOrder: newSortOrder,
      ...(hashtags ? { hashtags } : {}),
      ...(firstComment ? { firstComment } : {}),
      ...(campaignId ? { campaignId } : {}),
      targets: {
        create: accounts.map((a) => {
          const tiktok =
            a.platform === "TIKTOK" ? tiktokSettingsMap[a.id] : null;
          const youtube =
            a.platform === "YOUTUBE" ? youtubeSettingsMap[a.id] : null;
          return {
            connectedAccountId: a.id,
            status: initialStatus,
            ...(tiktok
              ? {
                  tiktokPrivacyLevel: tiktok.privacyLevel,
                  tiktokAllowComment: tiktok.allowComment,
                  tiktokAllowDuet: tiktok.allowDuet,
                  tiktokAllowStitch: tiktok.allowStitch,
                  tiktokIsBrandOrganic: tiktok.isBrandOrganic,
                  tiktokIsBrandedContent: tiktok.isBrandedContent,
                }
              : {}),
            ...(youtube
              ? {
                  youtubeTitle: youtube.title,
                  youtubePrivacy: youtube.privacy,
                  youtubeCategoryId: youtube.categoryId,
                  youtubeMadeForKids: youtube.madeForKids,
                }
              : {}),
          };
        }),
      },
    },
    include: {
      targets: true,
      campaign: true,
      user: { select: { name: true, email: true } },
    },
  });

  await incrementPostUsage(userId!);

  // Send Discord/Slack notifications when feedback is enabled
  if (feedback && campaignId) {
    notifyNewPost(post).catch((err) =>
      console.error("[posts] Failed to send messaging notification:", err)
    );
  }

  // Notify brand that a new post needs approval
  if (brandRequiresApproval && campaignBrandId) {
    createNotification({
      userId: campaignBrandId,
      type: "CAMPAIGN_INVITE",
      title: "New post pending approval",
      body: `A creator submitted a post in "${campaignName}" that needs your approval.`,
      linkUrl: "/brand/approval",
    }).catch(() => {});
  }

  // Enqueue jobs after post creation — failures here shouldn't return 500
  // since the post is already saved in the database.
  try {
    if (!needsApproval) {
      const jobId = `post-${post.id}-${Date.now()}`;
      await prisma.scheduledPost.update({
        where: { id: post.id },
        data: { publishJobId: jobId },
      });
      const delayMs = Math.max(0, scheduledDate.getTime() - Date.now());
      await postQueue.add(
        "publish-post",
        { scheduledPostId: post.id } satisfies PublishJobData,
        { delay: delayMs, jobId }
      );

      // Schedule warmup sessions for accounts with autoWarmup enabled and
      // cookies linked, unless the per-post runWarmup override turns it off.
      // YouTube uses an API-only flow with no browser bot, so it never warms up.
      const warmupAccounts = runWarmup
        ? accounts.filter(
            (a) =>
              a.autoWarmup &&
              !!a.browserCookies &&
              (a.platform === "INSTAGRAM" || a.platform === "TIKTOK"),
          )
        : [];

      if (warmupAccounts.length > 0) {
        const siteSettings = await getSiteSettings();
        const PRE_POST_OFFSET_MS = siteSettings.prePostScrollMin * 60 * 1000;
        const prePostDelayMs = Math.max(0, delayMs - PRE_POST_OFFSET_MS);

        for (const account of warmupAccounts) {
          await warmupQueue.add(
            "warmup-session",
            {
              connectedAccountId: account.id,
              platform: account.platform as "INSTAGRAM" | "TIKTOK",
              username: account.username,
              scheduledPostId: post.id,
              sessionType: "pre-post",
              recordVideo: recordWarmup,
            } satisfies WarmupJobData,
            { delay: prePostDelayMs, jobId: `warmup-pre-${post.id}-${account.id}` }
          );

          await warmupQueue.add(
            "warmup-session",
            {
              connectedAccountId: account.id,
              platform: account.platform as "INSTAGRAM" | "TIKTOK",
              username: account.username,
              scheduledPostId: post.id,
              sessionType: "post-post",
              recordVideo: recordWarmup,
            } satisfies WarmupJobData,
            { delay: delayMs, jobId: `warmup-post-${post.id}-${account.id}` }
          );
        }
      }
    }
  } catch (queueErr) {
    // Post was created — queue/warmup failures are non-fatal
    console.error("[posts] Failed to enqueue jobs (post was still created):", queueErr);
  }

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
  return NextResponse.json(serializedPost, { status: 201 });
  } catch (err: unknown) {
    console.error("[posts] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status"); // optional filter

  const validStatuses = ["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED", "FAILED", "CANCELLED", "REJECTED"] as const;
  if (status && !validStatuses.includes(status as typeof validStatuses[number])) {
    return NextResponse.json({ error: "Invalid status filter" }, { status: 400 });
  }

  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      ...(status ? { status: status as typeof validStatuses[number] } : {}),
    },
    // FIX 4: sortOrder DESC so the DnD-driven planner order is the
    // canonical order on the wire. scheduledAt is a tiebreaker for
    // legacy rows that haven't been touched since the backfill.
    //
    // Codex pass-1 P2.5: the 500-row cap is unchanged from the prior
    // `scheduledAt asc` order. Most heavy users sit under it; if a
    // power user does breach it they should switch to the per-status
    // filter (e.g. ?status=SCHEDULED) which slices the same 500 cap
    // against a smaller universe.
    orderBy: [{ sortOrder: "desc" }, { scheduledAt: "asc" }],
    take: 500,
    include: {
      video: { select: { id: true, filename: true, storagePath: true, thumbnailPath: true } },
      targets: {
        select: {
          id: true,
          viewCount: true,
          status: true,
          platformPostId: true,
          connectedAccount: {
            select: { id: true, platform: true, username: true },
          },
        },
      },
    },
  });

  const postsWithThumbnails = posts.map((post) => {
    const thumbnailUrl = post.video?.thumbnailPath
      ? getPublicUrl(post.video.thumbnailPath)
      : null;
    return {
      ...post,
      video: post.video
        ? { id: post.video.id, filename: post.video.filename, thumbnailUrl }
        : post.video,
    };
  });

  return NextResponse.json(postsWithThumbnails);
}
