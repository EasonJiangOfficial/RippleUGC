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
import { ULTRA_MANAGED_PLAN } from "@/lib/ultra/managed";
import {
  localDayWindowUtc,
  slotScheduledAtUtc,
  isCampaignEligibleForDay,
} from "@/lib/posts/ensure-daily-rows";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { clampScript, stripHashtags } from "@/lib/posts/constants";
import { linkReferenceVideo } from "@/lib/posts/reference-video";
import { mintUltraScriptPostId } from "@/lib/editor/pool";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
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
import { isSlotConflictError } from "@/lib/ultra/snap-schedule";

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
  /** Campaigns whose processing threw and were isolated (loop continued). */
  campaignsFailed: number;
  /**
   * Genuine per-slot create failures isolated WITHIN a campaign's day (the loop
   * moved on to the remaining deficit slots instead of aborting the whole day).
   * Each is alerted for triage.
   */
  slotsFailed: number;
  /**
   * Per-slot (campaignId, scheduledAt) slot-unique collisions — a benign race the
   * advisory lock/DB backstop caught. Counted distinctly (NOT alerted as an
   * unhandled error) and skipped; the loop continues.
   */
  slotConflicts: number;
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
}): Promise<{
  created: number;
  emailed: boolean;
  skippedNoInspiration: boolean;
  slotsFailed: number;
  slotConflicts: number;
}> {
  const { userId, campaign, today, now, dayKey } = args;
  // Per-slot outcome counters (a genuine failure and a benign slot-collision are
  // reported distinctly in the run summary — W3).
  let slotsFailed = 0;
  let slotConflicts = 0;
  const noRows = { created: 0, emailed: false, skippedNoInspiration: false, slotsFailed: 0, slotConflicts: 0 };
  const tzOffsetMinutes = 0;
  const window = localDayWindowUtc(today, tzOffsetMinutes);
  if (window === null) return noRows;
  if (!isCampaignEligibleForDay(campaign.createdAt, window)) {
    return noRows;
  }

  const droppedToday = await prisma.scheduledPost.count({
    where: droppedTodayCountWhere(userId, campaign.id, window),
  });
  const deficit = Math.max(0, campaign.dailyVideos - droppedToday);
  if (deficit === 0) return noRows;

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
    return { created: 0, emailed: false, skippedNoInspiration: true, slotsFailed: 0, slotConflicts: 0 };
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
    return { created: 0, emailed: false, skippedNoInspiration: true, slotsFailed: 0, slotConflicts: 0 };
  }

  let created = 0;
  const offsetBase = Date.now() % 1_000_000;
  for (let slot = 0; slot < picks.length; slot++) {
    // Per-slot isolation (W3): one slot's throw (a slot-unique collision, a
    // deleted reference row, a transient write error) must NOT abort the loop and
    // silently skip the campaign's REMAINING deficit slots. Each iteration is
    // self-contained → log + classify + count + continue to the next slot.
    try {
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
      // Strip hashtags to match the owner's manual-attach caption decision
      // (reference-video.ts auto-fill). stripHashtags only trims/shrinks, so the
      // 2200 bound still holds; a hashtag-only caption strips to "" and is caught
      // by the `!script && !description` guard below.
      const description = stripHashtags(captionTextFromVideo(video)).slice(0, 2200);
      if (!script && !description) continue;

      // Mint the id with a genuinely-unique 6-char RUGC prefix. The Drive READY
      // importer resolves a file to its row via `id startsWith <code>`
      // (lib/drive/ready-import.ts), so a plain cuid's ~46s time-bucket prefix
      // collided every same-drop row onto one code and HELD every READY file.
      const id = await mintUltraScriptPostId();
      // Script-drop rows are created UNFLAGGED (vaGridManaged defaults false): a
      // script row does NOT enter the managed scheduling protocol until its FIRST
      // dispatch, which stamps the flag on its atomic PENDING_APPROVAL→SCHEDULED
      // claim. So it is NOT constrained by the partial slot-unique index at create
      // time — this is what removes the daily drop's P2002 exposure entirely (a
      // routine same-instant collision no longer aborts the drop).
      const post = await prisma.scheduledPost.create({
        data: {
          id,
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

      // Atomicity (W3): the create + reference-video link is one logical unit.
      // linkReferenceVideo runs on the top-level client (it needs the committed
      // row), so on a link failure we COMPENSATE — delete the just-created row so
      // a script row is NEVER persisted without its reference video (an orphan the
      // deficit count would treat as filled). The link's only writes are columns
      // on THIS row, so deleting it rolls the whole slot back; then rethrow to the
      // per-slot classifier below.
      try {
        await linkReferenceVideo(
          post.id,
          ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
          video.id,
          userId,
        );
      } catch (linkErr) {
        await prisma.scheduledPost
          .delete({ where: { id: post.id } })
          .catch((delErr) => {
            console.error(
              `[ultra-script-drop] compensation delete failed for orphan ${post.id} after a link error — manual cleanup may be needed:`,
              delErr,
            );
          });
        throw linkErr;
      }
      created += 1;
    } catch (err) {
      if (isSlotConflictError(err)) {
        // Benign race: the slot-unique index (campaignId, scheduledAt) caught an
        // exact-instant collision. Distinct, WARN-level signal — NEVER a
        // WORKER_UNHANDLED_ERROR alert. Count it apart, fire a DISTINCT WARN alert
        // (entity-scoped per campaign so it dedupes), and move to the next slot.
        // After W1 narrowed the index to vaGridManaged rows, a script row (created
        // UNFLAGGED) can no longer hit this in prod — kept as defensive
        // classification so a future flagged-at-create regression stays visible.
        slotConflicts += 1;
        console.warn(
          `[ultra-script-drop] slot ${slot} for campaign ${campaign.id} hit the slot-unique index (instant already occupied) — skipping this slot:`,
          err instanceof Error ? err.message : err,
        );
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.ULTRA_SLOT_CONFLICT,
          message: `Ultra script-drop slot ${slot} for campaign ${campaign.name} hit the slot-unique index (instant already occupied) — skipped, loop continued.`,
          error: err,
          entityType: "campaign",
          entityId: campaign.id,
        });
        continue;
      }
      // Genuine per-slot failure: isolate it, alert for triage (entity-scoped per
      // campaign so it dedupes), and continue to the remaining deficit slots.
      slotsFailed += 1;
      console.error(
        `[ultra-script-drop] slot ${slot} for campaign ${campaign.id} failed — continuing:`,
        err,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Ultra script-drop slot ${slot} failed for campaign ${campaign.name}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
        entityType: "campaign",
        entityId: campaign.id,
      });
      continue;
    }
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

  return { created, emailed, skippedNoInspiration: false, slotsFailed, slotConflicts };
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
    where: { plan: ULTRA_MANAGED_PLAN },
    select: {
      id: true,
      email: true,
      name: true,
      campaigns: {
        where: {
          isMaster: false,
          archivedAt: null,
          dailyVideos: { gt: 0 },
          // Eligibility keys on the creator's ULTRA plan (above), never the
          // campaign's brand shape. The retired `OR: [{ brandId: null },
          // { brand.orgType not COMMUNITY }]` predicate is GONE so an Ultra
          // creator's OWN (brand-null) AND COMMUNITY campaigns drop scripts too,
          // matching the debranded downstream seams (pool-mint, VA queue,
          // dispatch). Only the non-brand campaign-eligibility guards remain.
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
    campaignsFailed: 0,
    slotsFailed: 0,
    slotConflicts: 0,
  };

  for (const user of ultraUsers) {
    if (user.campaigns.length === 0) continue;
    summary.creators += 1;
    for (const campaign of user.campaigns) {
      summary.campaigns += 1;
      // Per-campaign isolation: a single creator's throw (a transient DB error,
      // a deleted reference row, etc.) must NOT abort the loop and zero out the
      // day for every LATER creator. Alert per failure (entity-scoped so it
      // dedupes per campaign) and continue — mirrors the dispatch never-throws
      // isolation pattern. recordAlert is contractually non-throwing.
      try {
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
        summary.slotsFailed += result.slotsFailed;
        summary.slotConflicts += result.slotConflicts;
      } catch (err) {
        summary.campaignsFailed += 1;
        console.error(
          `[ultra-script-drop] campaign ${campaign.id} failed — continuing:`,
          err,
        );
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: `Ultra script-drop failed for campaign ${campaign.name}: ${
            err instanceof Error ? err.message : String(err)
          }`,
          error: err,
          entityType: "campaign",
          entityId: campaign.id,
        });
      }
    }
  }

  return summary;
}
