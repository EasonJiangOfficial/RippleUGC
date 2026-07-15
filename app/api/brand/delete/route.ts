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
import { cancelStripeSubscription } from "@/lib/plan";
import {
  assertUserDeletable,
  deleteUserPreservingFinancials,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";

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

  // Refuse (409) BEFORE cancelling Stripe if money is still in flight, so a
  // refusal has no side effects.
  try {
    await assertUserDeletable(brand.brandId);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  // Cancel any active Stripe subscription before deleting (mirrors the other
  // delete routes) so a removed brand never keeps getting billed. This diff
  // makes financially-active brand self-delete REACHABLE, so this gap now bites.
  await cancelStripeSubscription(brand.brandId);

  // Delete the org while PRESERVING its Payment (financial-audit) rows. A plain
  // user.delete() 500s on the RESTRICT FKs for any brand that recorded a payment
  // or ran a pay cycle. deleteUserPreservingFinancials snapshots + detaches the
  // brand's payments (preserving every paid creator's payout history), hard-
  // deletes the brand's own pay cycles (cascading their children), then deletes
  // the account. Refused (409) while money is still in flight.
  try {
    await deleteUserPreservingFinancials(brand.brandId);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    // Idempotent: a concurrent delete already removed the account.
    if (err instanceof UserNotFoundError) {
      return NextResponse.json({ success: true });
    }
    throw err;
  }

  return NextResponse.json({ success: true });
}
