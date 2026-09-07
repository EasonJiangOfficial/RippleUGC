import { createReadStream } from "node:fs";
import { copyFile, chmod, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile, rename } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { parseLessonVideoProbe, planLessonTranscode, moovPosition, MOOV_PROBE_BYTES } from "../../lib/community/lesson-transcode";
import { lessonUploadLimit } from "../../lib/community/lesson-upload-limits";
import { PINNED_SOURCE_PLAN_SHA256, PINNED_VIDEOS, sha256, type PlannedVideo } from "./onboarding-restoration-plan";
const execute = promisify(execFile);
export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
export async function verifySource(video: Pick<PlannedVideo, "sourcePath" | "sha256" | "bytes" | "durationSec">) {
  const file = await stat(video.sourcePath);
  if (!file.isFile() || file.size !== video.bytes || file.size > lessonUploadLimit("video/mp4").maxBytes || await hashFile(video.sourcePath) !== video.sha256) throw new Error("Pinned source bytes changed");
  const { stdout } = await execute("/opt/homebrew/bin/ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", video.sourcePath], { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 });
  const probe = parseLessonVideoProbe(JSON.parse(stdout));
  if (probe.videoCodec !== "h264" || probe.audioCodec !== "aac" || !probe.durationSec || Math.round(probe.durationSec) !== video.durationSec || video.durationSec <= 0 || video.durationSec > 86400) throw new Error("Source codec/duration did not match owner recording");
  const handle = await open(video.sourcePath, "r");
  const head = Buffer.alloc(MOOV_PROBE_BYTES);
  try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
  return { ...planLessonTranscode(probe, { moov: moovPosition(head) }), durationSec: Math.round(probe.durationSec) };
}
/** Copy to a private immutable snapshot before review/upload; a changed source
 * cannot race the later uploadLocalFile read. Nothing remote is written here. */
export async function stageOwnerSources(sourcePlanPath: string, outputPlanPath: string) {
  const bytes = await readFile(sourcePlanPath);
  if (sha256(bytes) !== PINNED_SOURCE_PLAN_SHA256) throw new Error("Owner source plan changed from the reviewed allowlist");
  const source = JSON.parse(bytes.toString()) as { rows: Array<{ slug: string; sourcePath: string }> };
  if (source.rows.length !== 9) throw new Error("Exactly nine pinned source recordings are required");
  await mkdir(dirname(outputPlanPath), { recursive: true });
  const directory = await mkdtemp(join(dirname(outputPlanPath), "onboarding-restore-stage-"));
  await chmod(directory, 0o700);
  try {
    const staged = [];
    for (const [index, pin] of PINNED_VIDEOS.entries()) {
      const row = source.rows[index];
      if (row.slug !== pin.slug || await realpath(row.sourcePath) !== row.sourcePath) throw new Error("Pinned source path changed or is a symlink");
      const sourcePath = join(directory, `${pin.slug}.mp4`);
      await copyFile(row.sourcePath, sourcePath);
      await chmod(sourcePath, 0o400);
      const video = { ...pin, sourcePath, durationSec: Math.round(pin.durationSeconds) };
      const probe = await verifySource(video);
      staged.push({ ...video, transcodeAction: probe.action });
    }
    return staged;
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}
export async function privateJson(path: string, data: unknown, replace = false): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  if (!replace) { const guard = await open(path, "wx", 0o600); await guard.close(); }
  try {
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
    await chmod(path, 0o600);
  } finally { await rm(temporary, { force: true }); }
}
