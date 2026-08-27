/**
 * GET /api/admin/edit-requests — the owner's marketplace job queue.
 *
 * HANDOFF A6: no admin surface listed EditRequest rows. This is that list.
 * Filter with `?status=AVAILABLE|CLAIMED|DELIVERED|CANCELLED` (omit or `ALL`
 * for every status). Newest first, capped at 200.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { listAdminEditJobs } from "@/lib/editor/admin-queue";

async function getHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:edit-jobs");
  if (error) return error;

  const status = req.nextUrl.searchParams.get("status");
  const listed = await listAdminEditJobs({ status });
  return NextResponse.json(listed);
}

export const GET = routeHandler("admin/edit-requests GET", getHandler);
