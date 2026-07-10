/**
 * lib/ultra/ops-panel.ts — pure read-model derivation for the admin
 * "Today's operations" panel (Inc 9, plan §299). One row per Ultra creator:
 * next post time, assigned VA, today's warmup task chips, missed count, and
 * config warnings (missing VA, missing VaProfile, missing READY folder,
 * unset postIntervalMin).
 *
 * Deliberately prisma-free: the route runs the queries and this module turns
 * the raw rows into the response shape, so every warning-derivation edge case
 * is testable without DB mocks (see lib/ultra/__tests__/ops-panel.test.ts).
 *
 * ADMIN-facing panel — the money-free VA/editor read-model rail does NOT
 * apply here (plan §8b explicitly exempts admin surfaces).
 *
 * NOTE (Inc 8 boundary): this module only READS the driveWatchFolder
 * readyFolderId/rawFolderId columns (they exist in schema); it must NOT
 * import lib/drive/ready-import (not in this base). The readyFolderId
 * ?? folderId resolution precedent lives in lib/drive/va-working-hours.ts.
 *
 * F1 (per-VA "today"): "today's warmup tasks" is each creator's LOCAL calendar
 * day in their assigned VA's `VaProfile.timezone`, NOT the UTC day. A Tokyo /
 * Pacific VA whose warmup window straddles UTC midnight would otherwise see the
 * wrong day's chips (or miss one). The route fetches a 3-UTC-day SUPERSET and
 * this module is the AUTHORITATIVE per-creator filter: it clamps each creator's
 * tasks to `[startOfLocalDayUtc(today), startOfLocalDayUtc(tomorrow))` in that
 * creator's timezone, falling back to UTC when the creator has no VA or the VA
 * has no profile. MISSED totals are all-time and are NOT windowed (unchanged).
 */
import {
  instantToLocal,
  startOfLocalDayUtc,
  addCalendarDays,
} from "@/lib/va/schedule/tz";

// ─── Input shapes (route query selections) ───────────────────────────────────

export interface OpsCreatorInput {
  id: string;
  name: string | null;
  email: string;
}

export interface OpsVaAssignmentInput {
  creatorUserId: string;
  vaUserId: string;
  va: { name: string | null; email: string };
}

export interface OpsScheduledPostInput {
  userId: string;
  scheduledAt: Date;
  campaignId: string | null;
}

export interface OpsWarmupTaskInput {
  kind: string;
  status: string;
  windowStart: Date;
  scheduledPost: { userId: string };
}

/**
 * Per-creator all-time MISSED total, COUNTED IN THE DB by the route (one
 * prisma.count per roster creator) — historical MISSED rows are never fetched
 * into JS.
 */
export interface OpsMissedCountInput {
  userId: string;
  count: number;
}

export interface OpsCampaignInput {
  id: string;
  name: string;
  userId: string;
  brandId: string | null;
  dailyVideos: number;
  postIntervalMin: number | null;
  driveWatchFolder: {
    folderId: string;
    rawFolderId: string | null;
    readyFolderId: string | null;
  } | null;
}

/**
 * A VA's VaProfile row — presence gates the "no shift profile" warning, and
 * `timezone` (IANA, never null: the column defaults to America/Los_Angeles)
 * defines the creator's local "today" window (F1).
 */
export interface OpsVaProfileInput {
  vaUserId: string;
  timezone: string;
}

export interface OpsPanelInput {
  creators: OpsCreatorInput[];
  assignments: OpsVaAssignmentInput[];
  /** The assigned VAs that HAVE a VaProfile row (presence + shift timezone). */
  vaProfiles: OpsVaProfileInput[];
  /** The instant "today" is computed against (the route's request time). */
  now: Date;
  /** Upcoming SCHEDULED posts (videoId set, scheduledAt >= now), ASC order. */
  upcomingPosts: OpsScheduledPostInput[];
  /**
   * Warmup tasks over a 3-UTC-day SUPERSET around today (the route can't know
   * each creator's local day, so it over-fetches). This module clamps them to
   * each creator's VA-local calendar day — see the F1 note in the file header.
   */
  todayTasks: OpsWarmupTaskInput[];
  /** Per-creator all-time MISSED totals (DB-counted; ≤1 entry per creator). */
  missedCounts: OpsMissedCountInput[];
  /** Active (non-archived) campaigns owned by the roster. */
  campaigns: OpsCampaignInput[];
}

// ─── Output shapes (API response) ────────────────────────────────────────────

export interface OpsWarmupChip {
  kind: string;
  status: string;
  windowStart: string; // ISO
}

export interface OpsCreatorRow {
  creatorId: string;
  creatorName: string | null;
  creatorEmail: string;
  nextPostAt: string | null; // ISO, or null when nothing is scheduled
  va: { name: string | null; email: string } | null;
  todayTasks: OpsWarmupChip[];
  missedCount: number;
  warnings: string[];
}

// ─── Warning copy (exported so tests/UI never drift from the derivation) ─────

export const WARN_NO_VA = "No VA assigned";
export const WARN_NO_VA_PROFILE = "VA has no shift profile";

export function warnReadyFolder(campaignName: string): string {
  return `${campaignName}: READY folder not configured`;
}

export function warnNoDriveFolder(campaignName: string): string {
  return `${campaignName}: no Drive folder linked`;
}

export function warnPostIntervalUnset(campaignName: string): string {
  return `${campaignName}: post interval unset`;
}

// ─── Derivation ──────────────────────────────────────────────────────────────

/**
 * Config warnings for one creator's brand-sponsored campaigns.
 * Scoped to brandId != null: an Ultra creator films for a brand campaign —
 * the two-folder Drive flow + per-brand cadence only apply there, and warning
 * on personal campaigns would be noise.
 */
function campaignWarnings(campaigns: OpsCampaignInput[]): string[] {
  return campaigns
    .filter((c) => c.brandId !== null)
    .flatMap((c) => {
      const folderWarning =
        c.driveWatchFolder === null
          ? [warnNoDriveFolder(c.name)]
          : c.driveWatchFolder.readyFolderId === null
            ? [warnReadyFolder(c.name)]
            : [];
      const cadenceWarning =
        c.postIntervalMin === null ? [warnPostIntervalUnset(c.name)] : [];
      return [...folderWarning, ...cadenceWarning];
    });
}

/** UTC half-open bounds of the local calendar day containing `now` in `tz`. */
interface DayWindow {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * `[startOfLocalDayUtc(today), startOfLocalDayUtc(tomorrow))` in `timeZone`,
 * as epoch-ms bounds. `startOfLocalDayUtc` is gap-tolerant (never throws), so a
 * DST spring-forward at local midnight can't 500 the panel. "UTC" is a valid
 * IANA zone → the fallback path returns the plain UTC day.
 */
function localDayWindow(now: Date, timeZone: string): DayWindow {
  const { cal } = instantToLocal(now, timeZone);
  return {
    startMs: startOfLocalDayUtc(cal, timeZone).getTime(),
    endMs: startOfLocalDayUtc(addCalendarDays(cal, 1), timeZone).getTime(),
  };
}

/** Build the per-creator operations rows. Pure — no I/O, no mutation. */
export function buildOpsRows(input: OpsPanelInput): OpsCreatorRow[] {
  const assignmentByCreator = new Map(
    input.assignments.map((a) => [a.creatorUserId, a]),
  );
  const tzByVa = new Map(input.vaProfiles.map((p) => [p.vaUserId, p.timezone]));
  const profileVaIds = new Set(input.vaProfiles.map((p) => p.vaUserId));

  // Memoize the local-day window per distinct timezone (many creators share a
  // VA / timezone at pilot scale) — the two-pass DST math runs once per zone.
  const windowByTz = new Map<string, DayWindow>();
  const windowFor = (timeZone: string): DayWindow => {
    const cached = windowByTz.get(timeZone);
    if (cached) return cached;
    const w = localDayWindow(input.now, timeZone);
    windowByTz.set(timeZone, w);
    return w;
  };

  // First upcoming post per creator (input is sorted ASC by scheduledAt).
  const nextPostByCreator = new Map<string, Date>();
  for (const post of input.upcomingPosts) {
    if (!nextPostByCreator.has(post.userId)) {
      nextPostByCreator.set(post.userId, post.scheduledAt);
    }
  }

  const todayTasksByCreator = new Map<string, OpsWarmupTaskInput[]>();
  for (const task of input.todayTasks) {
    const list = todayTasksByCreator.get(task.scheduledPost.userId) ?? [];
    todayTasksByCreator.set(task.scheduledPost.userId, [...list, task]);
  }

  // Foreign/ghost userIds are dropped implicitly: rows are built by mapping
  // over `creators`, so an entry for a non-roster user never surfaces.
  const missedByCreator = new Map<string, number>(
    input.missedCounts.map((entry) => [entry.userId, entry.count]),
  );

  const campaignsByCreator = new Map<string, OpsCampaignInput[]>();
  for (const campaign of input.campaigns) {
    const list = campaignsByCreator.get(campaign.userId) ?? [];
    campaignsByCreator.set(campaign.userId, [...list, campaign]);
  }

  return input.creators.map((creator) => {
    const assignment = assignmentByCreator.get(creator.id);

    const vaWarnings = !assignment
      ? [WARN_NO_VA]
      : !profileVaIds.has(assignment.vaUserId)
        ? [WARN_NO_VA_PROFILE]
        : [];

    // "Today" is the creator's VA-local calendar day. Fall back to UTC when the
    // creator has no VA, or the VA has no profile (hence no timezone). The route
    // over-fetches a 3-day superset, so this clamp is what actually scopes the
    // chips to the right local day (F1).
    const timeZone =
      assignment && tzByVa.has(assignment.vaUserId)
        ? tzByVa.get(assignment.vaUserId)!
        : "UTC";
    const { startMs, endMs } = windowFor(timeZone);

    const tasks = [...(todayTasksByCreator.get(creator.id) ?? [])]
      .filter((t) => {
        const w = t.windowStart.getTime();
        return w >= startMs && w < endMs;
      })
      .sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime());

    return {
      creatorId: creator.id,
      creatorName: creator.name,
      creatorEmail: creator.email,
      nextPostAt: nextPostByCreator.get(creator.id)?.toISOString() ?? null,
      va: assignment ? { name: assignment.va.name, email: assignment.va.email } : null,
      todayTasks: tasks.map((t) => ({
        kind: t.kind,
        status: t.status,
        windowStart: t.windowStart.toISOString(),
      })),
      missedCount: missedByCreator.get(creator.id) ?? 0,
      warnings: [
        ...vaWarnings,
        ...campaignWarnings(campaignsByCreator.get(creator.id) ?? []),
      ],
    };
  });
}
