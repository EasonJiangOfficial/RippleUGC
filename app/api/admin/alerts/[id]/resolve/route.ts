/**
 * POST /api/admin/alerts/[id]/resolve
 *
 * Marks one SystemAlert row as resolved by the current admin. Idempotent —
 * resolving an already-resolved row keeps the existing `resolvedAt` /
 * `resolvedBy` (so we don't lose who resolved it first).
 *
 * If the underlying fingerprint fires AGAIN after resolution, recordAlert
 * auto-clears `resolvedAt` and increments `reopenCount` — so this endpoint
 * doesn't need to handle un-resolve.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";

interface Params {
  params: Promise<{ id: string }>;
}

async function postHandler(_req: NextRequest, ctx: Params): Promise<NextResponse> {
  const guard = await requireAdmin("page:system-health");
  if (guard.error) return guard.error;

  const { id } = await ctx.params;
  if (!id) {
    return NextResponse.json({ error: "Missing alert id" }, { status: 400 });
  }

  // Conditional update — only mark when it's currently unresolved. Two
  // admins clicking "Resolve" near-simultaneously: whichever lands first
  // wins; the second is a no-op (count: 0).
  const updated = await prisma.systemAlert.updateMany({
    where: { id, resolvedAt: null },
    data: {
      resolvedAt: new Date(),
      resolvedBy: guard.userId,
    },
  });

  if (updated.count === 0) {
    // Either the row was already resolved, or the id doesn't exist. Read
    // the row so the client knows which case it is.
    const existing = await prisma.systemAlert.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "Alert not found" }, { status: 404 });
    }
    return NextResponse.json({ alreadyResolved: true, alert: existing });
  }

  const row = await prisma.systemAlert.findUnique({ where: { id } });
  return NextResponse.json({ alreadyResolved: false, alert: row });
}

export const POST = routeHandler("admin/alerts/[id]/resolve POST", postHandler);
