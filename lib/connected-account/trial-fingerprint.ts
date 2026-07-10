/**
 * Anti-trial-recycle fingerprint enforcement.
 *
 * THE ABUSE VECTOR
 * ────────────────
 * Registration grants a 7-day MAX trial immediately. So a user could: let the
 * trial expire (or downgrade to FREE) → create a brand-new account (fresh MAX
 * trial) → reconnect the SAME social accounts → use Pro/Max again, forever.
 *
 * THE FINGERPRINT
 * ───────────────
 * The FIRST time any RippleUGC user connects a social account (platform +
 * platformUserId) we record it in `SocialAccountFingerprint` (firstUserId). The
 * row SURVIVES account deletion (bare id, no FK) so deleting the account can't
 * reset it. On every subsequent connect we check: is this social account
 * fingerprinted to a DIFFERENT user whose original account is NOT a paying
 * subscriber? If so it's the recycle vector → the CONNECTING account is dropped
 * to FREE (its fresh trial revoked). The connect itself still succeeds.
 *
 * WHAT IS *NOT* A RECYCLE (so we don't punish legitimate users)
 *   - The same user reconnecting their own account (firstUserId === userId).
 *   - The original owner is a real paying subscriber — then the social moving to
 *     a new account is a legit transfer (or the simultaneous-use case, which the
 *     live-connection claim guard handles separately), not trial farming.
 *
 * Pairs with claim-guard.ts: that blocks SIMULTANEOUS live connections (data
 * integrity); this blocks SEQUENTIAL trial recycling (billing abuse).
 */
import { prisma } from "@/lib/prisma";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";
import type { Platform } from "@prisma/client";

export interface FingerprintArgs {
  readonly platform: Platform;
  readonly platformUserId: string;
  readonly userId: string;
}

export interface FingerprintResult {
  /** True iff a recycle was detected and the connecting account was dropped to FREE. */
  readonly recycled: boolean;
}

/**
 * Record the social-account fingerprint (first connect only) and, if this is a
 * trial-recycle, revoke the connecting account's trial (→ FREE). Call AFTER the
 * ConnectedAccount upsert succeeds, with the connecting user's id. Best-effort
 * on the create (tolerates a unique-conflict race); never throws.
 */
export async function recordFingerprintAndEnforce(
  args: FingerprintArgs,
): Promise<FingerprintResult> {
  const { platform, platformUserId, userId } = args;
  if (!platformUserId) return { recycled: false };

  const existing = await prisma.socialAccountFingerprint.findUnique({
    where: { platform_platformUserId: { platform, platformUserId } },
    select: { firstUserId: true },
  });

  // First sighting anywhere → record it and stop. No recycle.
  if (!existing) {
    try {
      await prisma.socialAccountFingerprint.create({
        data: { platform, platformUserId, firstUserId: userId },
      });
    } catch {
      // A concurrent connect won the unique race — harmless.
    }
    return { recycled: false };
  }

  // Same human reconnecting their own original account → never a recycle.
  if (existing.firstUserId === userId) return { recycled: false };

  // Different user. Only a recycle if the ORIGINAL owner is NOT a paying
  // subscriber (trial expired / downgraded / deleted account). A paying
  // original = legitimate transfer → leave the connecting account alone.
  const firstUser = await prisma.user.findUnique({
    where: { id: existing.firstUserId },
    select: { stripeSubscriptionId: true },
  });
  const originalIsPaying =
    firstUser != null && isRealStripeSubscriptionId(firstUser.stripeSubscriptionId);
  if (originalIsPaying) return { recycled: false };

  // Recycle → drop the connecting account to FREE (revoke its fresh trial).
  // trialDecisionMade=true so they settle as a normal FREE user rather than
  // getting force-redirected into the expired-trial decision flow.
  //
  // A currently-ULTRA connecting user is an ULTRA → FREE transition, which is a
  // fail-closed drive trigger: backfill their legacy drive-watch folders in the
  // SAME transaction as the plan write so a `folderId` still pointing at the
  // ULTRA RAW inbox can never be auto-imported once `isUltra` flips false. The
  // extra plan read + transaction run ONLY on the (rare) recycle branch, so the
  // common connect path is unchanged.
  const connecting = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true },
  });
  const demotedFromUltra = connecting?.plan === "ULTRA";
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { plan: "FREE", trialEndsAt: null, trialDecisionMade: true },
    });
    if (demotedFromUltra) {
      await demoteUltraDriveFolders(tx, userId);
    }
  });
  return { recycled: true };
}
