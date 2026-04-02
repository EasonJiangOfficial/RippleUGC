/**
 * DELETE /api/admin/users?id=xxx — delete a creator user (admin only)
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { cancelStripeSubscription } from "@/lib/plan";

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "User id is required." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  // Cancel any active Stripe subscription before deleting
  await cancelStripeSubscription(id);

  await prisma.user.delete({ where: { id } });

  return NextResponse.json({ ok: true });
}
