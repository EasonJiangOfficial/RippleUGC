/**
 * Admin user actions (admin only):
 *  - DELETE /api/admin/users?id=xxx — delete a creator user
 *  - POST   /api/admin/users { userId, action: "restore-trial" } — undo a
 *    false-positive anti-trial-recycle drop (restore the MAX trial + re-point
 *    the user's social fingerprints to them).
 *  - POST   /api/admin/users { userId, action: "verify-email" } — mark an
 *    account's email verified by hand. THE SUPPORT ESCAPE HATCH: login refuses
 *    an unverified account, and /support needs a session the user cannot get,
 *    so before this existed every verification mail that landed in spam was a
 *    dead customer with no human able to help. There were ZERO writers of
 *    `emailVerified` for an existing user anywhere under app/api/admin or
 *    app/admin.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { cancelStripeSubscription } from "@/lib/plan";
import { restoreTrialAndClearFingerprints } from "@/lib/connected-account/trial-restore";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  assertUserDeletable,
  deleteUserPreservingFinancials,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";

const postSchema = z.object({
  userId: z.string().min(1),
  action: z.enum(["restore-trial", "verify-email"]),
});

async function postHandler(req: NextRequest) {
  const { error } = await requireAdmin("manage.destructive");
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and a valid action are required." },
      { status: 400 },
    );
  }

  const exists = await prisma.user.findUnique({
    where: { id: parsed.data.userId },
    select: { id: true, emailVerified: true },
  });
  if (!exists) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  if (parsed.data.action === "verify-email") {
    if (exists.emailVerified) {
      // Idempotent, and it says so — an operator who clicks twice must not be
      // told they did something.
      return NextResponse.json({ ok: true, alreadyVerified: true });
    }
    // Clear the pending code with it: leaving a live code on a
    // now-verified account is a credential lying around for no reason, and
    // verify-email's own success path clears it the same way.
    await prisma.user.update({
      where: { id: parsed.data.userId },
      data: {
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
      },
    });
    return NextResponse.json({ ok: true, alreadyVerified: false });
  }

  const { fingerprintsRepointed, trialRestored } =
    await restoreTrialAndClearFingerprints(parsed.data.userId);
  return NextResponse.json({ ok: true, fingerprintsRepointed, trialRestored });
}

async function deleteHandler(req: NextRequest) {
  const { error } = await requireAdmin("manage.destructive");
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

export const POST = routeHandler("admin/users POST", postHandler);
export const DELETE = routeHandler("admin/users DELETE", deleteHandler);
