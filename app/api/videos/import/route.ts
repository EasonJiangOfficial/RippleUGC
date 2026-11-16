/**
 * POST /api/videos/import — start a background video import.
 *
 * Body: { source: { kind: "drive", url } | { kind: "url", url } }.
 * Returns { importId }. Poll GET /api/videos/import/<importId>.
 *
 * The download runs in the worker (worker/video-import.ts), never here: the
 * MCP `import_video` tool calls this route inside a 60 s request.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { canUploadVideo } from "@/lib/plan";
import { enqueueVideoImport } from "@/lib/queue";
import { isDriveHost, normalizeImportSource } from "@/lib/videos/import-source";

const schema = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("drive"), url: z.string().url().max(2048) }).strict(),
    z.object({ kind: z.literal("url"), url: z.string().url().max(2048) }).strict(),
  ]),
}).strict();

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Send a Google Drive link or a file link.", fieldErrors: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  // A Drive share link sent as a file URL becomes the Drive kind (a plain
  // download of it is Drive's viewer HTML).
  const source = normalizeImportSource(parsed.data.source);
  if (!source) {
    const drive = parsed.data.source.kind === "drive" || isDriveHost(parsed.data.source.url);
    return NextResponse.json({ error: drive
      ? "That is not a Google Drive file link. Use a drive.google.com share link to one file."
      : "Use an https:// link." }, { status: 400 });
  }

  // Both windows use the helper's default failure mode, so they agree.
  const hour = await checkRateLimit(`video-import:${userId}`, { maxRequests: 10, windowSec: 3600 });
  if (!hour.allowed) {
    return NextResponse.json({ error: "Too many imports. Try again later.", retryAfterSec: hour.retryAfterSec }, { status: 429 });
  }
  const day = await checkRateLimit(`video-import-day:${userId}`, { maxRequests: 50, windowSec: 86400 });
  if (!day.allowed) {
    return NextResponse.json({ error: "You have reached the limit of 50 imports a day. Try again tomorrow.", retryAfterSec: day.retryAfterSec }, { status: 429 });
  }

  const cap = await canUploadVideo(userId!);
  if (!cap.allowed) {
    return NextResponse.json({ error: cap.reason, upgradeRequired: true }, { status: 403 });
  }

  const importId = await enqueueVideoImport({ userId: userId!, source });
  return NextResponse.json({ importId }, { status: 202 });
}
