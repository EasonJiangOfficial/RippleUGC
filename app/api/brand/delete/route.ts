/**
 * DELETE /api/brand/delete — permanently delete the current brand account.
 *
 * Requires a confirmation string "DELETE" in the JSON body to prevent
 * accidental deletions. Cascading foreign keys on the schema clean up
 * payment methods, pay cycles, campaigns, etc.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  confirm: z.literal("DELETE"),
});

export async function DELETE(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: account deletion is blocked while an admin is logged in as
  // this account (admin act-as) — see lib/admin/impersonation.ts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Must send { "confirm": "DELETE" }' },
      { status: 400 },
    );
  }

  await prisma.user.delete({ where: { id: userId! } });

  return NextResponse.json({ success: true });
}
