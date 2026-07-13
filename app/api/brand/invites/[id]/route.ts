/**
 * DELETE /api/brand/invites/[id] — cancel a pending invite
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function deleteHandler(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id } = await ctx.params;

  const invite = await prisma.brandInvite.findUnique({
    where: { id },
    select: { id: true, brandId: true, status: true },
  });

  // Not found OR belongs to a different brand → 404 (don't leak existence)
  if (!invite || invite.brandId !== brandId) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  // Accepted invites are immutable — silent no-op (return current state)
  if (invite.status === "ACCEPTED") {
    return NextResponse.json({
      invite: { id: invite.id, status: invite.status },
    });
  }

  // Already cancelled — idempotent no-op
  if (invite.status === "CANCELLED") {
    return NextResponse.json({
      invite: { id: invite.id, status: invite.status },
    });
  }

  const updated = await prisma.brandInvite.update({
    where: { id },
    data: { status: "CANCELLED" },
    select: { id: true, status: true },
  });

  return NextResponse.json({ invite: updated });
}

export const DELETE = withJsonErrorBoundary("brand/invites/[id] DELETE", deleteHandler);
