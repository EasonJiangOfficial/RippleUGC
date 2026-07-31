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
import {
  MANAGED_CREATOR_SELECT,
  isVaManagedCreator,
} from "@/lib/va/managed-creator";
import { needsTrialDecision } from "@/lib/trial-gate";
import { cancelStripeSubscription, isRealStripeSubscriptionId } from "@/lib/plan";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler() {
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
      ...MANAGED_CREATOR_SELECT,
    },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // A MANAGED (rostered) creator is done-for-you — never self-serve. Owner
  // directive (2026-07-10), originally phrased against the ULTRA tier: a managed
  // creator may be downgraded ONLY from the admin side. Self-downgrading here
  // would strand their in-production content. Refuse BEFORE any mutation — no
  // Stripe cancel, no plan write — with a non-leaking message that routes the
  // creator to their operator rather than a raw error.
  //
  // Spec Q17 deleted the tier; MEMBERSHIP carries the directive, because "their
  // content is in production with staff" is what it was ever really about. See
  // lib/va/managed-creator.ts.
  //
  // Capture this BEFORE the refusal so the type isn't narrowed away — the
  // fail-closed backfill wiring below reuses it (always false once a managed
  // creator is refused, but retained as defence-in-depth; see the transaction).
  const isManaged = isVaManagedCreator(user);
  if (isManaged) {
    return NextResponse.json(
      {
        error:
          "Your plan is managed by your RippleUGC operator and can't be changed here. Please contact your operator to make changes to your plan.",
      },
      { status: 409 },
    );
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

  // MANAGED → FREE is a fail-closed trigger: in the SAME transaction as the plan
  // write, backfill the creator's legacy drive-watch folders so a `folderId`
  // still pointing at the RAW inbox can never be auto-imported.
  //
  // DEFENCE-IN-DEPTH: a managed creator is refused above, so `demotedFromUltra`
  // is always false here and this backfill never runs today. It is retained (per
  // #751) so that if the refusal is ever removed, the plan write here would
  // STILL atomically remediate the folders. Do NOT delete it as "dead code".
  const demotedFromUltra = isManaged;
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

export const POST = withJsonErrorBoundary("pricing/decision/free POST", postHandler);
