/**
 * DELETE /api/brand/delete — permanently delete the current brand account.
 *
 * Requires a confirmation string "DELETE" in the JSON body to prevent
 * accidental deletions. Cascading foreign keys on the schema clean up
 * payment methods, pay cycles, campaigns, etc.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandOwner } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  confirm: z.literal("DELETE"),
});

export async function DELETE(req: NextRequest) {
  // OWNER-ONLY: this permanently deletes the entire brand org (cascades to
  // campaigns, pay cycles, payments, team seats). A team MANAGER must never
  // be able to destroy the org — gate on the resolved teamRole (403).
  const brand = await requireBrandOwner();
  if (brand.error) return brand.error;

  // GUARDRAIL: account deletion is blocked while an admin is logged in as
  // this account (admin act-as) — see lib/admin/impersonation.ts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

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

  await prisma.user.delete({ where: { id: brand.brandId } });

  return NextResponse.json({ success: true });
}
