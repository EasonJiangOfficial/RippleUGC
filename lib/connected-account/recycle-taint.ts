/**
 * Recycle-taint predicate for the dual-account permanent-MAX placement.
 *
 * WHY THIS EXISTS
 * ───────────────
 * The anti-trial-recycle rail (trial-fingerprint.ts) demotes a connecting
 * account to FREE when it connects a social account first fingerprinted by a
 * DIFFERENT, non-paying user — so a throwaway account can never re-obtain a
 * trial on recycled socials. POST /api/user/enable-creator now places
 * qualifying rows on the PERMANENT MAX plan — strictly stronger than the 7-day
 * trial the rail exists to deny — so the placement must be denied to exactly
 * the rows the rail has acted (or would act) against.
 *
 * THE DISCRIMINATOR — why the fingerprint table, not the User row
 * ───────────────────────────────────────────────────────────────
 * The rail's demotion leaves no dedicated marker on the User row, and every
 * candidate field is ambiguous:
 *   - `creatorTrialGrantedAt` is ALSO set by the legitimate one-shot creator
 *     trial grant — the exact rows the permanent-MAX heal exists for.
 *   - {plan FREE, trialEndsAt null, trialDecisionMade true} is ALSO the shape
 *     the Stripe cancel path (deactivatePro) leaves on a legitimately-lapsed
 *     ex-payer.
 * The state that IS recycle-specific is the durable `SocialAccountFingerprint`
 * table the rail itself keys on: a user is tainted iff one of their OWN
 * ConnectedAccount rows carries a social identity first fingerprinted to a
 * DIFFERENT user whose original account is not a real `sub_` payer (a deleted
 * original counts as non-paying — same as the rail). This re-evaluates the
 * rail's own predicate, so:
 *   - a legitimate previously-trialed dual account (socials fingerprinted to
 *     THEMSELVES) is never tainted and still receives the MAX heal,
 *   - a legitimate transfer (original owner is a paying subscriber) is never
 *     tainted — mirroring the rail's own exemption,
 *   - the admin false-positive heal (trial-restore.ts) RE-POINTS fingerprints
 *     to the user, which clears the taint here too — one remediation path
 *     fixes both the rail and the placement.
 *
 * Soft-disconnected accounts (disconnectedAt set) are DELIBERATELY included:
 * disconnecting the recycled social before enabling must not launder the taint.
 *
 * Kept OUT of trial-fingerprint.ts (imported by the hot OAuth-callback path)
 * for the same reason trial-restore.ts is — placement callers import from here.
 */
import { prisma } from "@/lib/prisma";
import { isRealStripeSubscriptionId } from "@/lib/plan";

/**
 * True iff the anti-trial-recycle rail has acted (or would act) against this
 * user: any of their connected social accounts — including soft-disconnected
 * ones — is fingerprinted to a DIFFERENT user whose original account is not a
 * real paying subscriber (absent/deleted counts as non-paying).
 */
export async function hasRecycleTaintedSocials(userId: string): Promise<boolean> {
  // ALL of the user's connected accounts — no disconnectedAt filter, so a
  // soft-disconnect cannot launder the taint before an enable.
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId },
    select: { platform: true, platformUserId: true },
  });
  const keys = accounts.filter((a) => a.platformUserId);
  if (keys.length === 0) return false;

  const fingerprints = await prisma.socialAccountFingerprint.findMany({
    where: {
      OR: keys.map((a) => ({
        platform: a.platform,
        platformUserId: a.platformUserId,
      })),
    },
    select: { firstUserId: true },
  });
  const foreignFirstIds = [
    ...new Set(
      fingerprints
        .filter((f) => f.firstUserId !== userId)
        .map((f) => f.firstUserId),
    ),
  ];
  if (foreignFirstIds.length === 0) return false;

  // Same exemption as the rail: a PAYING original owner means a legitimate
  // transfer, not trial farming. An absent (deleted) original is non-paying.
  const originals = await prisma.user.findMany({
    where: { id: { in: foreignFirstIds } },
    select: { id: true, stripeSubscriptionId: true },
  });
  const payingIds = new Set(
    originals
      .filter((o) => isRealStripeSubscriptionId(o.stripeSubscriptionId))
      .map((o) => o.id),
  );
  return foreignFirstIds.some((id) => !payingIds.has(id));
}
