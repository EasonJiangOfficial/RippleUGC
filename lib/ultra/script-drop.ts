/**
 * Ultra daily script-drop engine — creates real planner rows with scripts +
 * reference videos for ULTRA creators.
 *
 * Called by worker/ultra-script-drop.ts under a distributed cron lock. Uses
 * `ScheduledPost.ultraScriptDroppedAt` as the provenance marker so deficit
 * counting never collides with manually-created rows.
 */
import { ReferenceVideoType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  localDayWindowUtc,
  slotScheduledAtUtc,
  isCampaignEligibleForDay,
} from "@/lib/posts/ensure-daily-rows";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { clampScript } from "@/lib/posts/constants";
import { linkReferenceVideo } from "@/lib/posts/reference-video";
import { listCampaignInspirationSourcesFromTargets } from "@/lib/refresh/inspiration-read";
import { enqueueEmail } from "@/lib/email/outbox";
import {
  buildUltraScriptDropEmail,
  ultraScriptDropMessageKey,
} from "@/lib/email/ultra-script-drop";
import { adminRecipients } from "@/lib/admin-recipients";
import { emailShell } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import {
  rankInspirationVideos,
  captionTextFromVideo,
  scriptTextFromVideo,
  type RankableInspirationVideo,
} from "@/lib/ultra/rank-inspiration-videos";

/** UTC `YYYY-MM-DD` for the worker's daily window. */
export function utcTodayString(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Compact day key for email idempotency (`yyyyMMdd`). */
export function utcDayKey(now: Date = new Date()): string {
  return utcTodayString(now).replace(/-/g, "");
}

export interface UltraScriptDropSummary {
  creators: number;
  campaigns: number;
  rowsCreated: number;
  emailsEnqueued: number;
  skippedNoInspiration: number;
}

interface InspirationVideoRow {
  readonly id: string;
  readonly caption: string | null;
  readonly transcript: string | null;
  readonly viewCount: number;
  readonly postedAt: Date;
}

function mapSourceVideos(
  sources: Awaited<ReturnType<typeof listCampaignInspirationSourcesFromTargets>>,
): InspirationVideoRow[] {
  const seen = new Set<string>();
  const out: InspirationVideoRow[] = [];
  for (const source of sources) {
    for (const video of source.videos) {
      if (seen.has(video.id)) continue;
      seen.add(video.id);
      out.push({
        id: video.id,
        caption: video.caption,
        transcript: video.transcript,
        viewCount: video.viewCount,
        postedAt: video.postedAt,
      });
    }
  }
  return out;
}

async function loadCampaignInspirationVideos(
  campaignId: string,
): Promise<InspirationVideoRow[]> {
  const sources = await listCampaignInspirationSourcesFromTargets(campaignId);
  return mapSourceVideos(sources);
}

/** Brand fallback: union inspiration from sibling campaigns under the same brand. */
async function loadBrandFallbackVideos(
  brandId: string,
  excludeCampaignId: string,
): Promise<InspirationVideoRow[]> {
  const links = await prisma.campaignRefreshLink.findMany({
    where: {
      campaign: {
        brandId,
        archivedAt: null,
        id: { not: excludeCampaignId },
      },
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: {
      target: {
        include: {
          publicCreator: {
            include: { videos: { orderBy: { postedAt: "desc" } } },
          },
        },
      },
    },
  });

  const seen = new Set<string>();
  const out: InspirationVideoRow[] = [];
  for (const link of links) {
    const pc = link.target.publicCreator;
    if (!pc) continue;
    for (const video of pc.videos) {
      if (seen.has(video.id)) continue;
      seen.add(video.id);
      out.push({
        id: video.id,
        caption: video.caption,
        transcript: video.transcript,
        viewCount: video.viewCount,
        postedAt: video.postedAt,
      });
    }
  }
  return out;
}

async function notifyAdminsNoInspiration(args: {
  campaignId: string;
  campaignName: string;
  creatorEmail: string | null;
  dayKey: string;
}): Promise<void> {
  const recipients = await adminRecipients();
  if (recipients.length === 0) return;
  const inner = [
    `<p>Ultra script-drop could not run for campaign <strong>${escapeHtml(args.campaignName)}</strong> (${escapeHtml(args.campaignId)}).</p>`,
    `<p style="color:#6b7280;margin:0;">Creator: ${escapeHtml(args.creatorEmail ?? "unknown")}. No inspiration videos with a transcript or caption were found on the campaign or its brand fallback.</p>`,
  ].join("");
  const html = emailShell(inner);
  for (const to of recipients) {
    await enqueueEmail({
      messageKey: `ultra-script-no-inspiration:${args.campaignId}:${args.dayKey}:${to}`,
      to,
      subject: `Ultra script-drop skipped — ${args.campaignName}`,
      html,
    });
  }
}

async function usedReferenceIdsToday(
  userId: string,
  campaignId: string,
  window: { startUtc: Date; endUtc: Date },
): Promise<Set<string>> {
  const rows = await prisma.scheduledPost.findMany({
    where: {
      userId,
      campaignId,
      ultraScriptDroppedAt: { gte: window.startUtc, lt: window.endUtc },
      referenceVideoId: { not: null },
    },
    select: { referenceVideoId: true },
  });
  return new Set(
    rows
      .map((r) => r.referenceVideoId)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
}

/**
 * Prisma `where` for TODAY's already-dropped count that the deficit is measured
 * against. Inc 5b: LATE rows (unfilmed past their VA-tz day end, `isLate=true`)
 * are EXCLUDED so yesterday's misses never consume today's quota — the deficit
 * refills to `dailyVideos` and the rollover doesn't eat the next day's drop.
 *
 * WHY this is load-bearing: script-drop windows are UTC (`tzOffsetMinutes=0`)
 * while LATE is decided at the VA-tz day end. A row dropped at e.g. 02:00 UTC
 * (prior-evening Pacific) whose Pacific film day ends at 08:00 UTC gets marked
 * LATE by the ~5-min sweep yet its `ultraScriptDroppedAt` still falls inside
 * TODAY's UTC window — so without `isLate: false` it is double-counted here and
 * silently steals a slot from today's drop.
 *
 * Exported so the exclusion is unit-testable without spinning the whole drop.
 */
export function droppedTodayCountWhere(
  userId: string,
  campaignId: string,
  window: { startUtc: Date; endUtc: Date },
): {
  userId: string;
  campaignId: string;
  ultraScriptDroppedAt: { gte: Date; lt: Date };
  isLate: false;
} {
  return {
    userId,
    campaignId,
    ultraScriptDroppedAt: { gte: window.startUtc, lt: window.endUtc },
    isLate: false,
  };
}

async function processCampaign(args: {
  userId: string;
  userEmail: string | null;
  userName: string | null;
  campaign: {
    id: string;
    name: string;
    dailyVideos: number;
    createdAt: Date;
    brandId: string | null;
  };
  today: string;
  now: Date;
  dayKey: string;
}): Promise<{ created: number; emailed: boolean; skippedNoInspiration: boolean }> {
  const { userId, campaign, today, now, dayKey } = args;
  const tzOffsetMinutes = 0;
  const window = localDayWindowUtc(today, tzOffsetMinutes);
  if (window === null) return { created: 0, emailed: false, skippedNoInspiration: false };
  if (!isCampaignEligibleForDay(campaign.createdAt, window)) {
    return { created: 0, emailed: false, skippedNoInspiration: false };
  }

  const droppedToday = await prisma.scheduledPost.count({
    where: droppedTodayCountWhere(userId, campaign.id, window),
  });
  const deficit = Math.max(0, campaign.dailyVideos - droppedToday);
  if (deficit === 0) return { created: 0, emailed: false, skippedNoInspiration: false };

  let videos = await loadCampaignInspirationVideos(campaign.id);
  if (videos.length === 0 && campaign.brandId) {
    videos = await loadBrandFallbackVideos(campaign.brandId, campaign.id);
  }
  if (videos.length === 0) {
    await notifyAdminsNoInspiration({
      campaignId: campaign.id,
      campaignName: campaign.name,
      creatorEmail: args.userEmail,
      dayKey,
    });
    return { created: 0, emailed: false, skippedNoInspiration: true };
  }

  const excludeIds = await usedReferenceIdsToday(userId, campaign.id, window);
  const picks = rankInspirationVideos(videos, excludeIds, deficit, now);
  if (picks.length === 0) {
    await notifyAdminsNoInspiration({
      campaignId: campaign.id,
      campaignName: campaign.name,
      creatorEmail: args.userEmail,
      dayKey,
    });
    return { created: 0, emailed: false, skippedNoInspiration: true };
  }

  let created = 0;
  const offsetBase = Date.now() % 1_000_000;
  for (let slot = 0; slot < picks.length; slot++) {
    const video = picks[slot] as RankableInspirationVideo;
    const scheduledAt = slotScheduledAtUtc(
      today,
      droppedToday + slot,
      campaign.dailyVideos,
      tzOffsetMinutes,
    );
    if (scheduledAt === null) continue;

    const rawScript = scriptTextFromVideo(video);
    const script = rawScript ? clampScript(rawScript) : null;
    const description = captionTextFromVideo(video).slice(0, 2200);
    if (!script && !description) continue;

    const post = await prisma.scheduledPost.create({
      data: {
        userId,
        campaignId: campaign.id,
        description,
        script,
        scheduledAt,
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
        ultraScriptDroppedAt: now,
        sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + slot,
      },
    });

    await linkReferenceVideo(
      post.id,
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      video.id,
      userId,
    );
    created += 1;
  }

  let emailed = false;
  if (created > 0 && args.userEmail) {
    const { subject, html } = buildUltraScriptDropEmail({
      creatorName: args.userName,
      campaignName: campaign.name,
      scriptCount: created,
    });
    await enqueueEmail({
      messageKey: ultraScriptDropMessageKey(userId, campaign.id, dayKey),
      to: args.userEmail,
      subject,
      html,
    });
    emailed = true;
  }

  return { created, emailed, skippedNoInspiration: false };
}

/**
 * Drop today's Ultra scripts for every ULTRA creator with active campaigns.
 */
export async function runUltraScriptDrop(
  now: Date = new Date(),
): Promise<UltraScriptDropSummary> {
  const today = utcTodayString(now);
  const dayKey = utcDayKey(now);

  const ultraUsers = await prisma.user.findMany({
    where: { plan: "ULTRA" },
    select: {
      id: true,
      email: true,
      name: true,
      campaigns: {
        where: {
          isMaster: false,
          archivedAt: null,
          dailyVideos: { gt: 0 },
          OR: [
            { brandId: null },
            { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } },
          ],
        },
        select: {
          id: true,
          name: true,
          dailyVideos: true,
          createdAt: true,
          brandId: true,
        },
      },
    },
  });

  const summary: UltraScriptDropSummary = {
    creators: 0,
    campaigns: 0,
    rowsCreated: 0,
    emailsEnqueued: 0,
    skippedNoInspiration: 0,
  };

  for (const user of ultraUsers) {
    if (user.campaigns.length === 0) continue;
    summary.creators += 1;
    for (const campaign of user.campaigns) {
      summary.campaigns += 1;
      const result = await processCampaign({
        userId: user.id,
        userEmail: user.email,
        userName: user.name,
        campaign,
        today,
        now,
        dayKey,
      });
      summary.rowsCreated += result.created;
      if (result.emailed) summary.emailsEnqueued += 1;
      if (result.skippedNoInspiration) summary.skippedNoInspiration += 1;
    }
  }

  return summary;
}
