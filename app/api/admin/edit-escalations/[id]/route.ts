/**
 * PATCH /api/admin/edit-escalations/[id] — Ripple triages ONE escalation
 * (ADMIN session): OPEN | IN_PROGRESS | RESOLVED | DISMISSED.
 *
 * Unlike the org lane this carries NO `brandId` fence, deliberately: admin acts
 * on every row, and the `brandId IS NULL` rows have no org lane at all. Any
 * `brandId` predicate here would lock Ripple out of its own queue.
 *
 * The write goes through `setEscalationStatusAsAdmin`, so
 * lib/editor/escalation.ts stays the only file in the repo that writes this
 * table. Nothing here touches the post.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { parseJsonBody, withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  ESCALATION_NOTE_MAX,
  ESCALATION_STATUSES,
  isEscalationStatus,
  setEscalationStatusAsAdmin,
} from "@/lib/editor/escalation";

type Ctx = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, ctx: Ctx) {
  const { userId, error } = await requireAdmin();
  if (error) return error;

  const { id } = await ctx.params;
  const body = await parseJsonBody<{
    status?: unknown;
    resolutionNote?: unknown;
  }>(req);

  if (!isEscalationStatus(body?.status)) {
    return NextResponse.json(
      { error: `status must be one of ${ESCALATION_STATUSES.join(", ")}` },
      { status: 400 },
    );
  }
  if (
    body.resolutionNote !== undefined &&
    body.resolutionNote !== null &&
    (typeof body.resolutionNote !== "string" ||
      body.resolutionNote.length > ESCALATION_NOTE_MAX)
  ) {
    return NextResponse.json(
      { error: `resolutionNote must be text of at most ${ESCALATION_NOTE_MAX} characters` },
      { status: 400 },
    );
  }

  const escalation = await setEscalationStatusAsAdmin(prisma, id, {
    status: body.status,
    actorUserId: userId as string,
    resolutionNote:
      typeof body.resolutionNote === "string" ? body.resolutionNote : null,
  });

  if (!escalation) {
    return NextResponse.json({ error: "Escalation not found" }, { status: 404 });
  }
  return NextResponse.json({ escalation });
}

export const PATCH = withJsonErrorBoundary(
  "admin/edit-escalations/[id] PATCH",
  patchHandler,
);
