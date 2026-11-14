/**
 * Server-side daily generation of REAL empty draft rows for the planner.
 *
 * GOAL
 * ────
 * A creator who set `Campaign.dailyVideos = N` (e.g. Frase = 3) should see N
 * real, empty, fillable draft rows for TODAY — accumulating day to day. Unlike
 * the prior CLIENT-SIDE synthetic "placeholder" approach (reverted), these are
 * PERSISTED `ScheduledPost` rows, identical in shape to a POST /api/posts/draft
 * row: no video, no targets, `description: ""`, `creativePhase: NOT_STARTED`,
 * `status: SCHEDULED`. They render as normal fillable rows in the planner and
 * survive day to day until the user fills or deletes them.
 *
 * WHY THESE ROWS ARE PUBLISH-SAFE
 * ───────────────────────────────
 *   - videoId is null and there are no targets → the publish-recovery sweep
 *     skips "videoless/targetless SCHEDULED shells" (lib/posts/recover-scheduled.ts),
 *     so an empty draft never reaches the publish path.
 *   - Rows are dated TODAY (the local-day window), never the past — so they are
 *     never even overdue.
 *
 * ANCHOR AT TODAY (no backfill)
 * ─────────────────────────────
 * We only ever generate for the single local day `today`. We never backfill
 * past days. A campaign whose local `createdAt` day is AFTER today (clock
 * skew / a future campaign) is skipped.
 *
 * DEFICIT, NOT DUPLICATE
 * ──────────────────────
 * Per campaign we count EVERY real ScheduledPost whose `scheduledAt` lands in
 * today's local-day window (any status / phase — a filled-or-posted slot still
 * counts so today's quota never re-grows once met). `deficit = max(0,
 * dailyVideos − count)`.
 *
 * ANTI-RUNAWAY BOUND
 * ──────────────────
 * Unfilled rows accumulate day to day. To stop an idle creator from piling up
 * forever, if a campaign already has ≥ 120 EMPTY unfilled
 * drafts (videoId null AND no targets), we create 0 for it today.
 *
 * This is a plan-independent generation safety ceiling, not a creator planning
 * quota. Manual draft creation remains separately rate-limited and can exceed
 * it; this job alone stops adding empty shells once the campaign reaches 120.
 *
 * RACE TOLERANCE
 * ──────────────
 * Generation takes the same owner → campaign → folder locks as Drive imports
 * and consolidation, then rechecks eligibility and occupancy. A stale campaign
 * list cannot create shells on a source that was archived while waiting.
 *
 * MULTI-FOLDER DEALS (F1)
 * ───────────────────────
 * A deal with more than one owned DriveWatchFolder is in multi-folder mode —
 * the SAME count lib/drive/folder-queue.ts and the worker use — and there a
 * folder's queue never claims a NULL-provenance targetless row. So every shell
 * on such a deal is born with a folder: the day's target (still PER DEAL, never
 * multiplied) is dealt round-robin across the ACTIVE folders, oldest first
 * (`assignShellFolders`). Today-and-later untouched shells (description "",
 * NOT_STARTED) that still have no folder are repaired the same way under the
 * same locks; a row the creator wrote on is never dealt one. Deleting a folder
 * hands its unfilled rows back at once (deleteWatchFolderInTx, any deal); as a
 * backstop, on every deal generating rows, an open row whose folder is no
 * longer this deal's (deleted or moved) loses that dead id here too.
 * An import still never guesses: provenance is decided here, not at import.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createScheduledPostRows } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { loadNewPostRequireApproval } from "@/lib/posts/load-new-post-approval-default";
import { loadAutoDailyRowsEnabled } from "@/lib/posts/load-auto-daily-rows-enabled";
import { sameRailWhere } from "@/lib/connected-account/rails";

/**
 * Cap on accumulated EMPTY unfilled drafts (videoId null AND no targets) per
 * campaign. Once a campaign holds this many, daily
 * generation stops adding more until the creator fills or deletes some.
 * The 120 ceiling preserves the largest existing safety bound for every plan;
 * it is not enforced by the manual draft route.
 */
export const MAX_UNFILLED_AUTO_ROWS = 120;

/** Local-day window expressed as a UTC half-open interval `[startUtc, endUtc)`. */
export interface LocalDayWindow {
  /** UTC instant at which the local day begins (inclusive). */
  readonly startUtc: Date;
  /** UTC instant at which the local day ends (exclusive). */
  readonly endUtc: Date;
}

export interface EnsureDailyRowsArgs {
  /** The user whose campaigns to fill. */
  readonly userId: string;
  /** Client's local date `YYYY-MM-DD`. The ONLY day we generate for. */
  readonly today: string;
  /**
   * `new Date().getTimezoneOffset()` from the client (minutes). The browser's
   * convention: local = UTC − offset (EST → 300, i.e. UTC is 5h ahead). So a
   * local wall-clock time T maps to UTC = T + offset.
   */
  readonly tzOffsetMinutes: number;
}

export interface EnsureDailyRowsResult {
  /** How many empty draft rows this call created across all campaigns. */
  readonly created: number;
}

/** Parsed `YYYY-MM-DD` components, or null when malformed. */
interface DateParts {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number; // 1-31
}

/**
 * Parse a `YYYY-MM-DD` string into numeric parts. Returns null when the string
 * is malformed or the components are out of range. Pure — exported for tests.
 */
export function parseLocalDate(date: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * The UTC half-open interval `[startUtc, endUtc)` covering the local day
 * `today`. Because a local wall-clock time T maps to UTC = T + offset, midnight
 * local maps to `Date.UTC(y, m-1, d) + offsetMs`. Pure — exported for tests.
 *
 * Returns null when `today` is malformed.
 */
export function localDayWindowUtc(
  today: string,
  tzOffsetMinutes: number,
): LocalDayWindow | null {
  const parts = parseLocalDate(today);
  if (parts === null) return null;
  const offsetMs = tzOffsetMinutes * 60_000;
  const startUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0) + offsetMs;
  const endUtc = startUtc + 86_400_000;
  return { startUtc: new Date(startUtc), endUtc: new Date(endUtc) };
}

/**
 * Local hour for slot `s` of `n` videos/day. Slot 0 → 09:00, then each slot
 * steps `12 / n` hours so 3/day lands at 09:00, ~13:00, ~17:00 — matching the
 * old client placeholder spacing. Clamped to ≤ 23 so a high `n` never spills
 * into the next day. Pure — exported for tests.
 */
export function slotLocalHour(slot: number, perDay: number): number {
  const stepHours = perDay > 1 ? 12 / perDay : 0;
  const hour = 9 + Math.round(slot * stepHours);
  return Math.min(hour, 23);
}

/**
 * UTC `Date` for slot `s` on the local day `today`. Converts the slot's local
 * wall-clock time to UTC via `Date.UTC(...) + offsetMs` (local T → UTC T+offset).
 * Pure — exported for tests. Returns null when `today` is malformed.
 */
export function slotScheduledAtUtc(
  today: string,
  slot: number,
  perDay: number,
  tzOffsetMinutes: number,
): Date | null {
  const parts = parseLocalDate(today);
  if (parts === null) return null;
  const hour = slotLocalHour(slot, perDay);
  const offsetMs = tzOffsetMinutes * 60_000;
  const utcMs = Date.UTC(parts.year, parts.month - 1, parts.day, hour, 0, 0) + offsetMs;
  return new Date(utcMs);
}

/** Minimal campaign shape the generation engine reads. */
interface ActiveCampaign {
  readonly id: string;
  readonly dailyVideos: number;
  readonly createdAt: Date;
  readonly masterCampaignId: string | null;
}

/** A row to be inserted via `createMany`. */
interface DraftRowInput {
  readonly userId: string;
  readonly campaignId: string;
  readonly driveWatchFolderId: string | null;
  readonly description: "";
  readonly scheduledAt: Date;
  readonly status: "SCHEDULED";
  readonly creativePhase: "NOT_STARTED";
  /**
   * Approval default for a brand-new row: the creator's Settings switch
   * (`loadNewPostRequireApproval`, owner 2026-10-23), else
   * NEW_POST_REQUIRE_APPROVAL (OFF since owner 2026-10-22). These rows carry no video and so can never publish as
   * they stand; the planner slide-out reads the PERSISTED column to draw its
   * toggle, so the default is written explicitly; see NEW_POST_REQUIRE_APPROVAL for why never as a column default.
   */
  readonly creatorRequireApproval: boolean;
  readonly sortOrder: number;
}

/**
 * Whether a campaign created at `createdAt` (local time) should be considered
 * for generation on local day `today`. We skip campaigns whose local-creation
 * day is strictly AFTER `today` (clock skew / future campaign). A campaign
 * created on or before today is eligible — we anchor at today regardless. Pure.
 */
export function isCampaignEligibleForDay(
  createdAt: Date,
  window: LocalDayWindow,
): boolean {
  // The campaign exists for today's window as long as it was created before
  // the window ends. A createdAt at/after endUtc means it is a future-day
  // campaign relative to `today` → skip.
  return createdAt.getTime() < window.endUtc.getTime();
}

/** One owned DriveWatchFolder of a deal, as the shell assignment reads it. */
export interface ShellFolder {
  readonly id: string;
  readonly createdAt: Date;
  readonly isActive: boolean;
}

/**
 * The folder for each of `count` new shells on ONE day of ONE deal. Pure.
 *
 *   - 0 or 1 owned folder: that folder (or null) for every shell — exactly the
 *     old sole-folder stamp, active or not.
 *   - 2+ owned folders: only ACTIVE folders take shells, ordered by createdAt
 *     then id. Folder i owns the day's virtual slots i, i+k, i+2k, … and each
 *     shell goes to the folder whose next free slot comes first, counting the
 *     rows `have` already gives it that day. A fresh day of 5 over 2 folders is
 *     A,B,A,B,A (the remainder goes to the earliest folders), and a top-up only
 *     fills the folders that are short. No active folder: null (nothing imports).
 */
export function assignShellFolders(
  owned: readonly ShellFolder[],
  have: ReadonlyMap<string, number>,
  count: number,
): Array<string | null> {
  if (owned.length <= 1) return Array.from({ length: count }, () => owned[0]?.id ?? null);
  const active = owned
    .filter((f) => f.isActive)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (active.length === 0) return Array.from({ length: count }, () => null);
  const k = active.length;
  const filled = active.map((f) => have.get(f.id) ?? 0);
  const out: string[] = [];
  for (let n = 0; n < count; n++) {
    let best = 0;
    for (let i = 1; i < k; i++) if (i + k * filled[i] < best + k * filled[best]) best = i;
    filled[best]++;
    out.push(active[best].id);
  }
  return out;
}

/**
 * Generate the deficit of empty draft rows for each active campaign on the
 * client's local day `today`. Idempotent (deficit-based): repeated calls on the
 * same day converge to `dailyVideos` real rows per campaign (capped by the
 * anti-runaway bound on accumulated empty drafts).
 */
export async function ensureDailyRows(
  args: EnsureDailyRowsArgs,
): Promise<EnsureDailyRowsResult> {
  const { userId, today, tzOffsetMinutes } = args;

  const window = localDayWindowUtc(today, tzOffsetMinutes);
  if (window === null) {
    // Malformed date — the route validates this, but defend in depth.
    return { created: 0 };
  }

  // Settings -> My planner's switch. Opting out skips only row CREATION
  // (below, per campaign); the shell hygiene still runs, so a dangling folder
  // id is cleared for a creator who later turns the rows back on.
  const autoRowsEnabled = await loadAutoDailyRowsEnabled(userId);

  const campaigns = (await prisma.campaign.findMany({
    // Communities (owning brand orgType === COMMUNITY) are metrics-only — you
    // can't post videos "for" a community, so they must never generate postable
    // daily rows. Keep own (brandId null) + partnered-brand campaigns.
    // isMaster campaigns are admin group TEMPLATES (excluded from GET
    // /api/campaigns) — posts tied to them render as "uncategorized".
    where: {
      userId,
      isMaster: false,
      archivedAt: null,
      OR: [
        { brandId: null },
        { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } },
      ],
    },
    select: {
      id: true,
      dailyVideos: true,
      createdAt: true,
      masterCampaignId: true,
    },
  })) as ActiveCampaign[];

  let eligible = campaigns.filter(
    (c) =>
      c.dailyVideos > 0 && isCampaignEligibleForDay(c.createdAt, window),
  );
  if (eligible.length === 0) return { created: 0 };

  // Hygiene: legacy empty shells tied to isMaster templates (created before
  // isMaster was excluded). Soft-cancel so they vanish from the planner.
  await prisma.scheduledPost.updateMany({
    where: {
      userId,
      status: "SCHEDULED",
      videoId: null,
      targets: { none: {} },
      creativePhase: "NOT_STARTED",
      description: "",
      campaign: { isMaster: true },
    },
    data: { status: "CANCELLED" },
  });

  // Snapshot reads above only select candidates. Revalidate all writes after
  // the same locks used by imports/consolidation, in a stable global order.
  const candidateIds = eligible.map(c => c.id).sort();
  const created = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    for (const campaignId of candidateIds) {
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${campaignId} FOR UPDATE`;
    }
    eligible = (await tx.campaign.findMany({
      where: {
        id: { in: candidateIds }, userId, isMaster: false, archivedAt: null,
        OR: [{ brandId: null }, { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } }],
      },
      select: { id: true, dailyVideos: true, createdAt: true, masterCampaignId: true },
    })).filter(c => c.dailyVideos > 0 && isCampaignEligibleForDay(c.createdAt, window));
    if (!eligible.length) return 0;

    // ⛳ THE ACCOUNTS GATE, PER CAMPAIGN (owner, 2026-08-14) — the root-cause
    // half of the fix; see lib/posts/require-linked-account-campaign.ts for the
    // whole-user version this complements at the creation routes.
    //
    // THIS is what stops the specific bug that motivated both: production held
    // 1,334 overdue ScheduledPost rows with no video and no PostTarget — empty
    // planner shells generated, day after day, for a campaign nothing was ever
    // connected to. A campaign with `dailyVideos > 0` but zero LIVE linked
    // accounts must generate ZERO shell rows here. Do not relax this back to
    // "any active campaign" — accumulating unfillable rows forever is exactly
    // the bug this filter exists to stop, and it is invisible in the moment
    // (each row alone looks harmless) which is why it went unnoticed this long.
    const linkedAccountCampaignIds = new Set(
      (
        await tx.connectedAccount.findMany({
          where: {
            userId,
            disconnectedAt: null,
            campaignId: { in: eligible.map((c) => c.id) },
            // A tracking-only account (added by username) cannot post, so a
            // deal holding only those gets no fillable shells either.
            ...sameRailWhere(true),
          },
          select: { campaignId: true },
          distinct: ["campaignId"],
        })
      )
        .map((a) => a.campaignId)
        .filter((id): id is string => id !== null),
    );
    eligible = eligible.filter((c) => linkedAccountCampaignIds.has(c.id));
    if (eligible.length === 0) return 0;

    // Sync stale replica dailyVideos from the linked master (e.g. Phrasely master
    // raised to 6/day but the creator copy still reads 2 from join time).
    const masterIds = [
      ...new Set(
        eligible
          .map((c) => c.masterCampaignId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (masterIds.length > 0) {
      const masters = await tx.campaign.findMany({
        where: { id: { in: masterIds } },
        select: { id: true, dailyVideos: true },
      });
      const masterDaily = new Map(masters.map((m) => [m.id, m.dailyVideos]));
      eligible = await Promise.all(
        eligible.map(async (campaign) => {
          if (!campaign.masterCampaignId) return campaign;
          const masterDv = masterDaily.get(campaign.masterCampaignId);
          if (masterDv === undefined || masterDv === campaign.dailyVideos) {
            return campaign;
          }
          await tx.campaign.update({
            where: { id: campaign.id },
            data: { dailyVideos: masterDv },
          });
          return { ...campaign, dailyVideos: masterDv };
        }),
      );
      eligible = eligible.filter(
        (c) =>
          c.dailyVideos > 0 && isCampaignEligibleForDay(c.createdAt, window),
      );
      if (eligible.length === 0) return 0;
    }

    // Locked, so a pause, delete or move waits for this commit. A folder
    // INSERTED meanwhile can be missed (drive-watch's no-consent fast path
    // takes no lock): it gets no shells until the next run, and a folder this
    // run does stamp can still claim its shells (provenance-first queue).
    const folders = await tx.$queryRaw<Array<ShellFolder & { campaignId: string }>>(Prisma.sql`
      SELECT id, "campaignId", "createdAt", "isActive" FROM "DriveWatchFolder"
      WHERE "userId"=${userId} AND "campaignId" IN (${Prisma.join(eligible.map(c => c.id))})
      ORDER BY id FOR UPDATE
    `);
    const ownedFolders = new Map<string, ShellFolder[]>();
    for (const folder of folders) {
      ownedFolders.set(folder.campaignId, [...(ownedFolders.get(folder.campaignId) ?? []), folder]);
    }
    const dayOf = (at: Date) => Math.floor((at.getTime() - window.startUtc.getTime()) / 86_400_000);
    let total = 0;
    const offsetBase = Date.now() % 1_000_000;
    // The creator's "Require approval by default" (owner 2026-10-23), read
    // once and only when a row is actually going to be created.
    let requireApprovalDefault: boolean | undefined;

    for (const campaign of eligible) {
      const owned = ownedFolders.get(campaign.id) ?? [];
      // Rows each folder already holds, per local day (0 = today), any status.
      const haveByDay = new Map<number, Map<string, number>>();
      const countRow = (day: number, folderId: string) => {
        const have = haveByDay.get(day) ?? new Map<string, number>();
        haveByDay.set(day, have.set(folderId, (have.get(folderId) ?? 0) + 1));
      };
      const assign = (day: number, count: number) => {
        const picks = assignShellFolders(owned, haveByDay.get(day) ?? new Map(), count);
        for (const id of picks) if (id) countRow(day, id);
        return picks;
      };
      // Today-and-later open, videoless, targetless rows. Past rows are left alone.
      const open: Prisma.ScheduledPostWhereInput = {
        userId, campaignId: campaign.id, scheduledAt: { gte: window.startUtc },
        videoId: null, targets: { none: {} }, status: "SCHEDULED",
      };
      // A folder deleted from this deal (or moved off it) can leave its id on
      // the rows it held: a bare column, no FK, and no queue ever claims that
      // id again. DELETE /api/campaigns/[id]/drive-watch releases them itself
      // (deleteWatchFolderInTx), so this is the backstop for rows left before
      // that, on deals still generating. Clear it on EVERY such deal: NULL is
      // what a sole folder's queue claims, and what the repair below deals out.
      const ownedIds = owned.map((f) => f.id);
      await tx.scheduledPost.updateMany({
        where: { ...open, driveWatchFolderId: { not: null, ...(ownedIds.length ? { notIn: ownedIds } : {}) } },
        data: { driveWatchFolderId: null },
      });
      const activeIds = owned.filter((f) => f.isActive).map((f) => f.id);
      if (owned.length > 1 && activeIds.length > 0) {
        for (const row of await tx.scheduledPost.findMany({
          where: { userId, campaignId: campaign.id, scheduledAt: { gte: window.startUtc }, driveWatchFolderId: { in: activeIds } },
          select: { scheduledAt: true, driveWatchFolderId: true },
        })) countRow(dayOf(row.scheduledAt), row.driveWatchFolderId!);
        // Repair: UNTOUCHED auto shells with no folder (pre-F1 shells, other
        // writers' empty rows, the dangling ones just cleared). A row the
        // creator wrote on keeps NULL: Drive fills it by caption inside ONE
        // folder's scope, so a guessed folder would be a wrong pin for good.
        // The write re-checks the shell shape.
        const unassigned: Prisma.ScheduledPostWhereInput = {
          ...open, description: "", creativePhase: "NOT_STARTED", driveWatchFolderId: null,
        };
        const shells = await tx.scheduledPost.findMany({
          where: unassigned, select: { id: true, scheduledAt: true },
          orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
        });
        const repairs = new Map<string, string[]>();
        for (let i = 0; i < shells.length;) {
          const day = dayOf(shells[i].scheduledAt);
          let j = i;
          while (j < shells.length && dayOf(shells[j].scheduledAt) === day) j++;
          assign(day, j - i).forEach((folderId, n) => {
            repairs.set(folderId!, [...(repairs.get(folderId!) ?? []), shells[i + n].id]);
          });
          i = j;
        }
        for (const [folderId, ids] of repairs) {
          await tx.scheduledPost.updateMany({ where: { AND: [unassigned, { id: { in: ids } }] }, data: { driveWatchFolderId: folderId } });
        }
      }

      if (!autoRowsEnabled) continue;

      // Today's slot occupancy: ANY real row (any status/phase) in the window
      // counts so a filled-or-posted slot never re-grows the deficit.
      const todayCount = await tx.scheduledPost.count({
        where: {
          userId,
          campaignId: campaign.id,
          scheduledAt: { gte: window.startUtc, lt: window.endUtc },
        },
      });
      const deficit = Math.max(0, campaign.dailyVideos - todayCount);
      if (deficit === 0) continue;

      // Anti-runaway: if accumulated EMPTY unfilled drafts already hit the
      // cap, create nothing for this campaign today.
      const unfilledCount = await tx.scheduledPost.count({
        where: {
          userId,
          campaignId: campaign.id,
          videoId: null,
          targets: { none: {} },
          // Only LIVE unfilled drafts count toward the anti-runaway cap.
          // Dismissed auto-shells are soft-cancelled (status → CANCELLED, a
          // terminal state) while keeping videoId=null + no targets, so without
          // this predicate they'd match forever and permanently freeze daily
          // generation once ≥ MAX_UNFILLED_AUTO_ROWS accumulate. Excluding them
          // restores the documented "delete/dismiss to recover" path.
          status: { not: "CANCELLED" },
        },
      });
      if (unfilledCount >= MAX_UNFILLED_AUTO_ROWS) continue;

      // Never let the day's fill push total empty drafts past the cap.
      const room = MAX_UNFILLED_AUTO_ROWS - unfilledCount;
      const toCreate = Math.min(deficit, room);
      if (toCreate <= 0) continue;

      requireApprovalDefault ??= await loadNewPostRequireApproval(userId);
      const folderFor = assign(0, toCreate);
      const rows: DraftRowInput[] = [];
      for (let slot = 0; slot < toCreate; slot++) {
        const scheduledAt = slotScheduledAtUtc(
          today,
          // Number new rows into the UNFILLED remainder of the day, not from 0.
          // An incremental same-day fill (deficit>0 with todayCount>0, e.g. a
          // mid-day dailyVideos raise or a deleted row) must not restart at
          // 09:00 and clone an existing slot — mirrors script-drop's
          // `droppedToday + slot`.
          todayCount + slot,
          campaign.dailyVideos,
          tzOffsetMinutes,
        );
        if (scheduledAt === null) continue;
        rows.push({
          userId,
          campaignId: campaign.id,
          driveWatchFolderId: folderFor[slot],
          description: "",
          scheduledAt,
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          creatorRequireApproval: requireApprovalDefault,
          // Distinct sortOrder per row so they don't collide; mirrors the
          // POST /api/posts/draft offset convention (INITIAL_TOP + small offset).
          // `total` makes the offset unique across campaigns within this call.
          sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + total + slot,
        });
      }

      if (rows.length > 0) {
        // Shared scheduling layer (lib/scheduling/create.ts) — batch variant.
        // Videoless, targetless, no publish job.
        //
        // ⚠️ NOTE for the credits implementer: this path is reached from a
        // WORKER CRON as well as from the client. `runDailyDiscordDigest` →
        // `prepareCreatorForDigest` calls it, so a naive "a row costs a
        // credit" rule would start charging users from a Discord digest.
        await createScheduledPostRows(
          {
            origin: "PLANNER_DAILY_ROWS",
            userId,
            campaignId: campaign.id,
            hasVideo: false,
            hasTargets: false,
            willPublish: false,
          },
          () => tx.scheduledPost.createMany({ data: rows }),
        );
        total += rows.length;
      }
    }

    return total;
  });

  return { created };
}
