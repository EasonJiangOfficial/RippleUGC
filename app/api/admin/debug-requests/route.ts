/**
 * GET /api/admin/debug-requests — list historical debug requests (requires ADMIN session).
 *
 * READ-ONLY ARCHIVE (#181). The standalone admin "Debug" tab was retired now
 * that automatic error capture (SystemAlert + /api/admin/alerts) supersedes
 * manual bug reporting. The historical DebugRequest rows are kept — never
 * hard-deleted — and surfaced as a read-only "Archive" sub-view inside the
 * System Health tab, which reads from this endpoint. The previous
 * PATCH (status / adminNote mutation) was removed with the tab: the archive is
 * immutable, and there is no remaining UI that files new DebugRequests.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";

// ─── GET — list debug requests ────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:system-health");
  if (error) return error;

  const url = new URL(req.url);
  const status = url.searchParams.get("status"); // filter by status
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
  const skip = (page - 1) * limit;

  const where = status ? { status: status as "OPEN" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED" } : {};

  const [requests, total] = await Promise.all([
    prisma.debugRequest.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.debugRequest.count({ where }),
  ]);

  // Summary counts
  const [openCount, inProgressCount, resolvedCount, dismissedCount] =
    await Promise.all([
      prisma.debugRequest.count({ where: { status: "OPEN" } }),
      prisma.debugRequest.count({ where: { status: "IN_PROGRESS" } }),
      prisma.debugRequest.count({ where: { status: "RESOLVED" } }),
      prisma.debugRequest.count({ where: { status: "DISMISSED" } }),
    ]);

  return NextResponse.json({
    requests,
    total,
    page,
    limit,
    summary: {
      open: openCount,
      inProgress: inProgressCount,
      resolved: resolvedCount,
      dismissed: dismissedCount,
      total: openCount + inProgressCount + resolvedCount + dismissedCount,
    },
  });
}
