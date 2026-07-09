/**
 * ULTRA Drive READY import — the prisma-backed executor (Inc 8,
 * ultra-workflow-v2.md §1 / Phase E). The pure matcher / arg shapes live in
 * lib/drive/ready-import.ts; this module runs them against the DB.
 *
 * `importUltraReadyFile` is the drive-watch worker's ONE entry point for an
 * Ultra READY file whose Video row was just created:
 *
 *   parse RUGC code → load candidate script rows → match (fail-closed) →
 *   ATTACH in one $transaction, or record an UNMATCHED-HOLD.
 *
 * THE ATTACH TRANSACTION (all-or-nothing, SubmitAbort-sentinel pattern from
 * lib/editor/pool-submit.ts):
 *   (1) compare-and-set on the row (videoId null + status attachable) →
 *       videoId + PENDING_APPROVAL + FEEDBACK + DONE + editDoneAt +
 *       filledFromDriveAt + resolved hashtags. count !== 1 → abort → hold.
 *   (2) PostTargets: script rows have none → createMany from the folder's
 *       seeds FORCED to PENDING_APPROVAL (zero seeds → abort → hold); a row
 *       that somehow has its own targets gets them aligned instead.
 *   (3) EditTask AVAILABLE|CLAIMED → SUBMITTED, idempotently (count 0 = the
 *       editor already clicked submit — fine).
 *
 * RAIL B9: this module NEVER enqueues a publish job, never writes
 * publishJobId, never touches scheduledAt. An Ultra cut is ALWAYS held at
 * PENDING_APPROVAL — dispatchUltraPost assigns the real posting time when the
 * VA approves (Inc 3). Do not route this through dispatchDriveImportedPost.
 *
 * lib-only (worker + tests import it; never a Next.js page).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveFillHashtags } from "@/lib/drive/slot-fill";
import {
  attachCasArgs,
  codeCandidateQueryArgs,
  editTaskSubmitArgs,
  matchReadyFileToScriptRow,
  parseRugcCode,
  type AttachableCreativePhase,
  type ReadyHoldReason,
  type ScriptRowCandidate,
} from "@/lib/drive/ready-import";
import { recordReadyImportHold } from "@/lib/drive/ready-import-hold";

/**
 * A PostTarget seed from the worker's buildDriveTargetSeeds — everything but
 * the post binding and status, which THIS module forces (scheduledPostId =
 * the matched row; status = PENDING_APPROVAL, always).
 */
export type ReadyTargetSeed = Omit<
  Prisma.PostTargetCreateManyInput,
  "id" | "scheduledPostId" | "status"
>;

export interface UltraReadyImportInput {
  /** The just-created Video row (dedupe marker already set). */
  readonly videoId: string;
  /** Raw Drive file name — the RUGC code carrier. */
  readonly fileName: string;
  readonly folderId: string;
  readonly creatorUserId: string;
  readonly campaignId: string;
  readonly campaignDefaultHashtags: string | null;
  /** Folder-config seeds; must be built with status PENDING_APPROVAL. */
  readonly targetSeeds: ReadonlyArray<ReadyTargetSeed>;
  readonly now: Date;
}

export type UltraReadyImportResult =
  | { readonly outcome: "attached"; readonly postId: string }
  | { readonly outcome: "held"; readonly reason: ReadyHoldReason };

/** Transaction-unwinding sentinel: rolls the attach back, carries the WHY. */
class AttachAbort extends Error {
  constructor(readonly reason: "attach-conflict" | "no-targets") {
    super(`ready-attach aborted: ${reason}`);
    this.name = "AttachAbort";
  }
}

/**
 * Match-first import of one Ultra READY file. Never throws on a hold — every
 * fail-closed verdict records the hold (SystemAlert + VA notification) and
 * returns `{ outcome: "held" }`; only genuine infrastructure errors propagate
 * (the worker's per-file catch logs and moves on; the Video row + dedupe
 * marker survive, so the file simply stays held).
 */
export async function importUltraReadyFile(
  input: UltraReadyImportInput,
): Promise<UltraReadyImportResult> {
  const code = parseRugcCode(input.fileName);
  const candidates: ScriptRowCandidate[] = code
    ? await loadCodeCandidates(input.creatorUserId, code)
    : [];

  const verdict = matchReadyFileToScriptRow(
    candidates,
    code,
    input.campaignId,
  );
  if (verdict.kind === "hold") {
    await hold(input, verdict.reason, verdict.detail);
    return { outcome: "held", reason: verdict.reason };
  }

  const attach = await attachReadyVideoToScriptRow({
    row: verdict.row,
    videoId: input.videoId,
    hashtags: resolveFillHashtags(
      verdict.row.hashtags,
      input.campaignDefaultHashtags,
    ),
    targetSeeds: input.targetSeeds,
    now: input.now,
  });
  if (!attach.ok) {
    await hold(
      input,
      attach.reason,
      attach.reason === "no-targets"
        ? "Neither the row nor the folder config yields a publishable target."
        : `Row ${verdict.row.id} changed mid-attach (filled / decided concurrently) — nothing was written.`,
    );
    return { outcome: "held", reason: attach.reason };
  }

  return { outcome: "attached", postId: verdict.row.id };
}

/**
 * Load the candidate script rows for a parsed code. The where/take shapes come
 * from the test-pinned `codeCandidateQueryArgs`; the select literal is
 * restated inline so Prisma's generic inference narrows the payload to the
 * candidate shape (same pattern as the worker's driveSlotFillStore).
 */
async function loadCodeCandidates(
  creatorUserId: string,
  code: string,
): Promise<ScriptRowCandidate[]> {
  const args = codeCandidateQueryArgs(creatorUserId, code);
  return prisma.scheduledPost.findMany({
    where: args.where,
    select: {
      id: true,
      campaignId: true,
      videoId: true,
      status: true,
      creativePhase: true,
      editorState: true,
      hashtags: true,
    },
    take: args.take,
  });
}

export interface AttachReadyVideoInput {
  readonly row: ScriptRowCandidate;
  readonly videoId: string;
  readonly hashtags: string | null;
  readonly targetSeeds: ReadonlyArray<ReadyTargetSeed>;
  readonly now: Date;
}

export type AttachReadyVideoResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "attach-conflict" | "no-targets" };

/**
 * The atomic attach — ONE $transaction, compare-and-set guarded (see module
 * doc). An abort rolls EVERYTHING back: the row keeps videoId null, no
 * targets are created, the EditTask is untouched.
 */
export async function attachReadyVideoToScriptRow(
  input: AttachReadyVideoInput,
): Promise<AttachReadyVideoResult> {
  try {
    await prisma.$transaction(async (tx) => {
      // (1) The CAS claim — only a still-videoless, still-attachable row.
      const cas = await tx.scheduledPost.updateMany(
        attachCasArgs({
          postId: input.row.id,
          videoId: input.videoId,
          now: input.now,
          hashtags: input.hashtags,
          // Compare-and-set on the EXACT phase the matcher observed — a phase
          // drift between the candidate read and here (pool-submit / revision /
          // accept) makes this match 0 rows → attach-conflict, never a re-stamp.
          // The matcher only returns a match for an ATTACHABLE_PHASE_STATES row,
          // so row.creativePhase is guaranteed to be NOT_STARTED | EDITING.
          expectedCreativePhase: input.row.creativePhase as AttachableCreativePhase,
          expectedEditorState: input.row.editorState,
        }),
      );
      if (cas.count !== 1) throw new AttachAbort("attach-conflict");

      // (2) Targets. Script rows are created with NO PostTargets, so the
      // normal path seeds them from the folder config, forced to
      // PENDING_APPROVAL (never SCHEDULED — rail B9). A row that already has
      // targets (defensive) gets them aligned to the held status instead,
      // mirroring the legacy fill's align step.
      const existingTargets = await tx.postTarget.count({
        where: { scheduledPostId: input.row.id },
      });
      if (existingTargets > 0) {
        await tx.postTarget.updateMany({
          where: { scheduledPostId: input.row.id },
          data: { status: "PENDING_APPROVAL" },
        });
      } else {
        if (input.targetSeeds.length === 0) throw new AttachAbort("no-targets");
        await tx.postTarget.createMany({
          data: input.targetSeeds.map((seed) => ({
            ...seed,
            scheduledPostId: input.row.id,
            status: "PENDING_APPROVAL",
          })),
        });
      }

      // (3) EditTask → SUBMITTED, idempotently (count 0 = already submitted).
      await tx.editTask.updateMany(editTaskSubmitArgs(input.row.id, input.now));
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof AttachAbort) return { ok: false, reason: err.reason };
    throw err;
  }
}

function hold(
  input: UltraReadyImportInput,
  reason: ReadyHoldReason,
  detail: string,
): Promise<void> {
  return recordReadyImportHold({
    videoId: input.videoId,
    fileName: input.fileName,
    folderId: input.folderId,
    campaignId: input.campaignId,
    creatorUserId: input.creatorUserId,
    reason,
    detail,
  });
}
