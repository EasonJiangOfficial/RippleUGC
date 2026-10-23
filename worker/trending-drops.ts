/**
 * worker/trending-drops.ts — the Discord trending-drops SWEEPS + delivery job
 * processor (U7 of tmp/PLAN-discord-trending-drops.md, §8).
 *
 * Three entry points, all invoked from worker/index.ts:
 *   - {@link runTrendingDropSweep}      — the 15:00 UTC scheduled cron (§8.1).
 *     Selects + claims candidates for every DUE, enabled, unblocked config,
 *     enqueues a "deliver" job per claim, and stamps `lastDropDay` — the ONLY
 *     code path in this whole feature allowed to write that column (plan
 *     §4.1). Never calls Discord itself.
 *   - {@link runTrendingDropResumeSweep} — the every-5-minute resume cron
 *     (§8.2). Self-healing: re-enqueues any delivery whose progress stalled
 *     (crash, kill-switch pause, a 429/5xx backoff that's now due).
 *   - {@link processTrendDropJob}       — the BullMQ job processor
 *     (`discordTrendDropQueue`, concurrency 1 in worker/index.ts). Handles
 *     BOTH job kinds: `deliver` drives one DiscordTrendDelivery row through
 *     lib/discord/trending/deliver.ts's state machine; `manual-trigger` does
 *     the work behind one `/trending` invocation (selection + claim + the
 *     interaction follow-up).
 *
 * ═══ THE KILL SWITCH — WHERE IT IS CHECKED, AND WHY ═════════════════════════
 * `getTrendingDropsEnabled({ fresh: true })` is checked as the FIRST
 * statement of every `deliver` job (plan §7: "at the point of send... the
 * first statement of each delivery job"), NOT before claiming. Claiming
 * still happens at select time regardless of the switch's state — a
 * deliberate, reasoned choice, not the plan's literal "a refused delivery is
 * never claimed": see the U7 report for why claim-then-defer beats
 * refuse-before-claim here (short version: CLAIMED is now part of the resume
 * cron's scan set, so a claim made while the switch is off is never lost —
 * it just waits, and the switch flipping back on catches it up automatically
 * within one resume tick, which is a STRONGER guarantee than "the next
 * scheduled tick might pick a different item").
 *
 * ═══ ONE PHASE PER STEP, LOOPED WITHIN ONE JOB ══════════════════════════════
 * Plan §6.2: "Within one job, the phases run sequentially (embed -> thread ->
 * chunks), because each depends on the last." `runDeliveryLoop` below calls
 * `nextAction()` (the single resume authority, lib/discord/trending/deliver.ts)
 * repeatedly, executing one phase per iteration, until it hits a stopping
 * action (`wait`, `blocked`, `done`) or a failure persists a RETRYABLE /
 * BLOCKED_PERMISSION / FAILED_TERMINAL / UNKNOWN_SEND_RESULT outcome — at
 * which point it returns and the job ends. "Persist, do not sleep" (§6.2):
 * a 429 never blocks this process; it writes `nextAttemptAt` and stops.
 */
import { prisma } from "@/lib/prisma";
import type { DiscordTrendingFeedConfig, DiscordTrendDelivery } from "@prisma/client";
import { httpRequest } from "@/lib/messaging/http";
import { getTrendingDropsEnabled } from "@/lib/site-settings";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { getDiscordMembershipConfig } from "@/lib/discord/community-config";
import { resolveOrgDiscordConnection, dayIndex } from "@/lib/community/discord-digest";
import {
  DISCORD_API,
  postChannelEmbed,
  postChannelMessage,
  createMessageThread,
  postThreadMessage,
  fetchChannelMessage,
  type DiscordEmbed,
  type DiscordFailure,
} from "@/lib/discord/rest";
import {
  nextAction,
  applyEmbedSuccess,
  applyTranscriptFound,
  applyTranscriptMiss,
  applyAsrBudgetExhausted,
  applyThreadSuccess,
  applyChunkSuccess,
  applyAsrDeadlineExceeded,
  applyFailureResult,
  claimTrendDelivery,
  buildChunkNonce,
  channelBlockFor,
  type ClaimInput,
  type DeliveryState,
  type PhaseFailure,
  type FailureResult,
} from "@/lib/discord/trending/deliver";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { chunkTranscript } from "@/lib/discord/trending/chunk";
import { selectTrendingDropCandidatesForConfig } from "@/lib/discord/trending/select";
import { postFormatsDigest } from "@/lib/discord/trending/formats-digest";
import { findCachedTranscript } from "@/lib/inspiration/transcript-lookup";
import { enqueueTranscription } from "@/lib/queue";
import {
  currentAsrMinutesSpent,
  resolvedDailyLimitMinutes,
} from "@/lib/inspiration/asr-budget";
import { enqueueTrendDelivery, type DiscordTrendDropJobData } from "@/lib/queue";
import { inspirationVideoUrl } from "@/lib/inspiration/deep-link";

/** Safety cap on claims/enqueues per sweep tick — mirrors
 *  DIGEST_SENDS_PER_RUN_CAP (worker/daily-discord-digest.ts) and plan §6.2. */
export const TREND_DROP_ENQUEUES_PER_RUN_CAP = 500;

/** Bounds one job's phase loop — generous enough for embed + transcript +
 *  thread + dozens of chunks, but not infinite, so a logic bug in
 *  `nextAction()` fails as a stuck-then-resumed job rather than a hung
 *  worker process. */
const MAX_PHASES_PER_TICK = 200;

/** The delivery statuses the RESUME sweep re-enqueues.
 *
 * DELIBERATE DEVIATION from plan §8.2's literal list (RETRYABLE,
 * AWAITING_TRANSCRIPT, EMBED_SENT, THREAD_CREATED, UNKNOWN_SEND_RESULT):
 * CLAIMED is added. Without it, a row claimed but never delivered — because
 * the worker crashed between the claim insert and the BullMQ job actually
 * running, OR because the kill switch was off when the job ran and the job
 * quietly no-opped (see the module doc above) — has NO resume path at all:
 * it is stuck forever, since re-claiming is impossible (the unique
 * constraint already holds the row) and re-enqueueing with the same
 * deterministic jobId is a BullMQ no-op once that job has completed. Adding
 * CLAIMED closes that gap; `nextAction()` already handles it correctly
 * (`{ type: "send_embed" }`), so this is a one-line, low-risk fix to a real
 * hole in the plan, not a new mechanism. Flagged prominently in the U7
 * report. */
const RESUMABLE_STATUSES = [
  "CLAIMED",
  "RETRYABLE",
  "AWAITING_TRANSCRIPT",
  "EMBED_SENT",
  "THREAD_CREATED",
  "UNKNOWN_SEND_RESULT",
] as const;

/** A delivery row as `runDeliveryLoop` loads it: with its feed config. */
type DeliveryRow = DiscordTrendDelivery & { config: DiscordTrendingFeedConfig };

// ─────────────────────────────────────────────────────────────────────────
// ─── Rate limits across channels (community inspo channels, D3) ─────────
// ─────────────────────────────────────────────────────────────────────────
// Discord limits per route bucket (a message create is bucketed per
// channel) and per bot token (the global limit). A 429 already persists
// `nextAttemptAt` on the ONE row that got it. That was enough for one
// channel; with every linked community channel in the same queue it is not:
// the next job for the same channel, or ANY job after a global 429, would
// walk straight into the same limit and burn an attempt. So a 429 also
// pauses its target (the channel or thread it named) or, when Discord says
// `global`, every trend-drop send, until `retry_after` has passed. A job
// that meets a pause stops untouched; the resume cron picks the row up again.
//
// ponytail: process-local, which is exact while every trend-drop send runs in
// ONE housekeeping worker at concurrency 1 (worker/index.ts). Move it to Redis
// if sends ever run in a second process. Proactive X-RateLimit-* bucket
// tracking is skipped: lib/messaging/http.ts drops response headers, and
// concurrency 1 stays well under a channel's 5-per-5s.
//
// Pauses are kept and checked in REAL time (Date.now()), never against the
// caller's `now`: the sweep and a job's phase loop pass one `now` from their
// start, so a pause checked against it never expired inside the loop (one
// global 429 skipped every later digest of the sweep), and one stamped from it
// could already be over in real time when the next job read it.
const GLOBAL_RATE_LIMIT = "*";
const rateLimitedUntil = new Map<string, number>();

/** Tests only: forget every pause. */
export function resetTrendDropRateLimits(): void {
  rateLimitedUntil.clear();
}

function isRateLimited(target: string): boolean {
  const t = Date.now();
  return (
    (rateLimitedUntil.get(GLOBAL_RATE_LIMIT) ?? 0) > t || (rateLimitedUntil.get(target) ?? 0) > t
  );
}

function noteRateLimit(failure: DiscordFailure, target: string): void {
  if (failure.kind !== "rate_limited") return;
  rateLimitedUntil.set(failure.global ? GLOBAL_RATE_LIMIT : target, Date.now() + failure.retryAfterMs);
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Cadence — DAILY | WEEKDAYS | WEEKLY, UTC day-index only (plan I-4) ───
// ─────────────────────────────────────────────────────────────────────────

/** Not specified anywhere in the plan beyond "DAILY | WEEKDAYS | WEEKLY. UTC,
 *  no timezone column" (§5.2, I-4) — this is a chosen, documented default,
 *  built the same way daily-discord-digest.ts's dayIndex cadence is: a UTC
 *  day index, no DST/timezone handling, a missed tick just runs next time. */
export function isConfigDue(
  config: Pick<DiscordTrendingFeedConfig, "cadence" | "lastDropDay">,
  now: Date,
  todayDay: number = dayIndex(now),
): boolean {
  if (config.lastDropDay === null) return true;
  if (config.lastDropDay === todayDay) return false; // already dropped today
  switch (config.cadence) {
    case "WEEKDAYS": {
      const utcDow = now.getUTCDay(); // 0=Sun..6=Sat
      if (utcDow === 0 || utcDow === 6) return false;
      return true;
    }
    case "WEEKLY":
      return todayDay - config.lastDropDay >= 7;
    case "DAILY":
    default:
      return true;
  }
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Connection resolution — org config -> { botToken, guildId } ─────────
// ─────────────────────────────────────────────────────────────────────────

interface ResolvedConnection {
  readonly botToken: string;
  readonly guildId: string;
}

/** `config.brandId === null` is the platform-default Ripple-server feed
 *  (seeded from env, plan §9.3); otherwise resolve the org's own connection. */
async function resolveDeliveryConnection(
  config: Pick<DiscordTrendingFeedConfig, "brandId">,
): Promise<ResolvedConnection | null> {
  if (config.brandId) {
    const conn = await resolveOrgDiscordConnection(config.brandId);
    return conn ? { botToken: conn.botToken, guildId: conn.guildId } : null;
  }
  const membership = getDiscordMembershipConfig();
  return membership.configured ? membership.value : null;
}

/** A COMMUNITY org's feed (its "Inspo channel", D3). Only those stop
 *  channel-wide on a refusal; Ripple's own feed and BRAND org feeds keep the
 *  per-delivery block and their "Retry now". */
async function isCommunityFeedConfig(
  config: Pick<DiscordTrendingFeedConfig, "brandId">,
): Promise<boolean> {
  if (config.brandId === null) return false;
  const org = await prisma.user.findUnique({
    where: { id: config.brandId },
    select: { orgType: true },
  });
  return org?.orgType === COMMUNITY_ORG_TYPE;
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Scheduled sweep (§8.1) — the ONLY writer of lastDropDay ─────────────
// ─────────────────────────────────────────────────────────────────────────

export interface TrendDropSweepSummary {
  configsSwept: number;
  configsDue: number;
  claimed: number;
  skipped: number;
  errors: number;
}

/** A claimable candidate, in the shape selection and the mirror both return. */
type DropCandidate = Pick<ClaimInput, "mediaIdentity" | "sourceType" | "sourceId" | "postUrl">;

/**
 * The drops Ripple's own feed (brandId null) claimed on a SCHEDULED run today.
 * A community feed posts exactly these (owner, 2026-10-22: "just like how the
 * ripple discord server has a channel where inspo posts are loaded into"), so
 * a community never gets its own selection. Read from the platform ledger,
 * not from Ripple's delivery outcome: a failure in Ripple's channel never
 * holds back a community, and each community claim is its own
 * (feedConfigId, mediaIdentity) row, so one community never blocks another.
 */
async function todaysPlatformDrops(now: Date): Promise<DropCandidate[]> {
  const rows = await prisma.discordTrendDelivery.findMany({
    where: {
      trigger: "SCHEDULED",
      claimedAt: { gte: new Date(dayIndex(now) * 86_400_000) },
      config: { brandId: null },
    },
    orderBy: { claimedAt: "asc" },
    select: { mediaIdentity: true, sourceType: true, sourceId: true, postUrl: true },
  });
  return rows.map((r) => ({
    mediaIdentity: r.mediaIdentity,
    sourceType: r.sourceType === "PUBLIC_CREATOR_VIDEO" ? "PUBLIC_CREATOR_VIDEO" : "TREND_VIDEO",
    sourceId: r.sourceId,
    postUrl: r.postUrl,
  }));
}

export async function runTrendingDropSweep(
  now: Date = new Date(),
): Promise<TrendDropSweepSummary> {
  const todayDay = dayIndex(now);
  const configs = await prisma.discordTrendingFeedConfig.findMany({
    where: { enabled: true, blockedAt: null },
    // Least-recently-served first — mirrors daily-discord-digest.ts's
    // fairness ordering (plan I-5) so sustained cap pressure never starves
    // the tail.
    orderBy: [{ lastDropDay: { sort: "asc", nulls: "first" } }],
  });
  // Ripple's own feed first (a stable sort keeps the fairness order behind
  // it): community feeds post what it claims in this same run.
  configs.sort((a, b) => Number(a.brandId !== null) - Number(b.brandId !== null));

  // Which org feeds belong to a COMMUNITY. Those mirror Ripple's drops and get
  // its formats digest; a BRAND org feed keeps its own per-config selection.
  const orgIds = [...new Set(configs.flatMap((c) => (c.brandId ? [c.brandId] : [])))];
  const communityIds = new Set(
    orgIds.length === 0
      ? []
      : (
          await prisma.user.findMany({
            where: { id: { in: orgIds }, orgType: COMMUNITY_ORG_TYPE },
            select: { id: true },
          })
        ).map((u) => u.id),
  );
  let platformDrops: DropCandidate[] | null = null;
  // Ripple's own run threw part-way: what it claimed is not the day's set.
  let platformFailed = false;

  let configsDue = 0;
  let claimed = 0;
  // The per-run cap bounds SELECTION: Ripple's own feed and BRAND org feeds. A
  // community feed only mirrors Ripple's drops, a set Ripple's maxPerDrop
  // already bounds, so its claims neither count against the cap nor get cut by
  // it. Counted with the rest, ~166 communities filled the cap and every one
  // after them lost the day, and this sweep runs once a day.
  let selected = 0;
  let skipped = 0;
  let errors = 0;

  for (const config of configs) {
    if (!isConfigDue(config, now, todayDay)) continue;
    configsDue++;

    const isCommunityFeed = config.brandId !== null && communityIds.has(config.brandId);
    if (!isCommunityFeed && selected >= TREND_DROP_ENQUEUES_PER_RUN_CAP) {
      skipped++;
      continue;
    }
    // A community mirrors Ripple's run. When that run failed, mirroring would
    // stamp the day with an empty or partial set; left unstamped, a re-run of
    // the sweep mirrors the whole day, exactly as it re-runs Ripple's own.
    if (isCommunityFeed && platformFailed) {
      skipped++;
      continue;
    }

    try {
      let candidates: readonly DropCandidate[];
      if (isCommunityFeed) {
        if (platformDrops === null) platformDrops = await todaysPlatformDrops(now);
        candidates = platformDrops;
      } else {
        candidates = await selectTrendingDropCandidatesForConfig({
          id: config.id,
          recencyDays: config.recencyDays,
          maxPerDrop: config.maxPerDrop,
        });
      }

      let cut = false;
      for (const candidate of candidates) {
        if (!isCommunityFeed && selected >= TREND_DROP_ENQUEUES_PER_RUN_CAP) {
          cut = true;
          break;
        }
        const claim = await claimTrendDelivery(
          prisma,
          {
            feedConfigId: config.id,
            mediaIdentity: candidate.mediaIdentity,
            sourceType: candidate.sourceType,
            sourceId: candidate.sourceId,
            postUrl: candidate.postUrl,
            trigger: "SCHEDULED",
          },
          now,
        );
        if (claim.claimed) {
          await enqueueTrendDelivery(claim.delivery.id);
          claimed++;
          if (!isCommunityFeed) selected++;
        }
        // already_claimed -> a concurrent /trending (or a prior tick) beat
        // us to this exact (config, media) pair. Not an error; skip silently.
      }

      // Stamp REGARDLESS of whether anything was eligible today (plan §4.1:
      // "it posts nothing, logs it, and stamps lastDropDay anyway" — a quiet
      // day is a correct outcome, not a failure to retry). Except when the cap
      // cut this feed short: that is not a served day, and unstamped it stays
      // first in the fairness order instead of reading as done.
      if (cut) skipped++;
      else {
        await prisma.discordTrendingFeedConfig.update({
          where: { id: config.id },
          data: { lastDropDay: todayDay, lastDropAt: now },
        });
      }
    } catch (err) {
      errors++;
      if (config.brandId === null) platformFailed = true;
      console.error(
        `[discord-trend-drop] sweep failed for config ${config.id}:`,
        err instanceof Error ? err.message : err,
      );
      continue;
    }

    // Formats half of the owner's "viral videos and formats" ask — after a
    // successful scheduled drop: Ripple's own feed, and the community feeds
    // that mirror it. ponytail: BRAND org feeds never opted into formats;
    // widen here if one asks.
    if (config.brandId !== null && !isCommunityFeed) continue;
    try {
      if (!(await getTrendingDropsEnabled({ fresh: true }))) continue;
      const conn = await resolveDeliveryConnection(config);
      if (!conn) continue;
      // A community digest is one more send from this process, next to the
      // trend-drop worker, so it honours the same 429 pause (skipped, it is not
      // claimed; tomorrow's digest carries the formats). ponytail: inline, not
      // queued: one embed per community per day, sequential.
      if (isCommunityFeed && isRateLimited(config.channelId)) continue;
      const outcome = await postFormatsDigest({
        feedConfigId: config.id,
        channelId: config.channelId,
        botToken: conn.botToken,
        maxPerDrop: config.maxPerDrop,
        day: todayDay,
        now,
      });
      console.log(`[discord-format-digest] config ${config.id}: ${outcome.status}`);
      if (outcome.status === "failed") {
        noteRateLimit(outcome.failure, config.channelId);
        // A refused digest is a refused embed into the same channel: stop the
        // community feed exactly as a refused drop does (chip: Missing
        // permission), instead of sending into it again every day.
        const channelBlock = isCommunityFeed
          ? channelBlockFor(
              { status: "BLOCKED_PERMISSION", lastErrorKind: outcome.failure.kind, failedPhase: "EMBED" },
              now,
            )
          : null;
        if (channelBlock) {
          await prisma.discordTrendingFeedConfig.update({ where: { id: config.id }, data: channelBlock });
        }
      }
    } catch (err) {
      errors++;
      console.error(
        `[discord-format-digest] failed for config ${config.id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return { configsSwept: configs.length, configsDue, claimed, skipped, errors };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Resume sweep (§8.2) — self-healing re-enqueue ───────────────────────
// ─────────────────────────────────────────────────────────────────────────

export async function runTrendingDropResumeSweep(
  now: Date = new Date(),
): Promise<{ enqueued: number }> {
  const due = {
    status: { in: [...RESUMABLE_STATUSES] },
    OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
  };
  // Ripple's own channel first, then every org feed's rows, oldest claim
  // first. A stable order: with every community's rows under the same cap, an
  // unordered take handed the slots to an arbitrary mix on every tick, and
  // could leave Ripple's channel waiting behind them.
  // ponytail: a row that always returns early (its connection never resolves)
  // keeps its old slot; past 500 of those the newest rows wait. Push their
  // nextAttemptAt out on that early return if it ever happens at scale.
  const ripple = await prisma.discordTrendDelivery.findMany({
    where: { ...due, config: { brandId: null } },
    orderBy: { claimedAt: "asc" },
    select: { id: true },
    take: TREND_DROP_ENQUEUES_PER_RUN_CAP,
  });
  const orgs =
    ripple.length < TREND_DROP_ENQUEUES_PER_RUN_CAP
      ? await prisma.discordTrendDelivery.findMany({
          // An ORG feed that is switched off, disconnected or blocked keeps its
          // rows where they are (runDeliveryLoop refuses them too), instead of
          // re-enqueueing them every 5 minutes forever. They resume on their
          // own once the feed is live again.
          where: { ...due, config: { brandId: { not: null }, enabled: true, blockedAt: null } },
          orderBy: { claimedAt: "asc" },
          select: { id: true },
          take: TREND_DROP_ENQUEUES_PER_RUN_CAP - ripple.length,
        })
      : [];
  const rows = [...ripple, ...orgs];
  for (const row of rows) await enqueueTrendDelivery(row.id);
  return { enqueued: rows.length };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Job processor — dispatches on job kind ──────────────────────────────
// ─────────────────────────────────────────────────────────────────────────

export async function processTrendDropJob(
  data: DiscordTrendDropJobData,
  now: Date = new Date(),
): Promise<void> {
  if (data.kind === "manual-trigger") {
    await runManualTrigger(data, now);
    return;
  }
  await runDeliveryLoop(data.deliveryId, now);
}

// ─────────────────────────────────────────────────────────────────────────
// ─── "deliver" — drive one row through the state machine ─────────────────
// ─────────────────────────────────────────────────────────────────────────

function toDeliveryState(row: DiscordTrendDelivery): DeliveryState {
  return {
    status: row.status,
    failedPhase: row.failedPhase as DeliveryState["failedPhase"],
    discordMessageId: row.discordMessageId,
    threadId: row.threadId,
    chunkCount: row.chunkCount,
    chunksSent: row.chunksSent,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    lastErrorKind: row.lastErrorKind,
    lastErrorCode: row.lastErrorCode,
    lastErrorAt: row.lastErrorAt,
    claimedAt: row.claimedAt,
    completedAt: row.completedAt,
  };
}

/** Map rest.ts's `DiscordFailure` onto deliver.ts's `PhaseFailure` — the
 *  disambiguation deliver.ts's own docstring assigns to "a future worker
 *  unit" (this one). See the `status` field doc on rest.ts's `unavailable`
 *  variant for why this is safe. */
export function toPhaseFailure(f: DiscordFailure): PhaseFailure {
  switch (f.kind) {
    case "rate_limited":
      return { kind: "rate_limited", retryAfterMs: f.retryAfterMs };
    case "unauthorized":
      return { kind: "unauthorized" };
    case "forbidden":
      return { kind: "forbidden" };
    case "not_found":
      return { kind: "not_found" };
    case "unavailable":
      return f.status !== undefined
        ? { kind: "server_error", code: f.status }
        : { kind: "ambiguous" };
  }
}

async function applyFailureOutcome(
  row: DeliveryRow,
  outcome: FailureResult,
  now: Date,
): Promise<void> {
  // INVENTORY-LEAK FIX (codex stop-gate, 2026-08-14): `@@unique([feedConfigId,
  // mediaIdentity])` makes a delivery row's mere EXISTENCE the "already
  // handled" signal for selection (select.ts). FAILED_TERMINAL has no
  // resume/retry path anywhere (unlike BLOCKED_PERMISSION, which the admin
  // "Retry now" action — U9 — can revive), so a row that reaches
  // FAILED_TERMINAL while `discordMessageId` is still null represents a
  // video that was NEVER POSTED and can now NEVER BE SELECTED AGAIN — pure
  // data loss, invisible to the customer's server and to Ripple alike. The
  // ONLY way to reach FAILED_TERMINAL with no message id is the EMBED
  // phase's own attempt-ceiling (10 straight 429/5xx failures on the very
  // first network call this delivery ever makes) — `applyAsrDeadlineExceeded`
  // and a THREAD/CHUNKS ceiling both require EMBED_SENT to have happened
  // first, so `discordMessageId` is always set by the time either of THOSE
  // paths can produce FAILED_TERMINAL, and those rows correctly stay
  // dedup'd forever (the embed IS public — deleting would let a future sweep
  // re-post the SAME video as a visible duplicate).
  //
  // So: DELETE instead of UPDATE here, releasing the unique-key claim so the
  // next scheduled sweep's selection query treats this media as never
  // attempted — exactly the "quiet day, try again later" semantics a
  // sustained Discord outage should have, with no admin action needed.
  if (outcome.delivery.status === "FAILED_TERMINAL" && row.discordMessageId === null) {
    await prisma.discordTrendDelivery.delete({ where: { id: row.id } });
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      code: ALERT_CODES.DISCORD_TREND_DROP_EMBED_ABANDONED,
      message: `Trending-drop embed never sent after ${outcome.delivery.attempts ?? row.attempts} attempts (delivery ${row.id}, config ${row.feedConfigId}) — releasing the claim so this video can be re-selected.`,
      entityId: row.id,
      context: { feedConfigId: row.feedConfigId, mediaIdentity: row.mediaIdentity },
    });
    return;
  }

  await prisma.discordTrendDelivery.update({
    where: { id: row.id },
    data: outcome.delivery,
  });

  if (outcome.configBlock) {
    await prisma.discordTrendingFeedConfig.update({
      where: { id: row.feedConfigId },
      data: { ...outcome.configBlock, blockedCode: 401 },
    });
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      code: ALERT_CODES.DISCORD_TREND_DROP_ORG_BLOCKED,
      message: `Discord rejected the bot token (401) for trending-drop config ${row.feedConfigId} — that feed is blocked until "Retry now" succeeds.`,
      entityId: row.feedConfigId,
      context: { deliveryId: row.id },
    });
    return;
  }

  if (outcome.delivery.status === "BLOCKED_PERMISSION") {
    // A COMMUNITY feed whose CHANNEL refused the post stops here until its
    // leader re-saves it (the chip reads "Missing permission"). Ripple's own
    // feed and BRAND org feeds keep the per-delivery block and "Retry now".
    const channelBlock = channelBlockFor(outcome.delivery, now);
    if (channelBlock && (await isCommunityFeedConfig(row.config))) {
      await prisma.discordTrendingFeedConfig.update({
        where: { id: row.feedConfigId },
        data: channelBlock,
      });
    }
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      code: ALERT_CODES.DISCORD_TREND_DROP_BLOCKED,
      message: `Discord refused a trending-drop send (delivery ${row.id}, config ${row.feedConfigId}): ${outcome.delivery.lastErrorKind ?? "permission error"}.`,
      entityId: row.id,
      context: {
        feedConfigId: row.feedConfigId,
        lastErrorCode: outcome.delivery.lastErrorCode ?? null,
      },
    });
  }
}

// ── Display metadata (embed content) — re-fetched at SEND time, not stored
// on the delivery row, since a resume can run long after selection. ──

export interface DisplayItem {
  readonly platform: string;
  readonly creatorHandle: string;
  readonly caption: string | null;
  readonly thumbnailUrl: string | null;
  readonly viewCount: number;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly postedAt: Date | null;
}

async function loadDisplayItem(
  sourceType: string,
  sourceId: string,
): Promise<DisplayItem | null> {
  if (sourceType === "TREND_VIDEO") {
    const v = await prisma.trendVideo.findUnique({
      where: { id: sourceId },
      select: {
        platform: true,
        creatorHandle: true,
        caption: true,
        thumbnailUrl: true,
        thumbnailDeadAt: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
        postedAt: true,
      },
    });
    if (!v) return null;
    return {
      platform: v.platform,
      creatorHandle: v.creatorHandle,
      caption: v.caption,
      thumbnailUrl: v.thumbnailDeadAt ? null : v.thumbnailUrl,
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      commentCount: v.commentCount,
      postedAt: v.postedAt,
    };
  }
  const v = await prisma.publicCreatorVideo.findUnique({
    where: { id: sourceId },
    select: {
      caption: true,
      thumbnailUrl: true,
      thumbnailDeadAt: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      creator: { select: { platform: true, username: true } },
    },
  });
  if (!v) return null;
  return {
    platform: v.creator.platform,
    creatorHandle: v.creator.username,
    caption: v.caption,
    thumbnailUrl: v.thumbnailDeadAt ? null : v.thumbnailUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt: v.postedAt,
  };
}

const EMBED_TITLE_MAX = 256;
// Reserves headroom for the title + 3 fields + footer under Discord's total
// 6,000-char embed cap (plan §10) — NOT a byte-perfect budget calculator,
// just a conservative fixed ceiling: our own title/fields/footer are all
// short, bounded strings, so ~2,300 chars of margin is generous.
const EMBED_DESCRIPTION_MAX = 3500;
const EMBED_FIELD_VALUE_MAX = 1024;
const EMBED_FOOTER_MAX = 2048;
const THREAD_NAME_HINT_MAX = 90; // createMessageThread clamps to 100 anyway

function clampText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

/**
 * Builds the trending-drop embed. Thumbnail handling (plan §10): use
 * `thumbnailUrl` when present and NOT confirmed dead (`thumbnailDeadAt`
 * null — already applied by `loadDisplayItem` above); otherwise degrade to
 * a link-only embed (no `thumbnail` field at all).
 *
 * NOTE on a plan/schema mismatch, resolved here: §10 also says "prefer the
 * durable mirrored copy... otherwise use thumbnailUrl", implying two
 * distinct URL sources. Neither TrendVideo nor PublicCreatorVideo actually
 * has a second thumbnail-URL column — `thumbnailUrl` is the ONE field, and
 * `thumbnailMirroredAt` only timestamps whether the CURRENT value is
 * confirmed durable. There is nothing to "prefer" between; this uses the
 * one real field, gated on `thumbnailDeadAt`, which is the actual
 * negative-confirmation signal on these two models. See the U7 report.
 */
const PLATFORM_LABEL: Record<string, string> = { TIKTOK: "TikTok", INSTAGRAM: "Instagram", YOUTUBE: "YouTube" };

/**
 * Owner: *"for the videos in backfill and future vids on that discord component
 * can you add a link that when clicked on or when the vid is clicked on it goes
 * to ripple inspo library and brings the sldieout on that specific post"*. The
 * title `url` is the Ripple deep link (Discord opens it on a title click; a
 * thumbnail click only opens the image, so the description carries an explicit
 * "Open in Ripple" link too). The original post stays one click away.
 */
export function buildTrendDropEmbed(
  item: DisplayItem | null,
  postUrl: string,
  rippleUrl: string,
): DiscordEmbed {
  const platform = item?.platform ?? "";
  const handle = item?.creatorHandle ?? "";
  const title = clampText(
    handle ? `@${handle}${platform ? ` — ${platform}` : ""}` : "Trending video",
    EMBED_TITLE_MAX,
  );

  const postedLabel = item?.postedAt ? ` · posted ${item.postedAt.toISOString().slice(0, 10)}` : "";
  const links = `**[Open in Ripple →](${rippleUrl})** · [Watch on ${PLATFORM_LABEL[platform] ?? "the original"}](${postUrl})`;

  return {
    title,
    url: rippleUrl,
    color: 0x5865f2,
    description: `${item?.caption ? `${clampText(item.caption, EMBED_DESCRIPTION_MAX)}\n\n` : ""}${links}`,
    ...(item?.thumbnailUrl ? { thumbnail: { url: item.thumbnailUrl } } : {}),
    ...(item
      ? {
          fields: [
            { name: "Views", value: clampText(item.viewCount.toLocaleString(), EMBED_FIELD_VALUE_MAX), inline: true },
            { name: "Likes", value: clampText(item.likeCount.toLocaleString(), EMBED_FIELD_VALUE_MAX), inline: true },
            {
              name: "Comments",
              value: clampText(item.commentCount.toLocaleString(), EMBED_FIELD_VALUE_MAX),
              inline: true,
            },
          ],
        }
      : {}),
    footer: { text: clampText(`Ripple trending drop${postedLabel}`, EMBED_FOOTER_MAX) },
  };
}

function buildThreadName(item: DisplayItem | null): string {
  return clampText(item?.creatorHandle ? `Script — @${item.creatorHandle}` : "Script", THREAD_NAME_HINT_MAX);
}

/** Best-effort, read-only peek at today's ASR spend — never reserves
 *  anything (this module must never poison the shared budget counter; the
 *  actual reservation/spend happens inside the transcription worker this
 *  merely enqueues into). Fails OPEN (treats as "not exhausted") on a Redis
 *  error, matching lib/inspiration/asr-budget.ts's own posture. */
async function isDailyAsrBudgetExhausted(): Promise<boolean> {
  const spent = await currentAsrMinutesSpent();
  if (spent === null) return false;
  return spent >= resolvedDailyLimitMinutes();
}

async function sendEmbedPhase(
  row: DeliveryRow,
  conn: ResolvedConnection,
  channelId: string,
  now: Date,
): Promise<boolean> {
  const item = await loadDisplayItem(row.sourceType, row.sourceId);
  const embed = buildTrendDropEmbed(item, row.postUrl, inspirationVideoUrl(row.sourceId));
  // ⛔ A BACKFILL IS SILENT. Ripple's server notifies every member on every
  // message (guild default_message_notifications = ALL, measured 2026-09-28),
  // so 500 backfilled videos would be 500 pushes to every phone. The daily
  // drop (3 a day) still notifies; that is the point of it.
  const silent = row.trigger === "BACKFILL" || row.trigger === "BACKFILL_NO_TRANSCRIPT";
  const result = await postChannelEmbed(conn.botToken, channelId, embed, row.nonce, { silent });
  if (result.ok) {
    const patch = applyEmbedSuccess(toDeliveryState(row), result.value.id, now);
    await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
    return true;
  }
  noteRateLimit(result.failure, channelId);
  const outcome = applyFailureResult(toDeliveryState(row), "EMBED", toPhaseFailure(result.failure), now);
  await applyFailureOutcome(row, outcome, now);
  return false;
}

async function resolveTranscriptPhase(row: DiscordTrendDelivery, now: Date): Promise<boolean> {
  // Backfill run with --no-transcripts: the embed is the whole delivery. Done
  // here (not in the script) so the resume cron finishing this row later
  // makes the same choice and never spends ASR on it.
  if (row.trigger === "BACKFILL_NO_TRANSCRIPT") {
    await prisma.discordTrendDelivery.update({
      where: { id: row.id },
      data: { status: "COMPLETE", chunkCount: 0, failedPhase: null, nextAttemptAt: null, completedAt: now },
    });
    return false;
  }
  const cached = await findCachedTranscript(row.postUrl);
  if (cached && cached.transcript.trim().length > 0) {
    const chunks = chunkTranscript(cached.transcript);
    const chunkCount = Math.max(chunks.length, 1);
    const patch = applyTranscriptFound(toDeliveryState(row), chunkCount, now);
    await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
    return true; // loop continues -> nextAction now says create_thread
  }

  const exhausted = await isDailyAsrBudgetExhausted();
  const patch = exhausted
    ? applyAsrBudgetExhausted(toDeliveryState(row), now)
    : applyTranscriptMiss(toDeliveryState(row), now);
  await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });

  if (!exhausted) {
    try {
      await enqueueTranscription(row.sourceId, row.sourceType === "TREND_VIDEO" ? "TREND_VIDEO" : "PUBLIC_CREATOR_VIDEO");
    } catch (err) {
      console.error(`[discord-trend-drop] enqueueTranscription failed for delivery ${row.id}:`, err);
    }
  }
  return false; // stop this tick — resume cron re-checks later
}

async function createThreadPhase(
  row: DeliveryRow,
  conn: ResolvedConnection,
  channelId: string,
  now: Date,
): Promise<boolean> {
  if (!row.discordMessageId) {
    console.error(`[discord-trend-drop] create_thread with no discordMessageId for delivery ${row.id}`);
    return false;
  }
  const item = await loadDisplayItem(row.sourceType, row.sourceId);
  const result = await createMessageThread(
    conn.botToken,
    channelId,
    row.discordMessageId,
    buildThreadName(item),
    1440, // auto_archive_duration — plan §10's default
  );
  if (result.ok) {
    const patch = applyThreadSuccess(toDeliveryState(row), result.value.id, now);
    await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
    return true;
  }
  noteRateLimit(result.failure, channelId);
  const outcome = applyFailureResult(toDeliveryState(row), "THREAD", toPhaseFailure(result.failure), now);
  await applyFailureOutcome(row, outcome, now);
  return false;
}

async function sendChunkPhase(
  row: DeliveryRow,
  conn: ResolvedConnection,
  index: number,
  now: Date,
): Promise<boolean> {
  const cached = await findCachedTranscript(row.postUrl);
  if (!cached) {
    console.error(`[discord-trend-drop] send_chunk with no cached transcript for delivery ${row.id}`);
    return false;
  }
  const chunks = chunkTranscript(cached.transcript);
  const content = chunks[index];
  if (content === undefined || !row.threadId) {
    console.error(`[discord-trend-drop] chunk index ${index} unavailable for delivery ${row.id}`);
    return false;
  }
  const nonce = buildChunkNonce(row.nonce, index);
  const result = await postThreadMessage(conn.botToken, row.threadId, content, nonce);
  if (result.ok) {
    const patch = applyChunkSuccess(toDeliveryState(row), index, chunks.length, now);
    await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
    return true;
  }
  noteRateLimit(result.failure, row.threadId);
  const outcome = applyFailureResult(toDeliveryState(row), "CHUNKS", toPhaseFailure(result.failure), now);
  await applyFailureOutcome(row, outcome, now);
  return false;
}

/**
 * The §4.5/§4.5-step-4 gap this brief calls out explicitly: §4.5 says "post
 * ONE thread message" when the 24h ASR deadline expires, but §4.3 only ever
 * creates a thread once a transcript is IN HAND — on this path there never
 * is one. RESOLVED as a plain CHANNEL message (not a thread reply), because
 * the embed is already public: silence would leave the customer's community
 * looking at a video with no explained missing script. Best-effort — a
 * failure to post the notice does not block the terminal state transition
 * (the delivery is done either way; the notice is UX, not correctness).
 */
async function giveUpTranscriptPhase(
  row: DeliveryRow,
  conn: ResolvedConnection,
  channelId: string,
  now: Date,
): Promise<void> {
  const result = await postChannelMessage(
    conn.botToken,
    channelId,
    `Script isn't available for this one: ${row.postUrl}`,
  );
  if (!result.ok) {
    noteRateLimit(result.failure, channelId);
    console.error(
      `[discord-trend-drop] failed to post the no-script notice for delivery ${row.id}:`,
      result.failure.message,
    );
  }
  const patch = applyAsrDeadlineExceeded(toDeliveryState(row), now);
  await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
}

/** Ambiguous-outcome reconciliation (plan §4.6): for THREAD, read the source
 *  message (thread id == message id) rather than risk a second create. For
 *  EMBED/CHUNKS, retrying through the SAME stable nonce with
 *  `enforce_nonce: true` IS the reconciliation — Discord's own dedup answers
 *  "did this already land?", so this simply re-runs the normal phase
 *  handler. TRANSCRIPT is unreachable here (deliver.ts's own doc: transcript
 *  resolution is a cache lookup, never an ambiguous HTTP outcome). */
async function reconcilePhase(
  row: DeliveryRow,
  conn: ResolvedConnection,
  channelId: string,
  phase: "EMBED" | "THREAD" | "TRANSCRIPT" | "CHUNKS",
  now: Date,
): Promise<boolean> {
  switch (phase) {
    case "EMBED":
      return sendEmbedPhase(row, conn, channelId, now);
    case "CHUNKS":
      return sendChunkPhase(row, conn, row.chunksSent, now);
    case "THREAD": {
      if (row.discordMessageId) {
        const check = await fetchChannelMessage(conn.botToken, channelId, row.discordMessageId);
        if (check.ok && check.value.thread) {
          const patch = applyThreadSuccess(toDeliveryState(row), check.value.thread.id, now);
          await prisma.discordTrendDelivery.update({ where: { id: row.id }, data: patch });
          return true;
        }
        if (!check.ok && check.failure.kind === "rate_limited") {
          noteRateLimit(check.failure, channelId);
          return false; // retry the read after the pause, never a blind second create
        }
      }
      // Not found, or no thread recorded yet on the message — safe to retry.
      return createThreadPhase(row, conn, channelId, now);
    }
    case "TRANSCRIPT":
      console.error(`[discord-trend-drop] unexpected reconcile phase TRANSCRIPT for delivery ${row.id}`);
      return false;
  }
}

export async function runDeliveryLoop(deliveryId: string, now: Date): Promise<void> {
  const enabled = await getTrendingDropsEnabled({ fresh: true });
  if (!enabled) {
    // The kill switch is off. Do NOT throw (this is a policy pause, not a
    // failure) — just stop. Whatever state the row is in (including
    // CLAIMED), the resume sweep will pick it up again on its next tick,
    // every 5 minutes, until the switch is back on. Nothing is lost.
    console.log(`[discord-trend-drop] kill switch off — deferring delivery ${deliveryId}`);
    return;
  }

  for (let i = 0; i < MAX_PHASES_PER_TICK; i++) {
    const row = await prisma.discordTrendDelivery.findUnique({
      where: { id: deliveryId },
      include: { config: true },
    });
    if (!row) return; // deleted underneath us — nothing to do
    // An ORG feed switched off, disconnected (removeDiscordConnection switches
    // the feed off) or blocked: send nothing. The row keeps its state and
    // resumes when the feed is live again. Ripple's own feed (brandId null)
    // keeps its old behaviour. `=== false`, not `!enabled`: the column is
    // non-null, and a partial test double without it means "not switched off".
    if (row.config.brandId !== null && (row.config.enabled === false || row.config.blockedAt)) return;

    const conn = await resolveDeliveryConnection(row.config);
    if (!conn) {
      console.error(`[discord-trend-drop] no usable Discord connection for config ${row.feedConfigId}`);
      return; // resume cron retries; connection may come back
    }
    const channelId = row.config.channelId;

    const action = nextAction(toDeliveryState(row), now);
    if (
      action.type !== "wait" &&
      action.type !== "blocked" &&
      action.type !== "done" &&
      action.type !== "resolve_transcript" &&
      isRateLimited(action.type === "send_chunk" ? (row.threadId ?? channelId) : channelId)
    ) {
      return; // Discord asked us to wait (see noteRateLimit); the resume cron retries
    }
    switch (action.type) {
      case "wait":
      case "blocked":
      case "done":
        return;
      case "send_embed": {
        if (!(await sendEmbedPhase(row, conn, channelId, now))) return;
        continue;
      }
      case "resolve_transcript": {
        if (!(await resolveTranscriptPhase(row, now))) return;
        continue;
      }
      case "create_thread": {
        if (!(await createThreadPhase(row, conn, channelId, now))) return;
        continue;
      }
      case "send_chunk": {
        if (!(await sendChunkPhase(row, conn, action.index, now))) return;
        continue;
      }
      case "give_up_transcript": {
        await giveUpTranscriptPhase(row, conn, channelId, now);
        return;
      }
      case "reconcile": {
        if (!(await reconcilePhase(row, conn, channelId, action.phase, now))) return;
        continue;
      }
    }
  }
  console.error(`[discord-trend-drop] delivery ${deliveryId} exceeded ${MAX_PHASES_PER_TICK} phases in one tick`);
}

// ─────────────────────────────────────────────────────────────────────────
// ─── "manual-trigger" — the work behind one /trending invocation ────────
// ─────────────────────────────────────────────────────────────────────────

/** Discord's real ceiling on an interaction token is 15 minutes; this stays
 *  a minute under it so the PATCH is never attempted on a token that's
 *  already (or about to be) dead. Plan §15 item 1's "known weak seam". */
const INTERACTION_TOKEN_SAFETY_MS = 14 * 60_000;

async function sendInteractionFollowup(
  data: { feedConfigId: string; interactionToken: string; applicationId: string; requestedAt: string },
  content: string,
  now: Date,
): Promise<void> {
  const elapsedMs = now.getTime() - new Date(data.requestedAt).getTime();
  if (elapsedMs >= INTERACTION_TOKEN_SAFETY_MS) {
    console.warn(
      `[discord-trend-drop] skipping expired /trending follow-up (queued ${Math.round(elapsedMs / 1000)}s ago)`,
    );
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      code: ALERT_CODES.DISCORD_TREND_DROP_FOLLOWUP_EXPIRED,
      message:
        "A /trending confirmation could not be sent — the interaction token likely expired before the queue caught up.",
      context: { feedConfigId: data.feedConfigId, elapsedMs },
    });
    return;
  }

  try {
    await httpRequest<unknown>(
      `${DISCORD_API}/webhooks/${encodeURIComponent(data.applicationId)}/${encodeURIComponent(data.interactionToken)}/messages/@original`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      },
    );
  } catch (err) {
    console.error(
      `[discord-trend-drop] /trending follow-up PATCH failed:`,
      err instanceof Error ? err.message : err,
    );
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      code: ALERT_CODES.DISCORD_TREND_DROP_FOLLOWUP_EXPIRED,
      message: "The /trending confirmation follow-up PATCH failed.",
      error: err,
      context: { feedConfigId: data.feedConfigId },
    });
  }
}

async function runManualTrigger(
  data: Extract<DiscordTrendDropJobData, { kind: "manual-trigger" }>,
  now: Date,
): Promise<void> {
  let summary: string;
  try {
    const config = await prisma.discordTrendingFeedConfig.findUnique({
      where: { id: data.feedConfigId },
    });
    if (!config || !config.enabled || config.blockedAt) {
      summary = "This feed is no longer available.";
    } else {
      const candidates = await selectTrendingDropCandidatesForConfig({
        id: config.id,
        recencyDays: config.recencyDays,
        maxPerDrop: config.maxPerDrop,
      });
      let claimedCount = 0;
      for (const candidate of candidates) {
        const claim = await claimTrendDelivery(
          prisma,
          {
            feedConfigId: config.id,
            mediaIdentity: candidate.mediaIdentity,
            sourceType: candidate.sourceType,
            sourceId: candidate.sourceId,
            postUrl: candidate.postUrl,
            trigger: "MANUAL",
          },
          now,
        );
        if (claim.claimed) {
          await enqueueTrendDelivery(claim.delivery.id);
          claimedCount++;
        }
      }
      summary =
        claimedCount > 0
          ? `Queued ${claimedCount} trending video${claimedCount === 1 ? "" : "s"} for this channel.`
          : "No new trending videos to post right now — everything eligible has already been dropped here.";
    }
  } catch (err) {
    console.error(`[discord-trend-drop] manual trigger failed for config ${data.feedConfigId}:`, err);
    summary = "Something went wrong queuing trending videos — try again in a bit.";
  }
  await sendInteractionFollowup(data, summary, now);
}
