/**
 * Lesson-video transcode job — the IO half.
 *
 * Download the source to local disk, probe it, decide (that part is pure and
 * lives in `lib/community/lesson-transcode.ts`), run ffmpeg, upload the
 * rendition, and record the outcome on the Lesson row.
 *
 * Lives in lib/ rather than worker/ for the same reason `runVideoMirrorJob`
 * does: `worker/lesson-transcode.ts` constructs a BullMQ `Worker`, which
 * connects to Redis at import time and can therefore never be imported by a
 * unit test. Every branch worth asserting on has to be on this side of the
 * line. Every external effect enters through {@link LessonTranscodeDeps}, so
 * the tests exercise the decision flow against fakes and NEVER shell out to a
 * real multi-GB encode.
 *
 * ## The failure contract (this is the part that must never regress)
 *
 * A lesson must stay playable no matter what happens here. Playback reads
 * `videoRenditionPath` and falls back to `videoPath`
 * (`resolveLessonVideoPlayback`), so the ONLY way this job could break a lesson
 * is by attaching a rendition that is wrong or absent. Three rules prevent that:
 *
 *  1. The rendition key is written ONLY after the object is successfully
 *     uploaded — never optimistically, never before.
 *  2. The write is CONDITIONAL on `videoPath` still being the source this job
 *     encoded. A leader who replaced the video mid-encode gets zero rows
 *     updated and the stale rendition is deleted, not attached.
 *  3. Every failure path leaves `videoRenditionPath` NULL. FAILED is a status,
 *     not a broken player.
 *
 * ## Terminal vs retryable
 *
 * A MEDIA verdict (ffprobe cannot decode the file, or there is no video stream)
 * is terminal: the handler records FAILED and RETURNS, burning no retry and
 * raising no alert, because an hour of x264 will not make a corrupt file
 * decodable. Anything else — an S3 blip, a missing binary, a killed process —
 * THROWS so BullMQ retries once; on the final attempt the row is stamped FAILED
 * on the way out. The classification itself is `isMediaDecodeFailure`, reused
 * verbatim from the Instagram transcode path rather than re-derived.
 */
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promises as fsPromises } from "node:fs";
import type { LessonTranscodeStatus } from "@prisma/client";
import {
  buildLessonRemuxArgs,
  buildLessonTranscodeArgs,
  lessonRenditionPath,
  moovPosition,
  MOOV_PROBE_BYTES,
  parseLessonVideoProbe,
  planLessonTranscode,
  type LessonTranscodePlan,
  type LessonVideoProbe,
  type MoovPosition,
} from "@/lib/community/lesson-transcode";
import type { LessonTranscodeJobData } from "@/lib/queue";

/**
 * Every external effect this job performs, as one injectable surface.
 *
 * Deliberately structural (no Prisma/S3 types leak in) so a test can satisfy it
 * with object literals. The worker passes the real implementations.
 */
export interface LessonTranscodeDeps {
  /** Read the lesson's CURRENT video + rendition state. `null` if the row is gone. */
  readLesson(lessonId: string): Promise<{
    videoPath: string | null;
    videoRenditionPath: string | null;
    videoTranscodeStatus: LessonTranscodeStatus | null;
  } | null>;
  /**
   * Update the lesson ONLY IF it still points at `expectedVideoPath`. Returns
   * the number of rows written — 0 means the video changed underneath us.
   */
  updateLessonIfVideoUnchanged(
    lessonId: string,
    expectedVideoPath: string,
    data: {
      videoRenditionPath?: string | null;
      videoTranscodeStatus?: LessonTranscodeStatus;
    },
  ): Promise<number>;
  downloadToLocalFile(storagePath: string, localPath: string): Promise<void>;
  uploadLocalFile(
    storagePath: string,
    localPath: string,
    contentType: string,
  ): Promise<void>;
  deleteStorageObject(storagePath: string): Promise<void>;
  /** Raw ffprobe JSON for a local file. Throws on a decode failure. */
  probe(localPath: string): Promise<unknown>;
  /** Run ffmpeg with the given argv. Throws on non-zero exit. */
  runFfmpeg(args: string[]): Promise<void>;
  /** First `MOOV_PROBE_BYTES` of a local file. */
  readHead(localPath: string, bytes: number): Promise<Buffer>;
  /** Size of a local file in bytes, for the log line's compression ratio. */
  fileSize(localPath: string): Promise<number>;
  /** True when the error means the MEDIA is undecodable (vs a tool/infra fault). */
  isMediaDecodeFailure(err: unknown): boolean;
}

export type LessonTranscodeOutcome =
  | { status: "ready"; renditionPath: string; action: "transcode" | "remux" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string }
  /** The row vanished, or its video changed while we worked. Nothing to record. */
  | { status: "discarded"; reason: string };

export interface LessonTranscodeAttempt {
  readonly attemptsMade: number;
  readonly configuredAttempts?: number;
}

/** Is this the last attempt BullMQ will give us? */
function isFinalAttempt(attempt: LessonTranscodeAttempt): boolean {
  const configured = attempt.configuredAttempts ?? 1;
  // `attemptsMade` is 0-based on the first run in the versions this repo pins,
  // but has been 1-based historically. Treat "at or past the ceiling" as final
  // so the pessimistic reading wins — stamping FAILED one attempt early is
  // harmless (the row is rewritten by a later success), never stamping it is
  // not.
  return attempt.attemptsMade + 1 >= configured;
}

/**
 * Run one lesson-transcode job.
 *
 * NEVER throws for a media verdict; THROWS for anything retryable. See the
 * module docblock.
 */
export async function runLessonTranscodeJob(
  data: LessonTranscodeJobData,
  attempt: LessonTranscodeAttempt,
  deps: LessonTranscodeDeps,
): Promise<LessonTranscodeOutcome> {
  const { lessonId, videoPath } = data;

  // ─── Idempotency layer three: re-read the row ────────────────────────────
  // The job id keeps duplicates out of Redis, but a job may sit in the queue
  // for hours behind a long encode, so the world can have moved since it was
  // enqueued. This catches BOTH "the leader replaced the video" and "a previous
  // run of this exact job already produced the rendition" — the latter being
  // the concrete "must not transcode the same asset twice" case, since a
  // successful run followed by a stalled-job replay would otherwise spend
  // another hour of CPU producing byte-identical output.
  const lesson = await deps.readLesson(lessonId);
  if (!lesson) {
    return { status: "discarded", reason: "lesson no longer exists" };
  }
  if (lesson.videoPath !== videoPath) {
    return {
      status: "discarded",
      reason: "lesson video changed after this job was enqueued",
    };
  }
  if (lesson.videoRenditionPath) {
    return {
      status: "discarded",
      reason: "a rendition already exists for this video",
    };
  }

  await deps.updateLessonIfVideoUnchanged(lessonId, videoPath, {
    videoTranscodeStatus: "RUNNING",
  });

  const renditionPath = lessonRenditionPath(videoPath);
  const ext = videoPath.slice(videoPath.lastIndexOf(".") + 1) || "bin";
  const sourceLocal = join(tmpdir(), `lesson-${randomUUID()}.${ext}`);
  const outputLocal = join(tmpdir(), `lesson-${randomUUID()}.web.mp4`);

  try {
    await deps.downloadToLocalFile(videoPath, sourceLocal);

    let probe: LessonVideoProbe;
    try {
      probe = parseLessonVideoProbe(await deps.probe(sourceLocal));
    } catch (err) {
      if (deps.isMediaDecodeFailure(err)) {
        // TERMINAL. Record and return — do not throw, do not retry.
        return await recordFailure(
          deps,
          lessonId,
          videoPath,
          `source is undecodable: ${errMessage(err)}`,
        );
      }
      throw err; // tool/infra — let BullMQ retry.
    }

    let moov: MoovPosition = "unknown";
    try {
      moov = moovPosition(await deps.readHead(sourceLocal, MOOV_PROBE_BYTES));
    } catch {
      // A head read that fails is not a reason to fail the job — "unknown"
      // already means "remux to be safe", which is the correct conservative
      // outcome.
    }

    const plan: LessonTranscodePlan = planLessonTranscode(probe, { moov });
    console.log(
      `[lesson-transcode] lesson=${lessonId} plan=${plan.action} (${plan.reason})`,
    );

    if (plan.action === "unplayable") {
      return await recordFailure(deps, lessonId, videoPath, plan.reason);
    }

    if (plan.action === "skip") {
      const written = await deps.updateLessonIfVideoUnchanged(
        lessonId,
        videoPath,
        { videoTranscodeStatus: "SKIPPED", videoRenditionPath: null },
      );
      return written === 0
        ? { status: "discarded", reason: "video changed during probe" }
        : { status: "skipped", reason: plan.reason };
    }

    const args =
      plan.action === "remux"
        ? buildLessonRemuxArgs(sourceLocal, outputLocal)
        : buildLessonTranscodeArgs(sourceLocal, outputLocal, probe);

    try {
      await deps.runFfmpeg(args);
    } catch (err) {
      if (deps.isMediaDecodeFailure(err)) {
        return await recordFailure(
          deps,
          lessonId,
          videoPath,
          `ffmpeg could not process the source: ${errMessage(err)}`,
        );
      }
      throw err;
    }

    const sourceBytes = await deps.fileSize(sourceLocal).catch(() => 0);
    const outputBytes = await deps.fileSize(outputLocal).catch(() => 0);

    // A rendition BIGGER than its source is a real outcome (a low-bitrate
    // source that trips the container/faststart branch, or pathological
    // content) and adopting it would make the egress bill WORSE while adding a
    // duplicate object. Keep the original and record SKIPPED — the reason
    // string says why, so this does not look like a bug later.
    if (sourceBytes > 0 && outputBytes >= sourceBytes) {
      const written = await deps.updateLessonIfVideoUnchanged(
        lessonId,
        videoPath,
        { videoTranscodeStatus: "SKIPPED", videoRenditionPath: null },
      );
      return written === 0
        ? { status: "discarded", reason: "video changed during encode" }
        : {
            status: "skipped",
            reason: `rendition (${outputBytes}B) was not smaller than the source (${sourceBytes}B)`,
          };
    }

    await deps.uploadLocalFile(renditionPath, outputLocal, "video/mp4");

    // ─── The conditional adopt ───────────────────────────────────────────────
    // Only NOW does a student's playback change, and only if the lesson still
    // points at the video we encoded.
    const written = await deps.updateLessonIfVideoUnchanged(
      lessonId,
      videoPath,
      { videoRenditionPath: renditionPath, videoTranscodeStatus: "READY" },
    );
    if (written === 0) {
      // The leader swapped the video while we were encoding. The object we just
      // uploaded belongs to a video the lesson no longer has — delete it rather
      // than leave it billing forever.
      await deps.deleteStorageObject(renditionPath).catch(() => {});
      return {
        status: "discarded",
        reason: "lesson video changed during encode — rendition discarded",
      };
    }

    const ratio =
      sourceBytes > 0 && outputBytes > 0
        ? (sourceBytes / outputBytes).toFixed(1)
        : "?";
    console.log(
      `[lesson-transcode] lesson=${lessonId} ${plan.action} ${sourceBytes}B -> ${outputBytes}B (${ratio}x) -> ${renditionPath}`,
    );
    return {
      status: "ready",
      renditionPath,
      action: plan.action === "remux" ? "remux" : "transcode",
    };
  } catch (err) {
    // Retryable class. On the LAST attempt, stamp FAILED so the row stops
    // reading PENDING/RUNNING forever and an operator can see what happened;
    // then rethrow either way so BullMQ records the failure and alerts.
    if (isFinalAttempt(attempt)) {
      await deps
        .updateLessonIfVideoUnchanged(lessonId, videoPath, {
          videoTranscodeStatus: "FAILED",
          videoRenditionPath: null,
        })
        .catch(() => {});
    }
    throw err;
  } finally {
    await fsPromises.unlink(sourceLocal).catch(() => {});
    await fsPromises.unlink(outputLocal).catch(() => {});
  }
}

async function recordFailure(
  deps: LessonTranscodeDeps,
  lessonId: string,
  videoPath: string,
  reason: string,
): Promise<LessonTranscodeOutcome> {
  console.warn(`[lesson-transcode] lesson=${lessonId} FAILED — ${reason}`);
  const written = await deps.updateLessonIfVideoUnchanged(lessonId, videoPath, {
    videoTranscodeStatus: "FAILED",
    videoRenditionPath: null,
  });
  return written === 0
    ? { status: "discarded", reason: "video changed before the failure landed" }
    : { status: "failed", reason };
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
