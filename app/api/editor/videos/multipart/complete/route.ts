/**
 * POST /api/editor/videos/multipart/complete — the EDITOR's mount point for the shared video uploader.
 *
 * WHY THIS EXISTS. An assigned editor delivering a finished cut uploads it with
 * `uploadVideoFile`, exactly as a creator does. But middleware.ts confines an
 * editor session to /editor + /api/editor: everything under /api/videos is
 * 403'd unless the editor also happens to hold `isCreatorEnabled`, and
 * /api/videos/multipart/* is not in CREATOR_SELF_SCOPED_API_ROUTES at all. So a
 * cut over the 16 MiB multipart threshold could never be delivered, the request
 * never reached DELIVERED, and the editing loop could not close.
 *
 * The fix is a route the editor's OWN session already reaches, not a wider
 * creator allowlist: `isCreatorEnabled` gates a dual-account opt-in and has
 * nothing to do with delivering an assigned job.
 *
 * SAME HANDLER, NOT A COPY (the app/api/videos handler.ts files). Every cap, the
 * shared `presign:` rate-limit bucket, the per-plan daily gate and the task-#131
 * signature binding are the creator route's, unchanged. The row is created under
 * the EDITOR's own userId — `requireSession()` inside the handler — so an editor
 * can only ever mint and complete their own `Video`.
 *
 * `requireEditor()` is defence in depth on top of the middleware: it re-proves
 * the BrandTeamMember editor role from the DB, so this mount point is never a
 * softer door to the uploader than /api/videos is.
 */
import type { NextRequest } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { multipartCompleteHandler } from "@/app/api/videos/multipart/complete/handler";

async function handler(req: NextRequest) {
  const { error } = await requireEditor();
  if (error) return error;
  return multipartCompleteHandler(req);
}

export const POST = withJsonErrorBoundary("editor/videos/multipart/complete POST", handler);
