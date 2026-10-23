/**
 * GET /api/admin/edit-request-escalations — the owner's dispute queue.
 *
 * Editors flag an unreasonable revision via POST /api/editor/requests/[id]/escalate.
 * That writes an EditRequestIssue + a SystemAlert. This list is how the owner
 * sees those flags with the job, the people, and the latest revision note.
 *
 * `?open=1` (default) returns only escalations whose alert is still open.
 * `?open=0` returns the recent history as well.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { listAdminEditEscalations } from "@/lib/editor/admin-queue";

async function getHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const openParam = req.nextUrl.searchParams.get("open");
  const openOnly = openParam !== "0" && openParam !== "false";
  const listed = await listAdminEditEscalations({ openOnly });
  return NextResponse.json(listed);
}

export const GET = routeHandler(
  "admin/edit-request-escalations GET",
  getHandler,
);
