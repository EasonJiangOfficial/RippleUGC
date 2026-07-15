/**
 * Admin user actions (admin only):
 *  - DELETE /api/admin/users?id=xxx — delete a creator user
 *  - POST   /api/admin/users { userId, action: "restore-trial" } — undo a
 *    false-positive anti-trial-recycle drop (restore the MAX trial + re-point
 *    the user's social fingerprints to them).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { cancelStripeSubscription } from "@/lib/plan";
import { restoreTrialAndClearFingerprints } from "@/lib/connected-account/trial-restore";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  assertUserDeletable,
  deleteUserPreservingFinancials,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";

const restoreTrialSchema = z.object({
  userId: z.string().min(1),
  action: z.literal("restore-trial"),
});

async function postHandler(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = restoreTrialSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and a valid action are required." },
      { status: 400 },
    );
  }

  const exists = await prisma.user.findUnique({
    where: { id: parsed.data.userId },
    select: { id: true },
  });
  if (!exists) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  const { fingerprintsRepointed, trialRestored } =
    await restoreTrialAndClearFingerprints(parsed.data.userId);
  return NextResponse.json({ ok: true, fingerprintsRepointed, trialRestored });
}

async function deleteHandler(req: NextRequest) {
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

  // Refuse (409) BEFORE cancelling Stripe if money is still in flight.
  try {
    await assertUserDeletable(id);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  // Cancel any active Stripe subscription before deleting
  await cancelStripeSubscription(id);

  // Delete while PRESERVING the user's Payment (financial-audit) rows — a plain
  // user.delete() 500s on the RESTRICT FKs for any financially-active user.
  // See lib/user-delete.ts.
  try {
    await deleteUserPreservingFinancials(id);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof UserNotFoundError) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    throw err;
  }

  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("admin/users POST", postHandler);
export const DELETE = withJsonErrorBoundary("admin/users DELETE", deleteHandler);
