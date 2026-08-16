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
 *   (1) compare-and-set on the row (videoId null + status attachable + phase
 *       within the ATTACHABLE_PHASE_STATES whitelist, as an OR) → videoId +
 *       PENDING_APPROVAL + FEEDBACK + DONE + editDoneAt + filledFromDriveAt +
 *       resolved hashtags. count !== 1 → abort → hold.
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
import { resolveDriveIngestCaption } from "@/lib/drive/auto-caption";
import {
  attachCasArgs,
  codeCandidateQueryArgs,
  editTaskSubmitArgs,
  matchReadyFileToScriptRow,
  parseRugcCode,
  type AttachAccounting,
  type ReadyHoldReason,
  type ScriptRowCandidate,
} from "@/lib/drive/ready-import";
import { recordReadyImportHold } from "@/lib/drive/ready-import-hold";
import {
  lockEditPostRow,
  summarizeAttachSessionBreaks,
} from "@/lib/editor/locked-post";
import { computeSessionNetMs } from "@/lib/editor/breaks";
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";

/** Terminal editor sub-state — a row past editing must not be re-accounted. */
const EDITOR_DONE = "DONE";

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
  /** Folder caption setting — same helper as the normal Drive ingest path. */
  readonly captionMode?: string | null;
  readonly customCaption?: string | null;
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
    description: resolveDriveIngestCaption({
      mode: input.captionMode,
      customCaption: input.customCaption,
      fileName: input.fileName,
      existingCaption: verdict.row.description,
    }),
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

  // ATTACH PATH 7 of 7 — ULTRA READY code-matched attach. The CAS above wrote
  // videoId + PENDING_APPROVAL in one transaction, so this row is both the
  // newest arrival AND one of the few that can genuinely be acted on: an Ultra
  // script row lands in PENDING_APPROVAL, which is exactly the state the
  // Approve/Deny buttons require.
  //
  // Placed after the transaction has COMMITTED, never inside it. Minting in the
  // same transaction would hand out a token that a later `AttachAbort` rollback
  // silently un-writes, and a token nobody can account for is worse than a
  // slightly later mint.
  //
  // This row can gain a video MORE THAN ONCE: a VA revision detaches it
  // (`lib/va/brand-decision.ts` writes videoId: null) and the editor's
  // re-exported READY file re-attaches here. The sync's video-identity check is
  // what makes that rotate the token instead of leaving the brand's URL
  // pointing at a superseded cut.
  await syncReviewLinkForPostSafe(verdict.row.id);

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
      description: true,
    },
    take: args.take,
  });
}

export interface AttachReadyVideoInput {
  readonly row: ScriptRowCandidate;
  readonly videoId: string;
  readonly hashtags: string | null;
  readonly description: string;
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
      // (0) F1/F3 — LOCK + re-read the authoritative pre-CAS state. The lock
      // serializes this attach against a concurrent route FINISH / pool submit
      // on the SAME post (ScheduledPost → EditTask order, preserving the Inc-8
      // deadlock-recovery contract). The pre-state decides accounting: after the
      // CAS writes DONE we can no longer tell whether this attach COMPLETED an
      // in-progress edit (must account) or landed after pool-submit already
      // finished (must NOT re-count, and must preserve the original editDoneAt).
      const pre = await lockEditPostRow(tx, input.row.id);

      // Accounting only when the attach itself is the finishing act. When the row
      // is already DONE (submit-before-poll), `accounting` stays null → the CAS
      // omits editDoneAt/editNetMs/editBreakCount, preserving the earlier finish.
      let accounting: AttachAccounting | null = null;
      if (pre && pre.editorState !== EDITOR_DONE) {
        const { closedMs, closedCount } = await summarizeAttachSessionBreaks(
          tx,
          input.row.id,
          pre.editStartedAt,
          input.now,
        );
        accounting = {
          editNetMs:
            pre.editNetMs + computeSessionNetMs(pre.editStartedAt, input.now, closedMs),
          editBreakCount: pre.editBreakCount + closedCount,
        };
      }

      // (1) The CAS claim — ONE guarded updateMany: still-videoless, status in
      // the attachable set, AND phase anywhere in the ATTACHABLE_PHASE_STATES
      // whitelist (OR). A benign transition since the candidate read (pool
      // accept, pool submit → FEEDBACK/DONE) stays inside the whitelist and
      // still attaches; count 0 only remains for genuine conflicts (videoId
      // set / status flipped / phase left the whitelist / row gone) → hold.
      const cas = await tx.scheduledPost.updateMany(
        attachCasArgs({
          postId: input.row.id,
          videoId: input.videoId,
          now: input.now,
          hashtags: input.hashtags,
          description: input.description,
          accounting,
        }),
      );
      if (cas.count !== 1) throw new AttachAbort("attach-conflict");

      // Now that the CAS landed DONE, close any still-open break to `now`. On the
      // accounting path this persists the break we just counted; on the
      // attach-only (already-DONE) path it repairs a legacy orphan open break for
      // the UI WITHOUT changing accumulators (its time was never added).
      await tx.editBreak.updateMany({
        where: { scheduledPostId: input.row.id, endedAt: null },
        data: { endedAt: input.now },
      });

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
