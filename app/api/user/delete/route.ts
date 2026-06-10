/**
 * DELETE /api/user/delete
 * Permanently delete the current user and all associated data.
 * Requires { confirm: "DELETE" } in body.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { cancelStripeSubscription } from "@/lib/plan";
import { z } from "zod";

const deleteSchema = z.object({
  confirm: z.literal("DELETE"),
});

export async function DELETE(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: account deletion is blocked while an admin is logged in as
  // this account (admin act-as) — see lib/admin/impersonation.ts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "You must send { confirm: \"DELETE\" } to confirm." },
      { status: 400 }
    );
  }

  // Cancel any active Stripe subscription before deleting
  await cancelStripeSubscription(userId!);

  // Prisma cascades will handle related records (accounts, posts, campaigns, etc.)
  await prisma.user.delete({ where: { id: userId! } });

  return NextResponse.json({ success: true });
}
