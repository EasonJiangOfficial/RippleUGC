/**
 * UNMATCHED-HOLD recording for the ULTRA Drive READY import (Inc 8,
 * ultra-workflow-v2.md §1 / Phase E).
 *
 * When a READY file cannot be safely attached to its script row (no / bad /
 * ambiguous RUGC code, wrong campaign, row already filled, CAS conflict, no
 * publishable targets), the file is still imported as a Video — the
 * (userId, driveFileId) dedupe marker stays set so the 2-min poll doesn't
 * re-download it forever — but nothing is attached or scheduled. This module
 * makes that hold VISIBLE:
 *
 *   1. `recordAlert` (never-throws atomic upsert) files a SystemAlert under
 *      worker/drive-watch with code DRIVE_READY_UNMATCHED_IMPORT, entity-scoped
 *      to the video so repeated polls dedupe into ONE row (admin System Health).
 *   2. `createNotification` pings the creator's assigned VA (in-app + email,
 *      dedupe-keyed per video) so a human resolves it same-day.
 *
 * RESOLUTION is manual: attach the held video to the right row in-app (PATCH
 * /api/posts/[id] supports setting videoId on a SCHEDULED row), or delete the
 * held Video to free the dedupe marker (safe pre-attach — it has no posts).
 * NOTE the trade-off: because the dedupe marker is set, renaming the file in
 * Drive will NOT re-import it (same driveFileId).
 *
 * NEVER throws — a hold-recording failure must not kill the poll sweep.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { createNotification } from "@/lib/notification-service";
import type { ReadyHoldReason } from "@/lib/drive/ready-import";

export interface ReadyImportHoldInput {
  readonly videoId: string;
  readonly fileName: string;
  readonly folderId: string;
  readonly campaignId: string;
  readonly creatorUserId: string;
  readonly reason: ReadyHoldReason;
  readonly detail: string;
}

/** Human phrasing per hold reason (VA notification body). */
const REASON_LABEL: Record<ReadyHoldReason, string> = {
  "no-code": "its filename has no RUGC code",
  "no-candidate": "its RUGC code matches no script row",
  ambiguous: "its RUGC code matches more than one script row",
  "campaign-mismatch": "its script row belongs to a different campaign",
  "already-filled": "its script row already has a video attached",
  "not-attachable": "its script row is no longer awaiting a video",
  "wrong-phase": "its script row is no longer in an editable state (a cut was already delivered or it is past editing)",
  "attach-conflict": "its script row changed while attaching",
  "no-targets": "no publishable account is configured for the folder",
};

/**
 * Record an unmatched-hold: SystemAlert (admin visibility, deduped per video)
 * + best-effort VA notification. `already-filled` and `attach-conflict` are
 * WARN (often a benign double-export / race); everything else is ERROR.
 */
export async function recordReadyImportHold(
  input: ReadyImportHoldInput,
): Promise<void> {
  const severity =
    input.reason === "already-filled" || input.reason === "attach-conflict"
      ? "WARN"
      : "ERROR";

  // recordAlert never throws (bounded, self-swallowing).
  await recordAlert({
    severity,
    source: ALERT_SOURCES.DRIVE_WATCH,
    code: ALERT_CODES.DRIVE_READY_UNMATCHED_IMPORT,
    message: `ULTRA READY import held: "${input.fileName}" imported but NOT attached — ${REASON_LABEL[input.reason]}. ${input.detail}`,
    entityType: "video",
    entityId: input.videoId,
    context: {
      fileName: input.fileName,
      folderId: input.folderId,
      campaignId: input.campaignId,
      creatorUserId: input.creatorUserId,
      reason: input.reason,
    },
  });

  await notifyAssignedVa(input).catch((err) => {
    console.error(
      `[drive-watch] ready-import hold notification failed for video ${input.videoId}:`,
      err,
    );
  });
}

/**
 * Ping the creator's assigned VA (the human who owns this creator's daily
 * pipeline). Dedupe-keyed per video so the alert doesn't repeat across polls.
 * No assignment → nothing to send; the SystemAlert already covers admin.
 */
async function notifyAssignedVa(input: ReadyImportHoldInput): Promise<void> {
  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId: input.creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) return;

  await createNotification({
    userId: assignment.vaUserId,
    type: "DRIVE_READY_UNMATCHED_IMPORT",
    title: "Drive READY import needs attention",
    body: `"${input.fileName}" was imported but could not be matched to a script row — ${REASON_LABEL[input.reason]}. Attach it to the right post manually (or flag admin).`,
    linkUrl: "/va/approvals",
    dedupeKey: `drive-ready-unmatched:${input.videoId}`,
  });
}
