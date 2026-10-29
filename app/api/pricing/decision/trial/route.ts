import { isCreatorCapable } from "@/lib/creator/capability";
import { after, NextResponse } from "next/server";
import { ensureUserDiscordChannels } from "@/lib/discord/ensure-user-channels";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { creatorRolloutTrialEndsAt, needsCreatorTrialOffer } from "@/lib/plan/creator-trial-rollout";
import { isTrialFunded } from "@/lib/trial-gate";
import { TRIAL_DURATION_MS } from "@/lib/trial-duration";

/**
 * Claim and clock commit together. No Stripe billing mutation.
 *
 * ⛔ NO CREDIT GRANT (owner, 2026-10-23: *"Just offer editing services for Pro
 * and Max. Don't offer any credits."*). The trial writes no CreditLedgerEntry;
 * its five edits are bounded by `TRIAL_FREE_EDITS` (lib/editor/trial-subsidy.ts).
 */
export async function POST() {
  const session = await requireSession();
  if (session.error) return session.error;
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: session.userId! } });
    if (!user) return { status: 404, error: "User not found" };
    if (user.plan === "ADMIN" || user.isCoachingAccount || !isCreatorCapable(user)) {
      return { status: 403, error: "This trial is for creator accounts." };
    }
    if (user.creatorTrialCompletedAt) return { status: 409, error: "You have already chosen a plan." };
    if (user.creatorTrialAcceptedAt) {
      return { status: 200, trialEndsAt: creatorRolloutTrialEndsAt(user) };
    }
    if (!needsCreatorTrialOffer(user)) return { status: 403, error: "No trial offer is available." };
    const now = new Date();
    const continuing = isTrialFunded(user, now);
    const acceptedAt = continuing && user.trialEndsAt
      ? new Date(user.trialEndsAt.getTime() - TRIAL_DURATION_MS)
      : now;
    const trialEndsAt = new Date(acceptedAt.getTime() + TRIAL_DURATION_MS);
    const accepted = await tx.user.updateMany({
      where: { id: user.id, creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, creatorTrialOfferAt: { lte: now } },
      data: {
        creatorTrialAcceptedAt: acceptedAt,
        ...(!continuing ? { creatorTrialGrantedAt: now } : {}),
        trialEndsAt,
        trialDecisionMade: false,
      },
    });
    if (!accepted.count) {
      const winner = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (winner.creatorTrialCompletedAt) return { status: 409, error: "You have already chosen a plan." };
      return { status: 200, trialEndsAt: creatorRolloutTrialEndsAt(winner) };
    }
    return { status: 200, trialEndsAt };
  });
  if (result.status === 200) after(() => ensureUserDiscordChannels(session.userId!));
  return NextResponse.json(result, { status: result.status });
}
