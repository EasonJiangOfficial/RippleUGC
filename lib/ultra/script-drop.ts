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
import { createScheduledPostRow } from "@/lib/scheduling/create";
import {
  MANAGED_CREATOR_WHERE,
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
} from "@/lib/va/managed-creator";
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
  selectFromTieredPools,
  captionTextFromVideo,
  scriptTextFromVideo,
} from "@/lib/ultra/rank-inspiration-videos";
import { isSlotConflictError } from "@/lib/ultra/snap-schedule";
import { extractHook } from "@/lib/inspiration/enrich";
import {
  generatePersonalizedScript,
  hasOpenAIKey,
  MAX_LLM_GENERATIONS_PER_RUN,
  type ScriptGenerationFormat,
} from "@/lib/ultra/generate-script";

/**
 * Ultra viral-script P1 — 90-day per-creator dedupe window (fixes G3: the
 * prior "already used" exclusion only looked at TODAY, so a small linked
 * pool visibly repeated the same reference video day after day). Scoped by
 * `userId` ONLY (not `campaignId`) — a creator with two Ultra campaigns must
 * not get the same example video from either.
 */
export const DEDUPE_WINDOW_DAYS = 90;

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
  /** Which reference-video table this row came from (linkReferenceVideo needs it). */
  readonly referenceVideoType: ReferenceVideoType;
  /**
   * Set when this video came from the P1 niche-viral-pool tier AND its
   * enriched `format` label matched a currently-published TrendingFormat for
   * the campaign's niche. Null for every tier-1/tier-2 pick.
   */
  readonly trendingFormatId: string | null;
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
        referenceVideoType: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
        trendingFormatId: null,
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
        referenceVideoType: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
        trendingFormatId: null,
      });
    }
  }
  return out;
}

/**
 * Ultra viral-script P1, tier 3 (fixes G1/G6 — "the viral-format machinery is
 * not wired in" / cold-start empty pool): the durable niche-matched viral
 * pool. Draws from BOTH enriched corpora the discovery pipeline already
 * ranks — TrendVideo (niche-wide) and PublicCreatorVideo (via the parent
 * creator's `popularNicheId`) — requiring a transcript (not a caption
 * fallback; this tier is scoped to real enrichment output, per plan §3.1).
 *
 * TrendingFormat-aware: when a candidate's enriched `format` label matches a
 * currently-PUBLISHED TrendingFormat linked to this niche, that format's id
 * is stamped as provenance (`trendingFormatId`) for P3's "why this works"
 * surfacing — see `publishedFormatNameMap`.
 *
 * NOTE (plan drift, logged in the PR report): the plan's §3.1(a) also names
 * `TrendingFormatExampleVideo` rows as a tier-3 source. That table has no
 * `transcript` column (fetched async, metadata-only) and there is no third
 * `ReferenceVideoType` variant for it — linking one as a reference video
 * would require a schema enum change + a new linkReferenceVideo branch. That
 * is out of P1's "pool + dedupe" scope; this tier instead implements §3.1(b)
 * (the general enriched pool filtered by niche affinity) and reaches
 * format-awareness via the label-match provenance above.
 */
async function loadNicheViralPoolVideos(nicheId: string): Promise<InspirationVideoRow[]> {
  const [trendVideos, creatorVideos, formatMap] = await Promise.all([
    prisma.trendVideo.findMany({
      where: { nicheId, unEnrichable: false, transcript: { not: null } },
      select: {
        id: true,
        caption: true,
        transcript: true,
        viewCount: true,
        postedAt: true,
        format: true,
      },
    }),
    prisma.publicCreatorVideo.findMany({
      where: {
        creator: { popularNicheId: nicheId },
        retiredAt: null,
        transcript: { not: null },
      },
      select: {
        id: true,
        caption: true,
        transcript: true,
        viewCount: true,
        postedAt: true,
        format: true,
      },
    }),
    publishedFormatNameMap(nicheId),
  ]);

  const seen = new Set<string>();
  const out: InspirationVideoRow[] = [];
  const rows: Array<{
    id: string;
    caption: string | null;
    transcript: string | null;
    viewCount: number;
    postedAt: Date;
    format: string | null;
    referenceVideoType: ReferenceVideoType;
  }> = [
    ...trendVideos.map((v) => ({ ...v, referenceVideoType: ReferenceVideoType.TREND_VIDEO })),
    ...creatorVideos.map((v) => ({
      ...v,
      referenceVideoType: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
    })),
  ];
  for (const v of rows) {
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    const formatKey = v.format?.trim().toLowerCase();
    out.push({
      id: v.id,
      caption: v.caption,
      transcript: v.transcript,
      viewCount: v.viewCount,
      postedAt: v.postedAt,
      referenceVideoType: v.referenceVideoType,
      trendingFormatId: formatKey ? (formatMap.get(formatKey) ?? null) : null,
    });
  }
  return out;
}

/**
 * Currently-published TrendingFormat names → id for a niche, normalised
 * (trim + lowercase) so a case/whitespace-insensitive label match against
 * TrendVideo/PublicCreatorVideo's LLM-classified `format` string still hits.
 */
async function publishedFormatNameMap(nicheId: string): Promise<Map<string, string>> {
  const links = await prisma.trendingFormatNiche.findMany({
    where: { nicheId, format: { isPublished: true } },
    select: { formatId: true, format: { select: { name: true } } },
  });
  const map = new Map<string, string>();
  for (const link of links) {
    map.set(link.format.name.trim().toLowerCase(), link.formatId);
  }
  return map;
}

/**
 * Ultra viral-script P1: whether a video/reference row has ever been
 * dropped for this CREATOR (across ALL their campaigns) within the last
 * `DEDUPE_WINDOW_DAYS` days. Fixes G3 — the prior TODAY-only exclusion let
 * the same top-scoring video repeat day after day until its recency decay
 * pushed it down. Scoped by `userId` only (NOT `campaignId`) so a creator
 * running two Ultra campaigns never gets the same example video from either.
 */
async function usedReferenceIdsWithinWindow(
  userId: string,
  since: Date,
): Promise<Set<string>> {
  const rows = await prisma.scheduledPost.findMany({
    where: {
      userId,
      ultraScriptDroppedAt: { gte: since },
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

/** Start of the rolling `DEDUPE_WINDOW_DAYS`-day dedupe window, relative to `now`. */
export function dedupeWindowStart(now: Date, windowDays: number = DEDUPE_WINDOW_DAYS): Date {
  return new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
}

async function notifyAdminsNoInspiration(args: {
  campaignId: string;
  campaignName: string;
  creatorEmail: string | null;
  dayKey: string;
  /** Distinguishes "nothing was ever linked" from "the pool exists but every
   *  candidate has been used in the last 90 days" — plan §7 CONCERNS calls
   *  out that the skip semantics must change with the cross-day dedupe. */
  reason: "no-pool" | "pool-exhausted";
}): Promise<void> {
  const recipients = await adminRecipients();
  if (recipients.length === 0) return;
  const detail =
    args.reason === "pool-exhausted"
      ? "Inspiration videos were found on the campaign, its brand fallback, and/or the niche viral pool, but every candidate has already been used for this creator within the last 90 days."
      : "No inspiration videos with a transcript or caption were found on the campaign, its brand fallback, or the niche viral pool.";
  const inner = [
    `<p>Ultra script-drop could not run for campaign <strong>${escapeHtml(args.campaignName)}</strong> (${escapeHtml(args.campaignId)}).</p>`,
    `<p style="color:#6b7280;margin:0;">Creator: ${escapeHtml(args.creatorEmail ?? "unknown")}. ${escapeHtml(detail)}</p>`,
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
    /** Ultra viral-script P2 — LLM campaign-context input (§3.3). Optional so
     *  callers/tests that predate P2 still type-check. */
    description?: string | null;
    dailyVideos: number;
    createdAt: Date;
    brandId: string | null;
    /** Ultra viral-script P1 tier-3 gate — niche viral pool needs a niche. */
    nicheId: string | null;
  };
  today: string;
  now: Date;
  dayKey: string;
  /**
   * Ultra viral-script P2 — shared per-RUN LLM generation budget (§ BUDGET
   * CAP). One object created once in `runUltraScriptDrop` and threaded
   * through every campaign/slot in that run so the cap is enforced across
   * the WHOLE run, not per campaign.
   */
  llmBudget: { count: number; cap: number };
}): Promise<{
  created: number;
  emailed: boolean;
  skippedNoInspiration: boolean;
  slotsFailed: number;
  slotConflicts: number;
}> {
  const { userId, campaign, today, now, dayKey, llmBudget } = args;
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

  // Ultra viral-script P1 — three-tier durable candidate pool (plan §3.1):
  // 1) campaign-linked inspiration, 2) brand fallback, 3) NEW niche-matched
  // viral pool. Tiers are loaded LAZILY and cascade — a tier below is only
  // consulted when the ones above it can't fill the day's deficit (either
  // because it's empty, or because the 90-day dedupe ate too much of it).
  const excludeIds = await usedReferenceIdsWithinWindow(userId, dedupeWindowStart(now));

  const tier1 = await loadCampaignInspirationVideos(campaign.id);
  let picks = selectFromTieredPools([tier1], excludeIds, deficit, now);

  let tier2: InspirationVideoRow[] = [];
  if (picks.length < deficit && campaign.brandId) {
    tier2 = await loadBrandFallbackVideos(campaign.brandId, campaign.id);
    if (tier2.length > 0) {
      const chosenIds = new Set(picks.map((p) => p.id));
      const more = rankInspirationVideos(
        tier2,
        new Set([...excludeIds, ...chosenIds]),
        deficit - picks.length,
        now,
      );
      picks = [...picks, ...more];
    }
  }

  let tier3: InspirationVideoRow[] = [];
  if (picks.length < deficit && campaign.nicheId) {
    tier3 = await loadNicheViralPoolVideos(campaign.nicheId);
    if (tier3.length > 0) {
      const chosenIds = new Set(picks.map((p) => p.id));
      const more = rankInspirationVideos(
        tier3,
        new Set([...excludeIds, ...chosenIds]),
        deficit - picks.length,
        now,
      );
      picks = [...picks, ...more];
    }
  }

  const anyPoolVideos = tier1.length > 0 || tier2.length > 0 || tier3.length > 0;
  if (!anyPoolVideos) {
    await notifyAdminsNoInspiration({
      campaignId: campaign.id,
      campaignName: campaign.name,
      creatorEmail: args.userEmail,
      dayKey,
      reason: "no-pool",
    });
    return { created: 0, emailed: false, skippedNoInspiration: true, slotsFailed: 0, slotConflicts: 0 };
  }
  if (picks.length === 0) {
    // A pool existed (tier 1/2/3 had candidates) but the 90-day dedupe
    // excluded every one of them — distinct from "nothing was ever linked"
    // (plan §7 CONCERNS: the skip-email semantics must tell these apart).
    await notifyAdminsNoInspiration({
      campaignId: campaign.id,
      campaignName: campaign.name,
      creatorEmail: args.userEmail,
      dayKey,
      reason: "pool-exhausted",
    });
    return { created: 0, emailed: false, skippedNoInspiration: true, slotsFailed: 0, slotConflicts: 0 };
  }

  // Ultra viral-script P2 (§3.3) — LLM personalization context, computed
  // ONCE per campaign rather than per slot. Both lookups are gated on
  // `hasOpenAIKey()` so a drop with no OpenAI key configured touches neither
  // TrendingFormat nor ConnectedAccount for this purpose at all (matches the
  // "no key → zero LLM calls" contract one step further up the call chain).
  // Best-effort: a lookup failure logs and proceeds with less context rather
  // than failing the whole campaign — the LLM step itself is already
  // optional, so its inputs must be too.
  const formatMap = new Map<string, ScriptGenerationFormat>();
  let campaignPlatform: string | null = null;
  if (hasOpenAIKey()) {
    const uniqueFormatIds = [
      ...new Set(
        picks.map((p) => p.trendingFormatId).filter((id): id is string => !!id),
      ),
    ];
    if (uniqueFormatIds.length > 0) {
      try {
        const rows = await prisma.trendingFormat.findMany({
          where: { id: { in: uniqueFormatIds } },
          select: { id: true, name: true, description: true },
        });
        for (const row of rows) {
          formatMap.set(row.id, { name: row.name, description: row.description });
        }
      } catch (err) {
        console.warn(
          `[ultra-script-drop] format lookup for LLM personalization failed for campaign ${campaign.id} — proceeding without format context:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    try {
      const accounts = await prisma.connectedAccount.findMany({
        where: { userId, campaignId: campaign.id },
        select: { platform: true },
        distinct: ["platform"],
      });
      campaignPlatform = accounts.length > 0 ? accounts.map((a) => a.platform).join(", ") : null;
    } catch (err) {
      console.warn(
        `[ultra-script-drop] connected-account platform lookup for LLM personalization failed for campaign ${campaign.id} — proceeding without platform context:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  let created = 0;
  // Ultra viral-script P3 (creator surface) — the FIRST successfully-created
  // row's trendingFormatId this run, in slot order. Feeds the drop email's
  // "today's format" line below; purely additive bookkeeping, no effect on
  // which slots get created or what they contain.
  let firstCreatedFormatId: string | null = null;
  const offsetBase = Date.now() % 1_000_000;
  for (let slot = 0; slot < picks.length; slot++) {
    // Per-slot isolation (W3): one slot's throw (a slot-unique collision, a
    // deleted reference row, a transient write error) must NOT abort the loop and
    // silently skip the campaign's REMAINING deficit slots. Each iteration is
    // self-contained → log + classify + count + continue to the next slot.
    try {
      const video = picks[slot];
      const scheduledAt = slotScheduledAtUtc(
        today,
        droppedToday + slot,
        campaign.dailyVideos,
        tzOffsetMinutes,
      );
      if (scheduledAt === null) continue;

      const rawScript = scriptTextFromVideo(video);
      // Verbatim fallback — computed FIRST and unconditionally. Ultra
      // viral-script P2's LLM personalization (below) may override `script`/
      // `description`, but every failure mode (no key, HTTP error, timeout,
      // zod-invalid output, over budget-cap) leaves these exactly as they
      // are today: the row NEVER fails or gets skipped because the LLM did.
      let script = rawScript ? clampScript(rawScript) : null;
      // Strip hashtags to match the owner's manual-attach caption decision
      // (reference-video.ts auto-fill). stripHashtags only trims/shrinks, so the
      // 2200 bound still holds; a hashtag-only caption strips to "" and is caught
      // by the `!script && !description` guard below.
      let description = stripHashtags(captionTextFromVideo(video)).slice(0, 2200);
      if (!script && !description) continue;

      // Ultra viral-script P2 (§3.3) — attempt LLM personalization for this
      // row. `rawScript` is guaranteed non-null here (the guard above only
      // passes when it produced a non-empty script or description).
      let scriptModel: string | null = null;
      let scriptGeneratedAt: Date | null = null;
      if (hasOpenAIKey()) {
        if (llmBudget.count < llmBudget.cap) {
          llmBudget.count += 1;
          const generated = await generatePersonalizedScript(
            {
              transcript: rawScript ?? "",
              hook: extractHook(video.transcript, video.caption),
              format: video.trendingFormatId
                ? (formatMap.get(video.trendingFormatId) ?? null)
                : null,
              campaign: {
                name: campaign.name,
                description: campaign.description ?? null,
                platform: campaignPlatform,
                dailyVideos: campaign.dailyVideos,
              },
            },
            now,
            userId,
          );
          if (generated) {
            script = clampScript(generated.script);
            description = stripHashtags(generated.caption).slice(0, 2200);
            scriptModel = generated.model;
            scriptGeneratedAt = generated.generatedAt;
          }
          // else: LLM failed / timed out / returned zod-invalid output — keep
          // the verbatim fallback computed above; provenance stays null.
        } else {
          console.warn(
            `[ultra-script-drop] slot ${slot} for campaign ${campaign.id} exceeded the per-run LLM generation cap (${llmBudget.cap}) — using verbatim transcript`,
          );
        }
      }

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
      // Shared scheduling layer (lib/scheduling/create.ts). Videoless, no
      // targets, no publish job — the row is not publishable until a later
      // dispatch mints one. `id` stays pre-minted (the Drive READY importer
      // resolves files by `id startsWith <code>`).
      const post = await createScheduledPostRow(
        {
          origin: "ULTRA_SCRIPT_DROP",
          userId,
          campaignId: campaign.id,
          hasVideo: false,
          hasTargets: false,
          willPublish: false,
        },
        () =>
          prisma.scheduledPost.create({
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
              // Ultra viral-script P1 provenance (§3.1/3.3 hook for P2/P3) — null
              // unless this pick came from the niche-viral-pool tier AND its
              // enriched `format` label matched a published TrendingFormat.
              trendingFormatId: video.trendingFormatId,
              // Ultra viral-script P2 provenance (§3.3) — null on every fallback
              // (no key / LLM error / zod-invalid output / over budget-cap).
              scriptModel,
              scriptGeneratedAt,
            },
          }),
      );

      // Atomicity (W3): the create + reference-video link is one logical unit.
      // linkReferenceVideo runs on the top-level client (it needs the committed
      // row), so on a link failure we COMPENSATE — delete the just-created row so
      // a script row is NEVER persisted without its reference video (an orphan the
      // deficit count would treat as filled). The link's only writes are columns
      // on THIS row, so deleting it rolls the whole slot back; then rethrow to the
      // per-slot classifier below.
      try {
        await linkReferenceVideo(post.id, video.referenceVideoType, video.id, userId);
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
      // Ultra viral-script P3 — capture the FIRST created row's format for
      // the drop email (see declaration above). Read-only bookkeeping.
      if (firstCreatedFormatId === null && video.trendingFormatId) {
        firstCreatedFormatId = video.trendingFormatId;
      }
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
    // Ultra viral-script P3 — resolve the first created row's format NAME
    // for the email's "today's format" line. Independent of the P2
    // hasOpenAIKey() gate above (trendingFormatId is stamped by P1
    // regardless of whether the LLM ran) — reuses `formatMap` when the LLM
    // step already fetched it, otherwise a single extra lookup. Best-effort:
    // a failure here only omits the copy line, it never blocks the email.
    let formatName: string | null = null;
    if (firstCreatedFormatId) {
      const cached = formatMap.get(firstCreatedFormatId);
      if (cached) {
        formatName = cached.name;
      } else {
        try {
          const row = await prisma.trendingFormat.findUnique({
            where: { id: firstCreatedFormatId },
            select: { name: true },
          });
          formatName = row?.name ?? null;
        } catch (err) {
          console.warn(
            `[ultra-script-drop] format-name lookup for the drop email failed for campaign ${campaign.id} — email will omit the format line:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
    }

    const { subject, html } = buildUltraScriptDropEmail({
      creatorName: args.userName,
      campaignName: campaign.name,
      scriptCount: created,
      formatName,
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
  opts?: {
    /** Ultra viral-script P2 — override for `MAX_LLM_GENERATIONS_PER_RUN` (tests only). */
    maxLlmGenerationsPerRun?: number;
  },
): Promise<UltraScriptDropSummary> {
  const today = utcTodayString(now);
  const dayKey = utcDayKey(now);
  // Ultra viral-script P2 (§ BUDGET CAP) — one shared counter for the WHOLE
  // run, threaded through every campaign/slot below, so the cap bounds total
  // LLM calls across every creator, not per campaign.
  const llmBudget = {
    count: 0,
    cap: opts?.maxLlmGenerationsPerRun ?? MAX_LLM_GENERATIONS_PER_RUN,
  };

  // MEMBERSHIP × ENTITLEMENT (spec Q17 deleted ULTRA). The script drop is staff
  // work, so it runs for the creators a VA is actually assigned to — and only
  // while they still pay for it. The `where` narrows by ROSTER only because
  // `effectivePlan` is not expressible as a Prisma filter (it upgrades a FREE
  // row with a live trial to MAX); the entitlement half is applied by the
  // shared predicate immediately below. A lapsed creator simply stops receiving
  // dropped scripts — `ensureDailyRows` correspondingly stops suppressing their
  // ordinary self-serve rows, so they are never left with no rows at all — and
  // their VaAssignment row is not touched.
  const managedCreatorRows = await prisma.user.findMany({
    where: MANAGED_CREATOR_WHERE,
    select: {
      id: true,
      email: true,
      name: true,
      ...MANAGED_FULFILMENT_SELECT,
      campaigns: {
        where: {
          isMaster: false,
          archivedAt: null,
          dailyVideos: { gt: 0 },
          // Eligibility keys on the creator's ROSTER MEMBERSHIP (above), never
          // the campaign's brand shape. The retired `OR: [{ brandId: null },
          // { brand.orgType not COMMUNITY }]` predicate is GONE so a rostered
          // creator's OWN (brand-null) AND COMMUNITY campaigns drop scripts too,
          // matching the debranded downstream seams (pool-mint, VA queue,
          // dispatch). Only the non-brand campaign-eligibility guards remain.
        },
        select: {
          id: true,
          name: true,
          // Ultra viral-script P2 — campaign context fed to the LLM (§3.3).
          description: true,
          dailyVideos: true,
          createdAt: true,
          brandId: true,
          // Ultra viral-script P1 tier-3 gate (niche-matched viral pool).
          nicheId: true,
        },
      },
    },
  });

  const managedCreators = managedCreatorRows.filter((u) =>
    isVaManagedFulfilmentActive(u),
  );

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

  for (const user of managedCreators) {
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
          llmBudget,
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
