/**
 * PATCH  /api/editing/requests/[id] - the creator REJECTS a delivered cut with
 *                                     feedback and asks for a remake.
 * DELETE /api/editing/requests/[id] - the creator withdraws a request their
 *                                     editor has not delivered on.
 *
 * ==== WHY PATCH LIVES HERE AND NOT AT /revision ============================
 * `lib/community/impersonation-route-classes.ts` is a strict bijection against
 * the on-disk `app/api/**\/route.ts` files, so a new route file is a new entry
 * plus a sentinel-test update. This operation mutates THIS request and is the
 * only PATCH the resource has, so it belongs on the resource rather than in a
 * sub-route created to avoid sharing a file.
 *
 * ==== NO CAP ON REMAKES ====================================================
 * Owner: "revisions dont cost money for editors so yes unlimited free
 * revisions". The rate limit below is an ABUSE bound (how fast), never a
 * revision bound (how many). A creator who legitimately wants a twentieth round
 * gets it.
 *
 * ==== CUT FROM V2 ==========================================================
 * V2's `POST` on this resource was the creator's LATE CHOICE: re-pool the job
 * to another editor, or take the credits back. Both halves are marketplace
 * concepts. There is no pool on main to re-pool into (the editor is the
 * ASSIGNED editor) and no credits to refund, so the whole handler is gone
 * rather than half-ported. This file therefore exports no GET, which keeps its
 * "mutation-only (middleware-blocked)" impersonation class exactly as true as
 * it would have been.
 *
 * V2's DELETE also returned `refundedCredits`. Nothing was charged, so nothing
 * is refunded and the field is absent rather than a hardcoded 0.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditingCreator, resolveEditingAccess } from "@/lib/editing/session";
import {
  EDIT_REQUEST_ISSUE_NOTE_MAX,
  EDIT_REVISION_NOTE_MAX,
  cancelEditRequestByCreator,
  requestEditRevision,
} from "@/lib/editing/requests";
import { createInAppNotification } from "@/lib/notification-service";

const revisionSchema = z.object({
  /**
   * REQUIRED and non-blank. A remake with no instruction is an editor being
   * told to guess. The domain layer refuses it too, so this is the friendlier
   * of the two checks rather than the only one.
   */
  note: z.string().trim().min(1).max(EDIT_REVISION_NOTE_MAX),
});

async function patchHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-revision:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = revisionSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Tell your editor what to change before asking for a remake." },
      { status: 400 },
    );
  }

  // OWNERSHIP IS INSIDE `requestEditRevision`, not here: it reads and flips the
  // row with `creatorUserId` in the `where`, so another creator's id matches
  // nothing and comes back as a 404 that never confirms the id exists.
  const result = await requestEditRevision(id, userId!, parsed.data.note);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  // Best-effort and after the transaction committed, exactly as the submit path
  // treats its editor notification: the revision is recorded and must not be
  // rolled back because an inbox write failed.
  //
  // ⚠️ SCOPED BY THE REQUEST'S OWN ORG. Unscoped, `resolveEditingAccess` picks
  // the OLDEST `EditorAssignment` in ANY org, so a creator with editors in two
  // orgs could have a revision note about org A's footage delivered to org B's
  // editor. `EditRequest.brandId` is the org stamped at submit time, and it is
  // read with `creatorUserId` in the `where` so it cannot be substituted.
  const scope = await prisma.editRequest
    .findFirst({
      where: { id, creatorUserId: userId! },
      select: { brandId: true },
    })
    .catch(() => null);
  const access = await resolveEditingAccess(
    userId!,
    scope?.brandId ?? null,
  ).catch(() => null);
  if (access?.editorUserId) {
    await createInAppNotification({
      userId: access.editorUserId,
      type: "EDIT_REQUEST_REVISION",
      title: "Changes requested",
      body: parsed.data.note.slice(0, 300),
      linkUrl: "/editor/queue",
      dedupeKey: `edit-request-revision:${id}:${result.revisionNumber}`,
    }).catch(() => undefined);
  }

  return NextResponse.json({ ok: true, revisionNumber: result.revisionNumber });
}

/**
 * The withdraw reason, OPTIONAL.
 *
 * A DELETE WITH A BODY IS UNUSUAL BUT VALID, and it is the smaller change than
 * moving withdrawal to a POST sub-route: every new route file is an entry in
 * the impersonation bijection plus a sentinel update, and the operation
 * genuinely is a delete of the request. An absent or unparseable body is
 * treated as "no reason given", never as an error, so a caller that sends no
 * body keeps working.
 */
const withdrawSchema = z.object({
  reasonCode: z.string().trim().max(64).optional(),
  reasonNote: z.string().trim().max(EDIT_REQUEST_ISSUE_NOTE_MAX).optional(),
});

async function deleteHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-withdraw:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  // An absent or malformed body is "no reason given". `parseJsonBody` throws
  // `InvalidJsonBodyError` on an empty body, which the boundary would turn into
  // a 400 - so it is caught here instead, because a withdraw with no body is
  // legitimate.
  const raw = await parseJsonBody(req).catch(() => ({}));
  const parsed = withdrawSchema.safeParse(raw ?? {});
  const reason = parsed.success ? parsed.data : {};

  const result = await cancelEditRequestByCreator(id, userId!, {
    reasonCode: reason.reasonCode ?? null,
    reasonNote: reason.reasonNote ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary(
  "editing/requests/[id] PATCH",
  patchHandler,
);

export const DELETE = withJsonErrorBoundary(
  "editing/requests/[id] DELETE",
  deleteHandler,
);
