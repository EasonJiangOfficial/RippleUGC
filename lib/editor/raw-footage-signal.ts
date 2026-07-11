/**
 * lib/editor/raw-footage-signal.ts — the ULTRA RAW-upload → editor-pool signal.
 *
 * OWNER INTENT: Ultra creators film their videos and upload the raw clips to
 * their Google Drive RAW inbox; they are NOT expected to touch the Ripple app.
 * So when raw footage lands, the platform must AUTO-POPULATE the editor pool and
 * tell Ripple's editors "footage is ready — go claim it".
 *
 * RAW is metadata-only, ALWAYS. This module never downloads, imports, or creates
 * a Video row from a RAW file (the never-import-raw invariant holds — the READY
 * importer is the only path that touches bytes). It reacts to the ARRIVAL of raw
 * footage (a creator-level signal — creators upload un-coded phone footage, so
 * there is no per-file→row correlation) by:
 *
 *   (1) MINTING an AVAILABLE pool task for each of the creator's open Ultra
 *       script rows that lacks one (idempotent — a P2002 no-op on re-run). This
 *       is belt-and-suspenders over the global 5-min sweep so tasks exist to
 *       stamp in the SAME tick footage arrives.
 *   (2) STAMPING `footageReadyAt` ONCE (null→now) on every AVAILABLE/CLAIMED task
 *       of that creator — the durable "footage is here" flag the editor queue
 *       reads. DONE/SUBMITTED/VOID tasks are never touched; a re-poll never
 *       overwrites an existing stamp.
 *   (3) NOTIFYING the creator's assigned editors (EditorAssignment), falling back
 *       to ALL platform-org editor seats when the creator has none — which fixes
 *       the pre-existing gap where a brand-null Ultra own-content row notified
 *       NOBODY. One ping per (task, editor), dedupe-keyed so a re-poll can't spam.
 *   (4) ALERTING (non-ERROR) when footage arrived but the creator has ZERO open
 *       rows AND zero live tasks — footage with nothing to attach to, staff-visible.
 *
 * A separate {@link restampFootageReadyForCreator} covers the LATE-MINT gap: a
 * script row dropped AFTER the cursor has already passed every RAW file would
 * otherwise never receive the signal (the cursor-gated path above only fires on
 * NEW files). The worker calls it on every tick whose RAW listing is non-empty,
 * independent of the cursor — stamp+notify only, no mint, no orphan alert.
 *
 * lib-only: imported by the worker drive-watch poll. Never imports Next.js.
 */
import { prisma } from "@/lib/prisma";
import { EDIT_TASK_STATUS } from "@/lib/editor/pool";
import { mintOpenUltraRowsForCreator } from "@/lib/editor/pool-mint";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/** The two LIVE (actionable) pool statuses that footage arrival can light up. */
const LIVE_STATUSES = [EDIT_TASK_STATUS.AVAILABLE, EDIT_TASK_STATUS.CLAIMED];

/** Minimal RAW-file metadata the cursor logic needs — NEVER any content. */
export interface RawDriveFileMeta {
  readonly id: string;
  /** Drive RFC-3339 `createdTime`; may be absent on a malformed listing. */
  readonly createdTime?: string | null;
}

/**
 * The RAW files that are NEW relative to the folder's cursor. A null cursor
 * (never polled) means EVERY file is new → the first poll processes the whole
 * inbox. A file with a missing/unparseable `createdTime` is treated as NEW
 * (fail-open — better to re-signal, which is idempotent downstream, than to
 * silently drop footage); such a file re-appears every poll but produces no new
 * side effects (stamp is once-only, notify is deduped, mint is a P2002 no-op).
 */
export function filterNewRawFiles(
  files: readonly RawDriveFileMeta[],
  cursor: Date | null,
): RawDriveFileMeta[] {
  if (cursor === null) return [...files];
  const cutoff = cursor.getTime();
  return files.filter((f) => {
    const t = f.createdTime ? Date.parse(f.createdTime) : NaN;
    if (Number.isNaN(t)) return true; // fail-open (see doc)
    return t > cutoff;
  });
}

/**
 * The next cursor value after processing a poll — the high-water mark over the
 * WHOLE listing (not just the new files), so old files never re-trigger. Never
 * moves backwards below the current cursor. When the listing carries no parseable
 * `createdTime` at all AND there is no prior cursor, advances to `now` so the
 * first poll cannot loop forever on un-dated files.
 */
export function nextRawCursor(
  files: readonly RawDriveFileMeta[],
  cursor: Date | null,
  now: Date = new Date(),
): Date {
  let maxMs = cursor ? cursor.getTime() : 0;
  let sawParseable = false;
  for (const f of files) {
    const t = f.createdTime ? Date.parse(f.createdTime) : NaN;
    if (Number.isNaN(t)) continue;
    sawParseable = true;
    if (t > maxMs) maxMs = t;
  }
  if (!sawParseable && cursor === null) return now;
  return new Date(maxMs);
}

export interface RawFootageSignalSummary {
  /** New AVAILABLE tasks created for the creator's open rows this call. */
  readonly minted: number;
  /** Tasks whose footageReadyAt transitioned null→now this call. */
  readonly stamped: number;
  /** In-app notifications successfully created/deduped this call (task × editor). */
  readonly notified: number;
  /** True when footage arrived but the creator has no live task to attach it to. */
  readonly orphan: boolean;
}

/**
 * Shared stamp+notify core for BOTH the first-arrival signal and the re-stamp
 * sweep below. Select the not-yet-stamped set FIRST (for the notify targets),
 * then stamp with the same null-guard so the write is idempotent even under a
 * concurrent tick, then notify once per (task, editor), deduped.
 */
async function stampAndNotifyLiveTasks(
  creatorUserId: string,
  now: Date,
): Promise<{ stamped: number; notified: number }> {
  const toStamp = await prisma.editTask.findMany({
    where: {
      creatorUserId,
      status: { in: LIVE_STATUSES },
      footageReadyAt: null,
    },
    select: { id: true, scheduledPostId: true },
  });

  let stamped = 0;
  if (toStamp.length > 0) {
    const res = await prisma.editTask.updateMany({
      where: {
        creatorUserId,
        status: { in: LIVE_STATUSES },
        footageReadyAt: null,
      },
      data: { footageReadyAt: now },
    });
    stamped = res.count;
  }

  let notified = 0;
  if (toStamp.length > 0) {
    const targets = await resolveFootageNotifyTargets(creatorUserId);
    for (const task of toStamp) {
      for (const userId of targets) {
        const result = await createNotification({
          userId,
          type: "EDITOR_POOL_TASK_AVAILABLE",
          title: "Footage ready to edit",
          body:
            "The creator uploaded raw footage — this edit is ready to claim in the editor queue.",
          linkUrl: "/editor/queue",
          dedupeKey: `editor-footage-ready:${task.scheduledPostId}:${userId}`,
        }).catch(() => null);
        if (result?.ok) notified += 1;
      }
    }
  }

  return { stamped, notified };
}

/**
 * React to RAW footage arriving for one Ultra creator. See the module doc for the
 * mint → stamp → notify → orphan-alert contract. Idempotent by construction: a
 * second call for the same creator with no new footage re-mints nothing (P2002),
 * re-stamps nothing (the null-guard), and re-notifies nothing (empty stamp set).
 */
export async function signalRawFootageArrived(args: {
  creatorUserId: string;
  /** Count of NEW raw files that triggered this call — for the orphan alert only. */
  newFileCount: number;
  driveWatchFolderId?: string;
  campaignId?: string | null;
  now?: Date;
}): Promise<RawFootageSignalSummary> {
  const { creatorUserId, newFileCount } = args;
  const now = args.now ?? new Date();

  // (1) Mint AVAILABLE tasks for the creator's still-open script rows.
  const { minted } = await mintOpenUltraRowsForCreator(creatorUserId);

  // (2)+(3) Stamp footageReadyAt ONCE on every live task, notify editors.
  const { stamped, notified } = await stampAndNotifyLiveTasks(creatorUserId, now);

  // (4) Orphan: footage arrived but nothing live to attach it to. If any open row
  // existed it was minted above → a live task exists → not an orphan. So a zero
  // live-task count after mint is exactly "zero open rows AND zero live tasks".
  const liveCount = await prisma.editTask.count({
    where: { creatorUserId, status: { in: LIVE_STATUSES } },
  });
  const orphan = liveCount === 0;
  if (orphan) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.ULTRA_RAW_WITHOUT_OPEN_ROW,
      message: `Ultra creator ${creatorUserId} uploaded ${newFileCount} new RAW file(s), but has no open script row or live pool task to attach the footage to.`,
      entityType: "user",
      entityId: creatorUserId,
      context: {
        creatorUserId,
        newFileCount,
        driveWatchFolderId: args.driveWatchFolderId ?? null,
        campaignId: args.campaignId ?? null,
      },
    });
  }

  return { minted, stamped, notified, orphan };
}

export interface FootageRestampSummary {
  /** Tasks whose footageReadyAt transitioned null→now this call. */
  readonly stamped: number;
  /** In-app notifications successfully created/deduped this call (task × editor). */
  readonly notified: number;
}

/**
 * The re-stamp sweep (Inc F1 finding): ground truth is the CURRENT RAW listing,
 * not the cursor. A script row DROPPED AFTER footage already arrived is a gap
 * the cursor-gated {@link signalRawFootageArrived} path can never close on its
 * own — once the cursor advances past every file in the folder,
 * `filterNewRawFiles` returns `[]` forever, so a task minted afterwards by the
 * periodic sweep (footageReadyAt=null) would otherwise never get stamped even
 * though footage physically sits in RAW.
 *
 * Call this whenever the worker's RAW listing is NON-EMPTY, regardless of the
 * cursor/new-file count — it stamps + notifies only THIS creator's still-null
 * live (AVAILABLE/CLAIMED) tasks, via the exact same null-guard + notify-dedupe
 * as the first-arrival path, so a repeat call with nothing new to stamp is a
 * total no-op. Deliberately narrower than {@link signalRawFootageArrived}:
 * does NOT mint (the periodic sweep / the first-arrival path's own mint cover
 * that) and does NOT run the orphan alert (that stays scoped to genuinely-NEW
 * footage arrivals — this sweep runs on every non-empty tick, so re-running it
 * would spam the alert for a creator who simply has no open row at all).
 *
 * Callers MUST only invoke this for an already Ultra-fenced creator/folder
 * (the worker's rawFolderId resolution gates on isUltraCreator before this is
 * ever reached) — this function does not re-check plan.
 */
export async function restampFootageReadyForCreator(args: {
  creatorUserId: string;
  now?: Date;
}): Promise<FootageRestampSummary> {
  const now = args.now ?? new Date();
  return stampAndNotifyLiveTasks(args.creatorUserId, now);
}

/**
 * Resolve WHO to ping for a creator's footage arrival: the editors ASSIGNED to
 * that creator (EditorAssignment) when any exist, else ALL platform-org editor
 * seats (the fallback that closes the brand-null notify-nobody gap). Returns a
 * de-duplicated list of editor userIds; empty only when there is genuinely no
 * platform org / no editor seat to notify.
 */
async function resolveFootageNotifyTargets(
  creatorUserId: string,
): Promise<string[]> {
  const assigned = await prisma.editorAssignment.findMany({
    where: { creatorUserId },
    select: { editorUserId: true },
  });
  const assignedIds = [...new Set(assigned.map((a) => a.editorUserId))];
  if (assignedIds.length > 0) return assignedIds;

  // Fallback: every editor seat of THE platform org (Ripple). A pure read of the
  // single isPlatformOrg row — no creation side effect in the worker hot path.
  const platformOrg = await prisma.user.findFirst({
    where: { isPlatformOrg: true },
    select: { id: true },
  });
  if (!platformOrg) return [];

  const seats = await prisma.brandTeamMember.findMany({
    where: { brandId: platformOrg.id, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: { userId: true },
  });
  return [...new Set(seats.map((s) => s.userId))];
}
