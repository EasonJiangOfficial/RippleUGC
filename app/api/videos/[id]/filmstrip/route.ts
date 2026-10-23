/**
 * GET /api/videos/[id]/filmstrip — the frames the cover picker scrubs.
 *
 * ── Why a SIBLING of `[id]/thumb` and not an extension of it ──────────────
 * `thumb` is a single stored image with a totally different job: it is our own
 * in-app card picture, and its POST accepts "a JPEG captured from the video
 * player" — i.e. it depends on the very client-side decode that this endpoint
 * exists to stop depending on. Its GET is also a cached one-URL answer
 * (`Cache-Control: private, max-age=86400`), whereas this one is a POLL that
 * must report `pending` and change its answer. Folding a job-state poll into
 * a 24-hour-cached single-image route would mean either breaking that cache
 * for every existing caller or teaching one route two lifecycles. They stay
 * separate, exactly as `[id]/cover` stays separate from `[id]/thumb`.
 *
 * ── What it returns ───────────────────────────────────────────────────────
 *   { status: "ready",   url, durationMs, frames, offsetsMs }
 *   { status: "pending" }                       — a render is queued/running
 *   { status: "failed",  reason }               — TERMINAL; the picker refuses
 *
 * `offsetsMs` is the whole contract with the client: the slider indexes that
 * array, the timestamp formats the value at that index, and that same value is
 * what gets saved as `coverFrameMs`. The client is never handed a duration it
 * has to build its own scale out of, which is what let the old picker invent a
 * fake 1000 ms track when metadata never loaded.
 *
 * ── Why it never renders anything itself ──────────────────────────────────
 * ffmpeg has never run inside the Next app and @ffmpeg-installer's per-platform
 * binary is not traced into a Vercel function. This route only READS the
 * bucket and the job's state; `filmstripQueue` and the Railway worker do the
 * work. See lib/posts/filmstrip.ts.
 *
 * ── Storage keys ──────────────────────────────────────────────────────────
 * Like `[id]/cover`, this route NEVER accepts a key from the request. The
 * prefix is built by `filmstripPrefix` from the session's userId and the
 * ownership-checked video id, and any object under it whose name does not
 * parse as a filmstrip key is ignored rather than trusted.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { getPublicUrl, listStorageObjects } from "@/lib/storage";
import {
  enqueueFilmstrip,
  filmstripJobId,
  filmstripQueue,
} from "@/lib/queue";
import {
  filmstripOffsetsMs,
  filmstripPrefix,
  parseFilmstripKey,
  type FilmstripOutcome,
} from "@/lib/posts/filmstrip";

type Params = { params: Promise<{ id: string }> };

/** How long a failed render stays the answer before a fresh ask re-runs it. */
const FILMSTRIP_FAILED_RETRY_AFTER_MS = 10 * 60_000;
/** How many times one video is re-queued after failing. Past this a failure is
 *  the answer: a source that fails for good (a 403 on a swept key, a file too
 *  big for tmp) would otherwise re-run a full download on every open. */
const FILMSTRIP_MAX_RERUNS = 3;

/** The reasons the picker knows how to explain. Anything else is generic. */
function failureReason(outcome: unknown): string {
  const reason = (outcome as FilmstripOutcome | null)?.ok === false
    ? (outcome as Extract<FilmstripOutcome, { ok: false }>).reason
    : null;
  return reason ?? "render-failed";
}

async function getHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { id: true, clipsDeletedAt: true },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  // Already rendered? One LIST on the prefix answers "ready, and what is it" —
  // the duration and frame count ride in the key, so there is no status column
  // to keep in sync with the bucket.
  const objects = await listStorageObjects(filmstripPrefix(userId!, id), 10);
  for (const object of objects) {
    const layout = parseFilmstripKey(object.key);
    if (!layout) continue;
    return NextResponse.json(
      {
        status: "ready",
        url: getPublicUrl(object.key),
        durationMs: layout.durationMs,
        frames: layout.frames,
        offsetsMs: filmstripOffsetsMs(layout.durationMs, layout.frames),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  // Not rendered, and the clip-retention sweep already deleted the bytes after
  // the post went out: no render can ever succeed, so say why without queueing
  // a job that downloads nothing.
  if (video.clipsDeletedAt) {
    return NextResponse.json(
      { status: "failed", reason: "missing-source" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  // Not rendered. Read the job before enqueuing, so a poll can distinguish
  // "still working" from "this video will never produce frames" — the second
  // is what closes the silent-failure path in the picker.
  const job = await filmstripQueue.getJob(filmstripJobId(id)).catch(() => null);
  if (job) {
    const state = await job.getState().catch(() => "unknown");
    // A COMPLETED job with no object in the bucket means the handler returned
    // a media verdict: no video stream, or no readable duration.
    if (state === "completed") {
      return NextResponse.json(
        { status: "failed", reason: failureReason(job.returnvalue) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    // A FAILED job is an infra failure that already used its retries. Kept so
    // 2-second polls do not re-run doomed work — but kept forever it would also
    // hide a fixed worker. Once it is old enough, a fresh ask replaces it
    // (`enqueueFilmstrip` swaps out a failed corpse). Found live 2026-10-23:
    // every video whose render died to the static-ffmpeg DNS crash stayed
    // "could not read frames" after any fix, because nothing ever re-ran it.
    // The rerun count rides in the job's own data, so it survives the swap
    // (`removeOnFail: 500` evicting the corpse resets it, which is fine).
    const reruns = Number((job.data as { reruns?: unknown } | undefined)?.reruns) || 0;
    if (
      state === "failed" &&
      reruns < FILMSTRIP_MAX_RERUNS &&
      Date.now() - (job.finishedOn ?? 0) > FILMSTRIP_FAILED_RETRY_AFTER_MS
    ) {
      await enqueueFilmstrip(id, reruns + 1);
      return NextResponse.json(
        { status: "pending" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (state === "failed") {
      return NextResponse.json(
        { status: "failed", reason: "render-failed" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { status: "pending" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  await enqueueFilmstrip(id);
  return NextResponse.json(
    { status: "pending" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = routeHandler("video filmstrip GET", getHandler);
