/**
 * Cropped-cover rendering — the worker-side wiring.
 *
 * All of the logic is in `lib/posts/cover-render.ts` (pure arg builders + an
 * IO-injectable core). This file only supplies the real implementations, the
 * same split `worker/filmstrip.ts` uses and for the same reason: the pure half
 * stays testable without spawning ffmpeg or touching S3.
 *
 * NEVER imported by the Next.js app — ffmpeg does not run there.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promises as fsPromises } from "node:fs";
import {
  applyCoverCrop,
  type CoverRenderDeps,
  type CoverRenderVideo,
} from "@/lib/posts/cover-render";
import { buildProbeArgs } from "@/lib/posts/filmstrip";
import {
  createSignedDownloadUrl,
  objectExists,
  uploadLocalFile,
} from "@/lib/storage";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import { getFfmpegBin, getFfprobeBin } from "@/lib/posting/transcode-for-instagram";
import type { MediaCover } from "@/lib/providers/types";

const execFileAsync = promisify(execFile);

/** One seeked frame grab. A minute means the read is wedged, not slow. */
const FFMPEG_TIMEOUT_MS = 60_000;
/** Two ffmpeg-side reads (probe, then grab) share this URL. */
const SOURCE_URL_TTL_SEC = 10 * 60;

/**
 * The real ffmpeg + S3 wiring. Exported as `coverStillDeps` because
 * `worker/cover-still.ts` renders the SAME still for the boosted rail and must
 * not duplicate this bundle.
 */
export const coverStillDeps: CoverRenderDeps = {
  signUrl: (storagePath) => createSignedDownloadUrl(storagePath, SOURCE_URL_TTL_SEC),
  probe: async (url) => {
    const { stdout } = await execFileAsync(await getFfprobeBin(), buildProbeArgs(url), {
      maxBuffer: 1024 * 1024,
      timeout: FFMPEG_TIMEOUT_MS,
    });
    return JSON.parse(stdout) as unknown;
  },
  runFfmpeg: async (args) => {
    await execFileAsync(await getFfmpegBin(), args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: FFMPEG_TIMEOUT_MS,
    });
  },
  uploadLocalFile,
  objectExists,
  publicUrl: getPublicUrlSafe,
  makeTempDir: () => fsPromises.mkdtemp(join(tmpdir(), `cover-${randomUUID()}-`)),
  removeTempDir: (dir) => fsPromises.rm(dir, { recursive: true, force: true }),
  joinPath: join,
};

/**
 * The cover to SEND, with the creator's zoom applied.
 *
 * Returns `base` untouched whenever there is no crop — which is every row
 * written before covers could be zoomed, so no existing post changes.
 */
export function coverForPublish(
  base: MediaCover | undefined,
  video: CoverRenderVideo | null | undefined,
  onWarn?: (message: string) => void,
): Promise<MediaCover | undefined> {
  return applyCoverCrop(base, video, coverStillDeps, onWarn);
}
