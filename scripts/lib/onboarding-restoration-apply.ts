import type { PrismaClient } from "@prisma/client";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLessonVideoPlayback, lessonRenditionPath } from "../../lib/community/lesson-transcode";
import { isLessonUploadPath } from "../../lib/community/lesson-upload-limits";
import { hashFile, verifySource } from "./onboarding-restoration-files";
import { reserveLessons, attachVerifiedVideo, attachRoadmapMappings, readSettings, assertBaseline } from "./onboarding-restoration-db";
import { validateRestorationPlan, type PlannedVideo, type RestorationPlan } from "./onboarding-restoration-plan";
export interface StorageOps {
  headObject(key: string): Promise<{ contentLength: number | null; contentType: string | null } | null>;
  uploadLocalFile(key: string, file: string, contentType: string): Promise<void>;
  downloadToLocalFile(key: string, file: string): Promise<void>;
  createSignedDownloadUrl(key: string, expires?: number): Promise<string>;
}
export interface RestorationReceipt { planSha256: string; videos: Record<string, { lessonId: string; storageKey: string; bytes: number; sha256: string; verified?: boolean; attached?: boolean; transcodeConfirmed?: boolean; transcodeStatus?: string | null; playback?: string }>; mapping?: string; complete?: boolean; }
export async function verifyStoredSource(storage: StorageOps, video: PlannedVideo): Promise<void> {
  const head = await storage.headObject(video.storageKey);
  if (!head || head.contentLength !== video.bytes || head.contentType?.split(";")[0] !== "video/mp4") throw new Error(`Stored size/type did not match: ${video.slug}`);
  const dir = await mkdtemp(join(tmpdir(), "ripple-onboarding-verify-"));
  const file = join(dir, "source.mp4");
  try {
    await storage.downloadToLocalFile(video.storageKey, file);
    if (await hashFile(file) !== video.sha256) throw new Error(`Stored source hash did not match: ${video.slug}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function verifySourceRange(storage: StorageOps, video: PlannedVideo): Promise<void> {
  const signed = await storage.createSignedDownloadUrl(video.storageKey, 60);
  const response = await fetch(signed, { headers: { Range: "bytes=0-65535" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (response.status !== 206 || response.headers.get("content-range") !== `bytes 0-65535/${video.bytes}`) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Source byte-range playback was not confirmed: ${video.slug}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const localHead = (await readFile(video.sourcePath)).subarray(0, 65536);
  if (bytes.length !== 65536 || !bytes.equals(localHead)) throw new Error(`Source range bytes differed: ${video.slug}`);
}
/** All source checks precede writes. Object bytes precede lesson attachment;
 * all nine attachments precede the atomic settings CAS. Receipts describe
 * observations only: a retry rechecks actual DB/S3 instead of trusting flags. */
export async function applyRestoration(args: {
  db: PrismaClient; storage: StorageOps; plan: RestorationPlan; receipt: RestorationReceipt;
  saveReceipt(receipt: RestorationReceipt): Promise<void>;
  enqueue(data: { lessonId: string; videoPath: string }): Promise<boolean>;
  verifyFile?: typeof verifySource; verifyStored?: typeof verifyStoredSource; verifyRange?: typeof verifySourceRange;
}): Promise<void> {
  const { db, storage, plan, receipt, saveReceipt } = args;
  validateRestorationPlan(plan);
  for (const video of plan.videos) await (args.verifyFile ?? verifySource)(video);
  assertBaseline(await readSettings(db), plan);
  await reserveLessons(db, plan);
  for (const video of plan.videos) {
    if (!isLessonUploadPath(video.storageKey, plan.orgId, video.lessonId)) throw new Error("Invalid upload path");
    const row = { lessonId: video.lessonId, storageKey: video.storageKey, bytes: video.bytes, sha256: video.sha256 };
    receipt.videos[video.slug] = row;
    await saveReceipt(receipt);
    const head = await storage.headObject(video.storageKey);
    if (!head) await storage.uploadLocalFile(video.storageKey, video.sourcePath, "video/mp4");
    await (args.verifyStored ?? verifyStoredSource)(storage, video);
    receipt.videos[video.slug].verified = true;
    await saveReceipt(receipt);
    await attachVerifiedVideo(db, plan, video);
    receipt.videos[video.slug].attached = true;
    await saveReceipt(receipt);
    const lesson = await db.lesson.findUniqueOrThrow({ where: { id: video.lessonId } });
    if ([null, "PENDING"].includes(lesson.videoTranscodeStatus)) {
      if (!await args.enqueue({ lessonId: video.lessonId, videoPath: video.storageKey })) throw new Error(`Transcode enqueue not confirmed: ${video.slug}`);
    }
    receipt.videos[video.slug].transcodeConfirmed = lesson.videoTranscodeStatus !== "FAILED";
    receipt.videos[video.slug].transcodeStatus = lesson.videoTranscodeStatus;
    await (args.verifyRange ?? verifySourceRange)(storage, video);
    const playback = resolveLessonVideoPlayback(lesson);
    if (playback.path !== video.storageKey && playback.path !== lessonRenditionPath(video.storageKey)) throw new Error("Unexpected lesson playback path");
    if (playback.path !== video.storageKey) {
      const head = await storage.headObject(playback.path!);
      if (!head?.contentLength || head.contentType?.split(";")[0] !== "video/mp4") throw new Error(`Selected rendition is unavailable: ${video.slug}`);
      const response = await fetch(await storage.createSignedDownloadUrl(playback.path!, 60), { headers: { Range: "bytes=0-1023" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (response.status !== 206 || response.headers.get("content-range") !== `bytes 0-1023/${head.contentLength}` || (await response.arrayBuffer()).byteLength !== 1024) throw new Error(`Selected rendition range unavailable: ${video.slug}`);
    }
    receipt.videos[video.slug].playback = playback.source;
    await saveReceipt(receipt);
  }
  receipt.mapping = await attachRoadmapMappings(db, plan);
  // Read back the committed setting; never report a restoration from the write
  // response alone. A concurrent admin edit produces a reviewable failure.
  if (assertBaseline(await readSettings(db), plan) !== "applied") throw new Error("Roadmap mapping was not read back");
  receipt.complete = true;
  await saveReceipt(receipt);
}
