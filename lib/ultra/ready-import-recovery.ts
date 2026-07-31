/**
 * Recovery for a THROWN Ultra Drive READY import (codex-711 finding #1).
 *
 * `importUltraReadyFile` (lib/drive/ready-attach.ts) NEVER throws on a
 * fail-closed hold — it records the hold and returns `{ outcome: "held" }`.
 * The ONLY thing that propagates out is a genuine runtime error. One such
 * error is a Postgres DEADLOCK: the attach transaction locks
 * ScheduledPost → EditTask, while the editor pool-submit
 * (lib/editor/pool-submit.ts) locks EditTask → ScheduledPost, so two
 * concurrent runs on the SAME (post, task) pair can deadlock and Postgres
 * aborts one side (SQLSTATE 40P01, surfaced by Prisma as P2034).
 *
 * THE BUG THIS CLOSES: the worker's per-file catch merely logs and moves on,
 * but the Video row + its `(userId, driveFileId)` dedupe marker were created
 * BEFORE the attach transaction. So on a deadlock-abort of the attach, the
 * marker survives → every future poll skips the file (it looks "already
 * imported") → the delivery strands with the video attached to NOTHING and NO
 * hold/alert. Silent data loss.
 *
 * THE FIX: recognize the transient tx-conflict and, ONLY for it:
 *   1. record a WARN hold-alert (admin visibility that a deadlock happened),
 *   2. delete the pre-created Video's storage object, then the Video row —
 *      which FREES the dedupe marker so the next 2-min poll re-imports and
 *      re-attaches cleanly (the competing pool-submit has committed by then,
 *      so there is no second writer to deadlock against).
 *
 * Any NON-transient error returns `{ kind: "rethrow" }`: the caller rethrows
 * it to the per-file catch, which keeps today's behavior (Video + marker
 * survive, the file simply stays held for a human) — we must never delete a
 * Video on a bug/infra error we can't prove is a safe-to-retry deadlock. But
 * that path was SILENT: the surviving `(userId, driveFileId)` marker makes every
 * later poll skip the file, so the delivery strands with the video attached to
 * NOTHING and no operator signal. So before rethrowing we record an ERROR-level
 * alert (entity = the stranded video) — visible triage without touching the
 * safe keep-Video-and-marker default (S9).
 *
 * lib-only (the worker imports it; never a Next.js page).
 */
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";

export interface ReadyImportRecoveryInput {
  /** The error `importUltraReadyFile` propagated (NOT a returned hold). */
  readonly error: unknown;
  /** The pre-created Video row (dedupe marker) to free on a transient abort. */
  readonly videoId: string;
  /** Its storage object — deleted before the row so it is never orphaned. */
  readonly storagePath: string;
  readonly fileName: string;
  readonly folderId: string;
  readonly campaignId: string;
  readonly creatorUserId: string;
}

export type ReadyImportRecoveryOutcome =
  /** Transient tx-conflict handled: hold recorded + Video/marker freed for retry. */
  | { readonly kind: "recovered" }
  /** Not a transient conflict — the caller MUST rethrow (keep held, marker kept). */
  | { readonly kind: "rethrow" };

/**
 * Handle a thrown Ultra READY import. Returns `recovered` only for a retryable
 * Postgres tx-conflict (deadlock / serialization) — after recording a WARN
 * alert and deleting the pre-created Video (freeing the dedupe marker for a
 * clean next-poll retry). Every other error returns `rethrow`.
 */
export async function recoverFromReadyImportThrow(
  input: ReadyImportRecoveryInput,
): Promise<ReadyImportRecoveryOutcome> {
  if (!isRetryableTxConflict(input.error)) {
    // Non-transient attach failure: we CANNOT prove it is a safe-to-retry
    // deadlock, so the Video + its dedupe marker are KEPT (the safe default —
    // never destroy a real import on an error we don't understand). But that
    // silently strands the delivery (the marker blocks every future poll), so
    // file an ERROR alert first. Entity-scoped to the video → one row per
    // stranded file; recordAlert never throws, so the rethrow below is
    // unaffected. Reuses the DRIVE_READY_UNMATCHED_IMPORT code (a held,
    // unattached READY import needing manual resolution); `context.reason`
    // distinguishes it from the WARN deadlock-recovered path.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.DRIVE_READY_UNMATCHED_IMPORT,
      message: `Managed READY import FAILED to attach "${input.fileName}" with a non-retryable error — the pre-created video was KEPT (its dedupe marker blocks re-import), so the delivery is stranded and needs manual resolution.`,
      error: input.error,
      entityType: "video",
      entityId: input.videoId,
      context: {
        fileName: input.fileName,
        folderId: input.folderId,
        campaignId: input.campaignId,
        creatorUserId: input.creatorUserId,
        reason: "attach-failed-nontransient",
      },
    });
    return { kind: "rethrow" };
  }

  // (1) Visibility. WARN, not ERROR — a deadlock is a benign race that
  // self-heals on the next poll; recordAlert never throws (bounded, atomic
  // upsert), so this can't derail the recovery.
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.DRIVE_WATCH,
    code: ALERT_CODES.DRIVE_READY_UNMATCHED_IMPORT,
    message: `Managed READY import hit a database deadlock while attaching "${input.fileName}" — the pre-created video was cleaned up and the file will re-import on the next poll.`,
    entityType: "video",
    entityId: input.videoId,
    context: {
      fileName: input.fileName,
      folderId: input.folderId,
      campaignId: input.campaignId,
      creatorUserId: input.creatorUserId,
      reason: "attach-deadlock-retryable",
    },
  });

  // (2) Free the dedupe marker so the next poll retries. Storage FIRST — once
  // the Video row is gone, `storagePath` is the only reference to the object
  // (mirrors the worker's no-targets cleanup). Best-effort on storage: a
  // dangling object is far cheaper than a stranded delivery.
  await deleteStorageObject(input.storagePath).catch((e) =>
    console.warn(
      `[drive-watch] failed to delete storage object ${input.storagePath} during deadlock recovery:`,
      e,
    ),
  );
  await prisma.video.delete({ where: { id: input.videoId } });

  return { kind: "recovered" };
}
