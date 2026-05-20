/**
 * GET    /api/posts/[id] — get a single post with full details, platform metrics & revenue
 * PATCH  /api/posts/[id] — update description/scheduledAt/videoId (only if SCHEDULED)
 * DELETE /api/posts/[id] — cancel a scheduled post
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { gatePostingForAccounts } from "@/lib/providers/gate";
import { prisma } from "@/lib/prisma";
import { postQueue, engagementQueue } from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import { createSignedDownloadUrl, deleteStorageObject, getPublicUrl } from "@/lib/storage";

const patchSchema = z.object({
  description: z.string().min(1).max(2200).optional(),
  hashtags: z.string().max(2200).nullable().optional(),
  script: z.string().max(5000).optional().nullable(),
  scheduledAt: z.string().datetime().optional(),
  videoId: z.string().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  // Manual status override from the Stages planner view. Only allows
  // moving between user-controllable states — never PUBLISHED /
  // PUBLISHING / FAILED (the worker owns those). SCHEDULED is the
  // "Filming + Editing" / draft state, PENDING_APPROVAL is "Feedback",
  // CANCELLED ends the post.
  status: z.enum(["SCHEDULED", "PENDING_APPROVAL", "CANCELLED"]).optional(),
  // Planner-only stage marker for content-creation workflow.
  // null clears it (post falls back to status-derived column).
  pipelineStage: z
    .enum(["FILMING", "EDITING", "FEEDBACK", "POSTED"])
    .nullable()
    .optional(),
});

type Params = { params: Promise<{ id: string }> };

// ─── Revenue calculation ──────────────────────────────────────────────────────

interface ViewBonus {
  readonly views: number;
  readonly bonus: number;
}

interface PostPaySnapshot {
  readonly paymentPerVideoSnapshot: number | null;
  readonly viewBonusesSnapshot: unknown;
  readonly viewBonusModeSnapshot: string;
  readonly manualEarningsOverride: number | null;
}

interface CampaignPayFallback {
  readonly paymentPerVideo: number | null;
  readonly viewBonuses: unknown;
  readonly viewBonusMode: string;
}

/**
 * Pick the rate to use for revenue calc — prefer the per-post snapshot
 * (locked in at sync time) and fall back to the campaign's current values
 * for legacy posts that have no snapshot recorded.
 */
function resolveRate(
  snapshots: readonly PostPaySnapshot[],
  campaign: CampaignPayFallback | null
): {
  paymentPerVideo: number | null;
  viewBonuses: ViewBonus[] | null;
  viewBonusMode: string;
} {
  // Prefer the first post that has a real snapshot.
  for (const s of snapshots) {
    const bonuses = (s.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    if (s.paymentPerVideoSnapshot !== null || bonuses !== null) {
      return {
        paymentPerVideo: s.paymentPerVideoSnapshot,
        viewBonuses: bonuses,
        viewBonusMode: s.viewBonusModeSnapshot,
      };
    }
  }

  if (!campaign) {
    return { paymentPerVideo: null, viewBonuses: null, viewBonusMode: "REPLACE" };
  }
  return {
    paymentPerVideo: campaign.paymentPerVideo,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? null,
    viewBonusMode: campaign.viewBonusMode,
  };
}

function pickOverride(snapshots: readonly PostPaySnapshot[]): number | null {
  for (const s of snapshots) {
    if (s.manualEarningsOverride !== null && s.manualEarningsOverride !== undefined) {
      return s.manualEarningsOverride;
    }
  }
  return null;
}

function calcRevenue(
  totalViews: number,
  paymentPerVideo: number | null,
  viewBonuses: ViewBonus[] | null,
  bonusMode: string = "REPLACE"
): { readonly base: number; readonly bonus: number; readonly total: number } {
  const base = paymentPerVideo ?? 0;
  let bonus = 0;
  if (viewBonuses && viewBonuses.length > 0) {
    // viewBonuses sorted by views asc — pick the highest tier the post qualifies for
    for (const vb of viewBonuses) {
      if (totalViews >= vb.views) bonus = vb.bonus;
    }
  }
  const total = bonusMode === "ADD" ? base + bonus : (bonus > 0 ? Math.max(base, bonus) : base);
  return { base, bonus, total };
}

function computePayout(
  totalViews: number,
  snapshots: readonly PostPaySnapshot[],
  campaign: CampaignPayFallback | null
): { readonly base: number; readonly bonus: number; readonly total: number; readonly isManualOverride: boolean } {
  const override = pickOverride(snapshots);
  if (override !== null) {
    return { base: override, bonus: 0, total: override, isManualOverride: true };
  }
  const rate = resolveRate(snapshots, campaign);
  const { base, bonus, total } = calcRevenue(
    totalViews,
    rate.paymentPerVideo,
    rate.viewBonuses,
    rate.viewBonusMode
  );
  return { base, bonus, total, isManualOverride: false };
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      video: true,
      campaign: {
        select: {
          id: true,
          name: true,
          color: true,
          paymentPerVideo: true,
          viewBonuses: true,
          viewBonusMode: true,
        },
      },
      targets: {
        include: { connectedAccount: true },
      },
      logs: { orderBy: { createdAt: "desc" } },
      engagementSessions: {
        where: { recordingUrl: { not: null } },
        select: {
          id: true,
          platform: true,
          sessionType: true,
          status: true,
          recordingUrl: true,
          connectedAccount: {
            select: { username: true, platform: true },
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!post) {
    // Fall back to PlatformPost or UnifiedVideo (for synced videos from finances)
    return handlePlatformPostFallback(id, userId!);
  }

  // Fetch PlatformPost metrics for each published target.
  // CRITICAL: must scope by connectedAccountId AND platformPostId — `platformPostId`
  // alone is the external platform ID and is only unique per (account, post).
  const targetKeys = post.targets
    .filter((t): t is typeof t & { platformPostId: string } => !!t.platformPostId)
    .map((t) => ({
      connectedAccountId: t.connectedAccountId,
      platformPostId: t.platformPostId,
    }));

  const platformPosts = targetKeys.length > 0
    ? await prisma.platformPost.findMany({
        where: {
          OR: targetKeys.map((k) => ({
            connectedAccountId: k.connectedAccountId,
            platformPostId: k.platformPostId,
          })),
        },
        select: {
          connectedAccountId: true,
          platformPostId: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
          mediaUrl: true,
          paymentPerVideoSnapshot: true,
          viewBonusesSnapshot: true,
          viewBonusModeSnapshot: true,
          manualEarningsOverride: true,
        },
      })
    : [];

  // Key by composite (account, platformPostId) so two accounts with the
  // same external ID don't collide.
  const metricsMap = new Map(
    platformPosts.map((pp) => [`${pp.connectedAccountId}:${pp.platformPostId}`, pp]),
  );

  // Build enriched targets with metrics
  const enrichedTargets = post.targets.map((t) => {
    const metrics = t.platformPostId
      ? metricsMap.get(`${t.connectedAccountId}:${t.platformPostId}`)
      : null;
    return {
      ...t,
      metrics: metrics
        ? {
            viewCount: metrics.viewCount,
            likeCount: metrics.likeCount,
            commentCount: metrics.commentCount,
            mediaUrl: metrics.mediaUrl,
          }
        : null,
    };
  });

  // Compute total views across all targets
  const totalViews = enrichedTargets.reduce(
    (sum, t) => sum + (t.metrics?.viewCount ?? t.viewCount ?? 0),
    0
  );

  // Revenue: prefer per-post snapshot (locked at sync time), fall back to
  // campaign current values for legacy posts. Manual override wins outright.
  const revenue = post.campaign
    ? computePayout(totalViews, platformPosts, post.campaign)
    : null;

  // Use public S3 URL for video preview (no presigning overhead)
  let videoUrl: string | null = null;
  if (post.video) {
    try {
      videoUrl = getPublicUrl(post.video.storagePath);
    } catch {
      // Non-critical — video preview just won't load
    }
  }

  // Convert BigInt fields before JSON serialization
  const safeVideo = post.video
    ? { ...post.video, sizeBytes: post.video.sizeBytes.toString() }
    : null;

  return NextResponse.json({
    ...post,
    video: safeVideo,
    targets: enrichedTargets,
    totalViews,
    revenue,
    videoUrl,
  });
}

// ─── Fallback: PlatformPost / UnifiedVideo ───────────────────────────────────

async function handlePlatformPostFallback(id: string, userId: string) {
  // Try as UnifiedVideo (cross-platform matched group)
  const unified = await prisma.unifiedVideo.findFirst({
    where: { id, userId },
    select: {
      id: true,
      label: true,
      links: {
        select: {
          id: true,
          platformPost: {
            select: {
              id: true,
              platform: true,
              platformPostId: true,
              caption: true,
              mediaUrl: true,
              viewCount: true,
              likeCount: true,
              commentCount: true,
              postedAt: true,
              paymentPerVideoSnapshot: true,
              viewBonusesSnapshot: true,
              viewBonusModeSnapshot: true,
              manualEarningsOverride: true,
              connectedAccount: {
                select: {
                  id: true,
                  platform: true,
                  username: true,
                  campaign: {
                    select: {
                      id: true,
                      name: true,
                      color: true,
                      paymentPerVideo: true,
                      viewBonuses: true,
                      viewBonusMode: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (unified && unified.links.length > 0) {
    const firstPost = unified.links[0].platformPost;
    const campaign = firstPost.connectedAccount.campaign;
    const allLinkedPosts = unified.links.map((l) => l.platformPost);

    const targets = unified.links.map((l) => ({
      id: l.platformPost.id,
      platformPostId: l.platformPost.platformPostId,
      status: "PUBLISHED",
      publishedAt: l.platformPost.postedAt.toISOString(),
      viewCount: l.platformPost.viewCount,
      linkId: l.id,
      unifiedVideoId: unified.id,
      connectedAccount: {
        platform: l.platformPost.connectedAccount.platform,
        username: l.platformPost.connectedAccount.username,
      },
      metrics: {
        viewCount: l.platformPost.viewCount,
        likeCount: l.platformPost.likeCount,
        commentCount: l.platformPost.commentCount,
        mediaUrl: l.platformPost.mediaUrl,
      },
    }));

    const posts = unified.links.map((l) => l.platformPost);
    const totalViews = Math.max(...posts.map((p) => p.viewCount));
    const revenue = campaign
      ? computePayout(totalViews, allLinkedPosts, campaign)
      : null;

    return NextResponse.json({
      id: unified.id,
      description: firstPost.caption,
      hashtags: null,
      firstComment: null,
      status: "PUBLISHED",
      scheduledAt: firstPost.postedAt.toISOString(),
      createdAt: firstPost.postedAt.toISOString(),
      video: null,
      campaign: campaign ? { id: campaign.id, name: campaign.name, color: campaign.color, paymentPerVideo: campaign.paymentPerVideo, viewBonuses: campaign.viewBonuses } : null,
      targets,
      logs: [],
      totalViews,
      revenue,
      videoUrl: null,
      _type: "synced",
    });
  }

  // Try as standalone PlatformPost.
  // CRITICAL: ownership filter must be in the WHERE clause — never query first
  // and check ownership after, that leaks one DB roundtrip and risks TypeError
  // if connectedAccount happens to be missing.
  const platformPost = await prisma.platformPost.findFirst({
    where: {
      id,
      connectedAccount: { userId },
    },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      paymentPerVideoSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      manualEarningsOverride: true,
      connectedAccount: {
        select: {
          id: true,
          platform: true,
          username: true,
          userId: true,
          campaign: {
            select: {
              id: true,
              name: true,
              color: true,
              paymentPerVideo: true,
              viewBonuses: true,
              viewBonusMode: true,
            },
          },
        },
      },
    },
  });

  if (platformPost) {
    const campaign = platformPost.connectedAccount.campaign;

    const targets = [{
      id: platformPost.id,
      platformPostId: platformPost.platformPostId,
      status: "PUBLISHED",
      publishedAt: platformPost.postedAt.toISOString(),
      viewCount: platformPost.viewCount,
      connectedAccount: {
        platform: platformPost.connectedAccount.platform,
        username: platformPost.connectedAccount.username,
      },
      metrics: {
        viewCount: platformPost.viewCount,
        likeCount: platformPost.likeCount,
        commentCount: platformPost.commentCount,
        mediaUrl: platformPost.mediaUrl,
      },
    }];

    const revenue = campaign
      ? computePayout(platformPost.viewCount, [platformPost], campaign)
      : null;

    return NextResponse.json({
      id: platformPost.id,
      description: platformPost.caption,
      hashtags: null,
      firstComment: null,
      status: "PUBLISHED",
      scheduledAt: platformPost.postedAt.toISOString(),
      createdAt: platformPost.postedAt.toISOString(),
      video: null,
      campaign: campaign ? { id: campaign.id, name: campaign.name, color: campaign.color, paymentPerVideo: campaign.paymentPerVideo, viewBonuses: campaign.viewBonuses } : null,
      targets,
      logs: [],
      totalViews: platformPost.viewCount,
      revenue,
      videoUrl: null,
      _type: "synced",
    });
  }

  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

// ─── PATCH ────────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const isReschedule = post.status === "FAILED";

  // Rescheduling a FAILED post re-enqueues a publish job, so gate it behind
  // the same posting check as POST /api/posts. Plain edits to SCHEDULED /
  // PENDING_APPROVAL posts (caption tweaks etc.) don't trigger a new publish
  // and stay open.
  if (isReschedule) {
    const adminRole = (session?.user as { adminRole?: string } | undefined)?.adminRole;
    const email = session?.user?.email;
    const targets = await prisma.postTarget.findMany({
      where: { scheduledPostId: id },
      select: { connectedAccountId: true },
    });
    const gateFail = await gatePostingForAccounts({
      adminRole,
      email,
      connectedAccountIds: targets.map((t) => t.connectedAccountId),
    });
    if (gateFail) return gateFail;
  }
  const editableStatuses = ["SCHEDULED", "FAILED", "PENDING_APPROVAL"];
  if (!editableStatuses.includes(post.status)) {
    return NextResponse.json(
      { error: post.status === "PUBLISHING"
        ? "This post is currently being published and cannot be edited"
        : "Only scheduled, pending, or failed posts can be edited" },
      { status: 409 }
    );
  }

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { description, hashtags, script, scheduledAt, videoId, postToAccountIds, status: nextStatus, pipelineStage } = parsed.data;
  const newDate = scheduledAt ? new Date(scheduledAt) : undefined;

  // Mirror the create-flow buffer logic: posts awaiting approval need 5 min
  // for reviewers; everything else (already-approved SCHEDULED, FAILED reschedule)
  // only needs ~30 sec for the queue to pick up.
  const isPendingApproval = post.status === "PENDING_APPROVAL";
  const minBufferMs = isPendingApproval ? 5 * 60 * 1000 : 30 * 1000;
  const minBufferLabel = isPendingApproval ? "5 minutes" : "30 seconds";
  if (newDate && newDate.getTime() - Date.now() < minBufferMs) {
    return NextResponse.json(
      { error: `Posts must be scheduled at least ${minBufferLabel} in the future` },
      { status: 400 }
    );
  }

  // Rescheduling a failed post requires a new date
  if (isReschedule && !newDate) {
    return NextResponse.json(
      { error: "A new scheduledAt is required when rescheduling a failed post" },
      { status: 400 }
    );
  }

  // Validate video ownership if replacing
  if (videoId) {
    const video = await prisma.video.findFirst({
      where: { id: videoId, userId: userId! },
    });
    if (!video) {
      return NextResponse.json({ error: "Video not found" }, { status: 404 });
    }
  }

  const updated = await prisma.scheduledPost.update({
    where: { id },
    data: {
      ...(description ? { description } : {}),
      ...(hashtags !== undefined ? { hashtags: hashtags ?? null } : {}),
      ...(script !== undefined ? { script: script ?? null } : {}),
      ...(newDate ? { scheduledAt: newDate } : {}),
      ...(videoId ? { videoId } : {}),
      // Manual status override from Stages planner — zod-restricted to
      // SCHEDULED / PENDING_APPROVAL / CANCELLED so users can't force
      // PUBLISHED etc. Reschedule path still sets SCHEDULED below; it
      // takes precedence over a passed-in status to avoid contradictory
      // intents on the same request.
      ...(nextStatus && !isReschedule ? { status: nextStatus } : {}),
      // Pipeline stage marker (Stages planner view). Independent of
      // status — purely a content-creation workflow tag.
      ...(pipelineStage !== undefined ? { pipelineStage } : {}),
      // Reset status to SCHEDULED when rescheduling a failed post
      ...(isReschedule ? { status: "SCHEDULED" } : {}),
    },
  });

  // Update post targets (accounts) if provided
  if (postToAccountIds) {
    // Verify all accounts belong to the authenticated user
    const ownedAccounts = await prisma.connectedAccount.findMany({
      where: { id: { in: postToAccountIds }, userId: userId! },
      select: { id: true },
    });
    if (ownedAccounts.length !== postToAccountIds.length) {
      return NextResponse.json({ error: "One or more accounts not found" }, { status: 400 });
    }

    // Remove old targets
    await prisma.postTarget.deleteMany({
      where: { scheduledPostId: id },
    });
    // Create new targets
    for (const accountId of postToAccountIds) {
      await prisma.postTarget.create({
        data: {
          scheduledPostId: id,
          connectedAccountId: accountId,
          status: updated.status,
        },
      });
    }
  }

  // Reset failed targets back to SCHEDULED when rescheduling
  if (isReschedule && !postToAccountIds) {
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: id, status: "FAILED" },
      data: { status: "SCHEDULED" },
    });
  }

  // If the time changed, (re)schedule the BullMQ job
  // Only enqueue if the post is SCHEDULED (not PENDING_APPROVAL — that gets enqueued on approval)
  if (newDate && (updated.status === "SCHEDULED" || isReschedule)) {
    try {
      // Try removing existing job (may not exist or may be active)
      const job = await postQueue.getJob(`post-${id}`);
      if (job) await job.remove();
    } catch {
      // Job may not exist or be active — that's fine, publishJobId mismatch will abort it
    }

    // Use a versioned jobId so stale active jobs detect the mismatch and abort
    const newJobId = `post-${id}-${Date.now()}`;
    await prisma.scheduledPost.update({
      where: { id },
      data: { publishJobId: newJobId },
    });

    const delayMs = Math.max(0, newDate.getTime() - Date.now());
    await postQueue.add(
      "publish-post",
      { scheduledPostId: id },
      { delay: delayMs, jobId: newJobId }
    );

    // Cancel any running warmup sessions for this post
    const runningWarmups = await prisma.engagementSession.findMany({
      where: { scheduledPostId: id, status: { in: ["PENDING", "RUNNING"] } },
    });
    if (runningWarmups.length > 0) {
      await prisma.engagementSession.updateMany({
        where: { id: { in: runningWarmups.map((s) => s.id) } },
        data: { status: "CANCELLED" },
      });
    }
  }

  // Notify SSE subscribers of the update
  publishPostEvent(id, {
    status: updated.status,
    ...(newDate ? { scheduledAt: newDate.toISOString() } : {}),
  });

  return NextResponse.json(updated);
}

// ─── DELETE ───────────────────────────────────────────────────────────────────

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      video: { select: { id: true, storagePath: true } },
      engagementSessions: { select: { id: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Remove queued publish job (non-fatal if Redis is down)
  try {
    const publishJob = await postQueue.getJob(`post-${id}`);
    if (publishJob) await publishJob.remove();
  } catch (err) {
    console.warn(`[posts] Failed to remove publish job for ${id}:`, err);
  }

  // Remove queued engagement jobs (non-fatal)
  for (const session of post.engagementSessions) {
    try {
      const preJob = await engagementQueue.getJob(`engagement-pre-${session.id}`);
      if (preJob) await preJob.remove();
      const postJob = await engagementQueue.getJob(`engagement-post-${session.id}`);
      if (postJob) await postJob.remove();
    } catch (err) {
      console.warn(`[posts] Failed to remove engagement job for ${session.id}:`, err);
    }
  }

  // Delete the post — cascades to targets, logs, approval records
  await prisma.scheduledPost.delete({ where: { id } });

  // Then delete the video from storage and database
  if (post.video) {
    try {
      await deleteStorageObject(post.video.storagePath);
    } catch (err) {
      console.error(`[posts] Failed to delete storage object ${post.video.storagePath}:`, err);
    }
    await prisma.video.delete({ where: { id: post.video.id } }).catch(() => {
      // Video may already be gone if cascade fired
    });
  }

  return NextResponse.json({ success: true });
}
