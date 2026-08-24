/**
 * PATCH /api/org/escalations/[id]?orgKind=brand|community — triage ONE of the
 * acting org's escalations: OPEN | IN_PROGRESS | RESOLVED | DISMISSED.
 *
 * `status` is a stored column and this is one of its two doors (the other is
 * the admin route). It is never closed as a side effect of an alert resolving,
 * a post publishing, or a new editing round starting — see the docblock on
 * lib/editor/escalation.ts, which is the only module that writes the table.
 *
 * TENANCY: the write is a single `updateMany` whose WHERE carries BOTH the id
 * and the session-resolved `brandId`, so another org's id is a no-op (reported
 * as 404) rather than a read-then-write with a gap in it. A platform row
 * (`brandId IS NULL`) can never match `brandId = $org`, so Ripple's own queue
 * is closed to every org inbox.
 *
 * Nothing here touches the post: no phase, no status, no `videoId`, no
 * `editedVideoId`.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/member-statuses";
import { parseJsonBody, withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  ESCALATION_NOTE_MAX,
  ESCALATION_STATUSES,
  isEscalationStatus,
  setEscalationStatusForOrg,
} from "@/lib/editor/escalation";

type Ctx = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, ctx: Ctx) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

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

  const escalation = await setEscalationStatusForOrg(prisma, org.brandId, id, {
    status: body.status,
    actorUserId: org.userId,
    resolutionNote:
      typeof body.resolutionNote === "string" ? body.resolutionNote : null,
  });

  if (!escalation) {
    return NextResponse.json({ error: "Escalation not found" }, { status: 404 });
  }
  return NextResponse.json({ escalation });
}

export const PATCH = withJsonErrorBoundary(
  "org/escalations/[id] PATCH",
  patchHandler,
);
