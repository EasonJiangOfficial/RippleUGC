/**
 * PATCH /api/editor/edit-requests/[id] - the two things an assigned editor does
 * to one creator edit request.
 *
 *   { action: "CLAIM" }                              - take the job on.
 *   { action: "DELIVER", deliveredVideoId, note? }   - hand the cut back.
 *
 * Both are compare-and-sets inside `lib/editing/editor-requests.ts`, scoped to
 * `requireEditor().creatorUserIds`. No GET handler, so this file's
 * impersonation class is "mutation-only (middleware-blocked)".
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditor } from "@/lib/editor/auth";
import {
  claimEditRequestByEditor,
  deliverEditRequestByEditor,
} from "@/lib/editing/editor-requests";
import { createInAppNotification } from "@/lib/notification-service";
import { prisma } from "@/lib/prisma";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("CLAIM") }),
  z.object({
    action: z.literal("DELIVER"),
    /** A `Video` row the EDITOR uploaded. Re-proven server-side. */
    deliveredVideoId: z.string().trim().min(1).max(255),
    note: z.string().max(5000).nullish(),
  }),
]);

async function patchHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`editor-edit-request:${userId}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json({ error: "Unknown editor action." }, { status: 400 });
  }

  const result =
    parsed.data.action === "CLAIM"
      ? await claimEditRequestByEditor(id, userId!, creatorUserIds!)
      : await deliverEditRequestByEditor({
          editRequestId: id,
          editorUserId: userId!,
          creatorUserIds: creatorUserIds!,
          deliveredVideoId: parsed.data.deliveredVideoId,
          note: parsed.data.note ?? null,
        });

  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  // Tell the creator their cut is back. Best-effort and after the write: a
  // failed inbox insert must never undo a delivery.
  if (parsed.data.action === "DELIVER") {
    const row = await prisma.editRequest
      .findUnique({ where: { id }, select: { creatorUserId: true } })
      .catch(() => null);
    if (row) {
      await createInAppNotification({
        userId: row.creatorUserId,
        type: "EDIT_REQUEST_DELIVERED",
        title: "Your edited video is back",
        body: "Your editor sent a finished cut back. Open Editing to watch it.",
        linkUrl: "/editing",
        dedupeKey: `edit-request-delivered:${id}:${Date.now()}`,
      }).catch(() => undefined);
    }
  }

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary(
  "editor/edit-requests/[id] PATCH",
  patchHandler,
);
