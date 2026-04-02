/**
 * GET  /api/admin/debug-requests — list all debug requests (requires ADMIN session)
 * PATCH /api/admin/debug-requests — update status/adminNote on a debug request
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";

// ─── GET — list debug requests ────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin();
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

// ─── PATCH — update a debug request ───────────────────────────────────────────

const patchSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"]).optional(),
  adminNote: z.string().max(5000).optional(),
});

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { id, status, adminNote } = parsed.data;

  const data: Record<string, unknown> = {};
  if (status !== undefined) data.status = status;
  if (adminNote !== undefined) data.adminNote = adminNote;

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  try {
    const updated = await prisma.debugRequest.update({
      where: { id },
      data,
    });
    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ error: "Debug request not found" }, { status: 404 });
  }
}
