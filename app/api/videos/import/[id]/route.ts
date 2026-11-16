/**
 * GET /api/videos/import/[id] — the state of one background import.
 *
 * Returns { status: "queued" | "downloading" | "done" | "failed", videoId?, error? }.
 * 404 unless the job belongs to the signed-in user.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { videoImportQueue } from "@/lib/queue";
import { VIDEO_IMPORT_ERRORS, type VideoImportJobData, type VideoImportResult } from "@/lib/videos/import-source";

const SHOWN_ERRORS = new Set<string>(Object.values(VIDEO_IMPORT_ERRORS));
const NOT_FOUND = () => NextResponse.json({ error: "Import not found" }, { status: 404 });

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;
  if (!/^[a-z0-9]{1,40}$/.test(id)) return NOT_FOUND();

  const job = await videoImportQueue.getJob(id);
  if (!job || (job.data as VideoImportJobData | undefined)?.userId !== userId) return NOT_FOUND();

  const state = await job.getState();
  if (state === "completed") {
    const videoId = (job.returnvalue as VideoImportResult | null)?.videoId;
    return videoId ? NextResponse.json({ status: "done", videoId }) : NextResponse.json({ status: "failed", error: VIDEO_IMPORT_ERRORS.failed });
  }
  if (state === "failed") {
    const reason = job.failedReason ?? "";
    return NextResponse.json({ status: "failed", error: SHOWN_ERRORS.has(reason) ? reason : VIDEO_IMPORT_ERRORS.failed });
  }
  if (state === "active") return NextResponse.json({ status: "downloading" });
  if (state === "unknown") return NOT_FOUND();
  // waiting, delayed (between retries), prioritized, waiting-children
  return NextResponse.json({ status: "queued" });
}
