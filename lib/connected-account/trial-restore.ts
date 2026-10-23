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
 *      The plan write is GATED on the user still being FREE — the exact state
 *      the guard leaves behind. For ANY other plan (PRO, MAX) the
 *      plan/trial write is SKIPPED entirely (result.trialRestored === false):
 *        - A paying PRO/MAX subscriber was never recycle-dropped;
 *          overwriting their plan with a MAX trial (trialDecisionMade=false)
 *          would desync them from Stripe until the next plan sync.
 *   2. Re-point the fingerprints of the user's connected social accounts to
 *      THIS user, so their next reconnect doesn't re-trip the guard. This step
 *      ALWAYS runs, plan-independently: it is the false-positive remediation
 *      (it's how an admin marks the fingerprint match as a false positive and
 *      stops repeat recycle alerts). We re-point
 *      rather than delete — the protection stays intact: a DIFFERENT user
 *      reconnecting the same social is still flagged.
 *
 * Kept OUT of trial-fingerprint.ts on purpose: that module is imported by the
 * hot OAuth-callback path, and this one pulls in TRIAL_DURATION_MS (→ the Stripe
 * module). Admin-only callers import from here.
 */
import { prisma } from "@/lib/prisma";
import { grantTrialCredits } from "@/lib/credits";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

export interface RestoreTrialResult {
  /** Number of social-account fingerprints re-pointed to this user. */
  readonly fingerprintsRepointed: number;
  /**
   * True ONLY when the MAX-trial plan write actually ran — i.e. the user was
   * FREE (the recycle-guard's drop shape). False for any other plan, where the
   * plan/trial write was skipped and only fingerprints were re-pointed.
   */
  readonly trialRestored: boolean;
}

export async function restoreTrialAndClearFingerprints(
  userId: string,
  now: Date = new Date(),
): Promise<RestoreTrialResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      plan: true,
      connectedAccounts: { select: { platform: true, platformUserId: true } },
    },
  });
  if (!user) throw new Error("User not found");

  // Restore an active MAX trial — but ONLY for a user the guard actually dropped
  // to FREE. trialDecisionMade=false so they sit as a genuinely-trialing user
  // again (effectivePlan → MAX) rather than a settled FREE user. For any other
  // plan the write is skipped: restoring would be a Stripe desync of a paying
  // PRO/MAX subscriber, not a restore.
  const trialRestored = user.plan === "FREE";
  if (trialRestored) {
    await prisma.user.update({
      where: { id: userId },
      data: {
        plan: "MAX",
        trialEndsAt: new Date(now.getTime() + TRIAL_DURATION_MS),
        trialDecisionMade: false,
      },
    });

    // FUND IT (owner, 2026-08-31: *"but still issue credits"*). A restored
    // trial is a trial, and since 2026-08-31 a trial is credit-metered — an
    // unfunded restore would hand the user back a MAX entitlement they cannot
    // spend, which is not a restore.
    //
    // ⚠️ ONCE PER ACCOUNT, EVER. This path is the admin false-positive undo, so
    // it is exactly the path a per-window key would let an operator farm. The
    // key is the credit ACCOUNT id: an account that was already funded during
    // its FIRST trial keeps whatever balance it has and is granted nothing
    // more here. That is the correct answer — the guard took the trial away,
    // not the credits.
    try {
      await grantTrialCredits(userId);
    } catch (grantErr) {
      console.error(`[trial-restore] credit grant failed for ${userId}:`, grantErr);
    }
  }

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

  return { fingerprintsRepointed, trialRestored };
}
