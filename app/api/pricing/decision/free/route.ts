/**
 * POST /api/pricing/decision/free
 *
 * Trial-end pricing decision — "Downgrade to Free".
 *
 * Sets the user's plan to FREE and marks the trial decision as made, which
 * clears the /pricing/decide gate. Disables Pro-only side effects (auto
 * warmup) the same way a Stripe downgrade does.
 *
 * Only callable by a user who is actually due a trial decision — this is not
 * a general "downgrade" endpoint and must not strip Pro from a paying user.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { needsTrialDecision } from "@/lib/trial-gate";
import { cancelStripeSubscription, isRealStripeSubscriptionId } from "@/lib/plan";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";

export async function POST() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: this cancels a Stripe subscription (billing mutation) — blocked
  // while an admin is logged in as this account (admin act-as).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      plan: true,
      stripeSubscriptionId: true,
      trialEndsAt: true,
      trialDecisionMade: true,
    },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // Idempotent: a user who already decided just gets a no-op success.
  if (!user.trialDecisionMade && !needsTrialDecision(user)) {
    // Not actually due a decision (e.g. trial still active, or a paid
    // subscriber) — refuse rather than silently downgrade a valid plan.
    return NextResponse.json(
      { error: "No pending trial decision for this account." },
      { status: 409 },
    );
  }

  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    await cancelStripeSubscription(userId!);
  }

  // ULTRA → FREE is a fail-closed trigger: in the SAME transaction as the plan
  // write, backfill the creator's legacy drive-watch folders so a `folderId`
  // still pointing at the ULTRA RAW inbox can never be auto-imported once
  // `isUltra` flips false. (An ULTRA creator should arguably never reach this
  // self-service endpoint — see the CONCERN — but if the plan write happens the
  // remediation must ride with it, atomically.)
  const demotedFromUltra = user.plan === "ULTRA";
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId! },
      data: {
        plan: "FREE",
        trialDecisionMade: true,
        stripeSubscriptionId: null,
        stripePriceId: null,
        planExpiresAt: null,
      },
    });
    if (demotedFromUltra) {
      await demoteUltraDriveFolders(tx, userId!);
    }
  });

  // Auto warmup is a Pro-only feature — disable it on every connected
  // account, mirroring the Stripe-driven downgrade path in lib/plan.ts.
  await prisma.connectedAccount.updateMany({
    where: { userId: userId! },
    data: { autoWarmup: false },
  });

  return NextResponse.json({ ok: true, plan: "FREE" });
}
