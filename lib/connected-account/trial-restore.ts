/**
 * Admin override for a FALSE-POSITIVE trial-recycle (see trial-fingerprint.ts).
 *
 * The anti-recycle guard drops a connecting account to FREE when it reconnects a
 * social account first fingerprinted by a DIFFERENT, non-paying user. That's
 * almost always real abuse — but it CAN misfire (e.g. one human who genuinely
 * made a second account, or a mis-attributed first sighting). This is the
 * escape hatch an admin uses to undo it:
 *
 *   1. Restore an ACTIVE MAX trial to the user the guard dropped to FREE
 *      (the guard had set plan=FREE, trialEndsAt=null, trialDecisionMade=true).
 *   2. Re-point the fingerprints of the user's connected social accounts to
 *      THIS user, so their next reconnect doesn't re-trip the guard. We
 *      re-point rather than delete — the protection stays intact: a DIFFERENT
 *      user reconnecting the same social is still flagged.
 *
 * Kept OUT of trial-fingerprint.ts on purpose: that module is imported by the
 * hot OAuth-callback path, and this one pulls in TRIAL_DURATION_MS (→ the Stripe
 * module). Admin-only callers import from here.
 */
import { prisma } from "@/lib/prisma";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

export interface RestoreTrialResult {
  /** Number of social-account fingerprints re-pointed to this user. */
  readonly fingerprintsRepointed: number;
}

export async function restoreTrialAndClearFingerprints(
  userId: string,
  now: Date = new Date(),
): Promise<RestoreTrialResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      connectedAccounts: { select: { platform: true, platformUserId: true } },
    },
  });
  if (!user) throw new Error("User not found");

  // Restore an active MAX trial. trialDecisionMade=false so they sit as a
  // genuinely-trialing user again (effectivePlan → MAX) rather than being
  // treated as a settled FREE user.
  await prisma.user.update({
    where: { id: userId },
    data: {
      plan: "MAX",
      trialEndsAt: new Date(now.getTime() + TRIAL_DURATION_MS),
      trialDecisionMade: false,
    },
  });

  let fingerprintsRepointed = 0;
  for (const a of user.connectedAccounts) {
    if (!a.platformUserId) continue;
    await prisma.socialAccountFingerprint.upsert({
      where: {
        platform_platformUserId: {
          platform: a.platform,
          platformUserId: a.platformUserId,
        },
      },
      update: { firstUserId: userId },
      create: {
        platform: a.platform,
        platformUserId: a.platformUserId,
        firstUserId: userId,
      },
    });
    fingerprintsRepointed++;
  }

  return { fingerprintsRepointed };
}
