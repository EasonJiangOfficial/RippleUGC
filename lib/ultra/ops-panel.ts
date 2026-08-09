/**
 * lib/ultra/ops-panel.ts — pure read-model derivation for the admin
 * "Today's operations" panel (Inc 9, plan §299). One row per Ultra creator:
 * next post time, assigned VA, and config warnings (missing VA, missing
 * VaProfile, missing READY folder, unset postIntervalMin).
 *
 * TOMBSTONE (2026-08-08): each row also carried `todayTasks` (that creator's
 * PRE/POST `VaWarmupTask` chips for the day) and `missedCount` (their all-time
 * MISSED warmup total). Both went with the in-app warmup product, and so did
 * the F1 per-VA-local-day clamp that existed ONLY to place those chips on the
 * right calendar day — see the tombstone in lib/posts/warmup-gate.ts.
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
 */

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

// TOMBSTONE (2026-08-08): `OpsWarmupTaskInput` (the per-post warmup chip the
// route fetched over a 3-UTC-day superset) and `OpsMissedCountInput` (the
// DB-counted all-time MISSED total per creator) lived here.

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
 * A VA's VaProfile row — presence gates the "no shift profile" warning.
 * (TOMBSTONE 2026-08-08: `timezone` also defined each creator's local "today"
 * window for the warmup chips; it is still selected because presence of the row
 * is the warning's subject and the shape stays stable for callers.)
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
  /** Active (non-archived) campaigns owned by the roster. */
  campaigns: OpsCampaignInput[];
}

// ─── Output shapes (API response) ────────────────────────────────────────────

export interface OpsCreatorRow {
  creatorId: string;
  creatorName: string | null;
  creatorEmail: string;
  nextPostAt: string | null; // ISO, or null when nothing is scheduled
  va: { name: string | null; email: string } | null;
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

// TOMBSTONE (2026-08-08): `DayWindow` + `localDayWindow(now, tz)` lived here —
// the gap-tolerant `[startOfLocalDayUtc(today), startOfLocalDayUtc(tomorrow))`
// bounds that clamped each creator's warmup chips to their VA's local day (F1).
// Nothing on this panel is day-windowed any more.

/** Build the per-creator operations rows. Pure — no I/O, no mutation. */
export function buildOpsRows(input: OpsPanelInput): OpsCreatorRow[] {
  const assignmentByCreator = new Map(
    input.assignments.map((a) => [a.creatorUserId, a]),
  );
  const profileVaIds = new Set(input.vaProfiles.map((p) => p.vaUserId));

  // First upcoming post per creator (input is sorted ASC by scheduledAt).
  const nextPostByCreator = new Map<string, Date>();
  for (const post of input.upcomingPosts) {
    if (!nextPostByCreator.has(post.userId)) {
      nextPostByCreator.set(post.userId, post.scheduledAt);
    }
  }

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

    return {
      creatorId: creator.id,
      creatorName: creator.name,
      creatorEmail: creator.email,
      nextPostAt: nextPostByCreator.get(creator.id)?.toISOString() ?? null,
      va: assignment ? { name: assignment.va.name, email: assignment.va.email } : null,
      warnings: [
        ...vaWarnings,
        ...campaignWarnings(campaignsByCreator.get(creator.id) ?? []),
      ],
    };
  });
}
