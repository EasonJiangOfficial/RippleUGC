/**
 * DELETE /api/user/delete
 * Permanently delete the current user and all associated data.
 * Requires { confirm: "DELETE" } in body.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { cancelStripeSubscription } from "@/lib/plan";
import {
  assertUserDeletable,
  deleteUserPreservingFinancials,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";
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

  // Refuse the delete (409) BEFORE cancelling Stripe if money is still in flight,
  // so nothing irreversible happens on a refusal.
  try {
    await assertUserDeletable(userId!);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  // Cancel any active Stripe subscription before deleting
  await cancelStripeSubscription(userId!);

  // Delete the account while PRESERVING its Payment (financial-audit) rows — a
  // plain user.delete() 500s on the RESTRICT FKs for any financially-active
  // account. deleteUserPreservingFinancials detaches those rows (snapshotting
  // the deleted party's identity) instead of destroying them; everything else
  // cascades.
  try {
    await deleteUserPreservingFinancials(userId!);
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
