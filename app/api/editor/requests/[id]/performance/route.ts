/**
 * GET /api/editor/requests/[id]/performance — Q17.
 *
 * Owner, verbatim: "for the posts delivered it should allow the editor to
 * click on it and see the performance if the post was posted."
 *
 * Thin over `getEditRequestPerformance` (lib/editor/request-performance.ts),
 * which does the real work: resolving the ONE decision — is this viewer the
 * creator, staff, or the active claim holder — and, if so, whether the
 * delivered cut ever became a live post. See that module for the full
 * reasoning; this handler is only session + staff-lookup + the call.
 *
 * Same auth shape as the sibling GET .../assets route, and for the same
 * reason: three principals may read this (creator, staff, claim holder), not
 * `requireEditor()` alone, so the gate lives in the pure decision function.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { routeHandler } from "@/lib/api/json-boundary";
import { getEditRequestPerformance } from "@/lib/editor/request-performance";

type Params = { params: Promise<{ id: string }> };

async function getHandler(_req: Request, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const viewer = await prisma.user.findUnique({
    where: { id: userId! },
    select: { adminRole: true },
  });

  const result = await getEditRequestPerformance({
    editRequestId: id,
    viewerUserId: userId!,
    isStaff: viewer?.adminRole === "ADMIN",
  });

  if (!result.ok) {
    // ⚠️ ONE 404 MESSAGE — never a 403. See asset-access.ts's docblock: a 403
    // would confirm the id exists, turning this into an enumeration oracle.
    return NextResponse.json({ error: "Not found" }, { status: result.status });
  }

  return NextResponse.json(
    result.state === "LIVE"
      ? { state: result.state, series: result.series }
      : { state: result.state },
  );
}

export const GET = routeHandler(
  "editor/requests/[id]/performance GET",
  getHandler,
);
