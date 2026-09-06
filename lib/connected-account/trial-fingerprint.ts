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
import { notifyHeldCreditsOnUnmeteredPlan } from "@/lib/stripe/held-credits-notify";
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

  // Recycle candidate confirmed (different user, original owner not paying).
  // Read the CONNECTING account's subscription sentinel before acting. The extra
  // read runs ONLY on this rare recycle branch, so the common connect path is
  // unchanged.
  const connecting = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeSubscriptionId: true },
  });
  // Recycle → drop the connecting account to FREE (revoke its fresh trial).
  // trialDecisionMade=true so they settle as a normal FREE user rather than
  // getting force-redirected into the expired-trial decision flow.
  //
  // BURN THE CREATOR-TRIAL ONE-SHOT (M4): stamp `creatorTrialGrantedAt` too.
  // Without this, a revoked account is left exactly effective-FREE + null-marker
  // — so POST /api/user/enable-creator would GRANT a fresh 7-day MAX trial on the
  // very socials we just revoked, repeatable per throwaway account (bypassing the
  // admin-only trial-restore controls). Stamping the marker here makes the drop
  // consistent with the enable-creator grant's one-shot rule: a recycled account
  // can never re-obtain a trial via enable-creator. `new Date()` is only a
  // "burned" sentinel — the timestamp value is not otherwise consumed. The admin
  // false-positive heal (trial-restore.ts) deliberately PRESERVES this marker
  // (it restores the MAX trial directly and never re-arms the one-shot).
  //
  // STATE HYGIENE: if the connecting row carries a NON-REAL subscription
  // sentinel (e.g. 'dual-account-max' from a permanent-MAX placement, or
  // 'admin-override'), clear it in the SAME write. Leaving it would strand the
  // row as {plan FREE + grant sentinel} — a dead-end state where effectivePlan
  // resolves FREE but decideCreatorPlacement used to read the sentinel as
  // "already at MAX-or-better" and no self-serve path back existed. A REAL
  // `sub_` id is NEVER touched here: a paying subscriber's anchor belongs to
  // Stripe (syncPlanFromStripe), not to this rail.
  const clearGrantSentinel =
    connecting?.stripeSubscriptionId != null &&
    !isRealStripeSubscriptionId(connecting.stripeSubscriptionId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      plan: "FREE",
      trialEndsAt: null,
      trialDecisionMade: true,
      creatorTrialGrantedAt: new Date(),
      ...(clearGrantSentinel ? { stripeSubscriptionId: null } : {}),
    },
  });

  // ══════════════════════════════════════════════════════════════════════════
  // TELL THEM THE MONEY IS HELD. FREE IS NOT CREDIT-METERED, so the balance
  // this row is still holding becomes INVISIBLE the instant the write above
  // lands: `GET /api/credits/balance` answers `{metered:false}` with no
  // numbers, and no screen shows a figure again.
  //
  // This is the same transition `deactivatePro` makes (a metered user moved to
  // an unmetered plan, app/api/stripe/webhook/route.ts) and it is why
  // `notifyHeldCreditsOnUnmeteredPlan` exists — the rule is that EVERY
  // transition which makes a balance unspendable tells the holder. This path
  // was the one that made the transition silently: MEASURED, 27.5 credits
  // before and after a recycle, notifications 0 → 0.
  //
  // ⛳ `await`ed, unlike the webhook's fire-and-forget, and swallowed. This
  // branch is the rare recycle case (the common connect path returns long
  // before here), the notify is one insert, and awaiting is what makes the
  // notice observable rather than racing the response. Swallowed because
  // `recordFingerprintAndEnforce` NEVER throws: the connect itself must still
  // succeed, and the revocation above has already committed.
  //
  // ⛳ THE CYCLE KEY IS THE FINGERPRINT, not a subscription id (there is no
  // subscription here). Reconnecting the SAME social account must not re-notify
  // for the same held balance; a DIFFERENT recycled social is a new event.
  //
  // ⚠️ IT ONLY NOTIFIES. Whether an anti-abuse revocation should also CLAW THE
  // TRIAL'S CREDITS BACK is an open owner question, deliberately not answered
  // here — a downgrade holding credits that become spendable again on upgrade
  // is the DOCUMENTED behaviour of the notice this call sends ("Upgrade to Pro
  // or Max to use them again", lib/stripe/held-credits-notify.ts), and
  // confiscation cannot be done safely without separating an unspent trial
  // grant from purchased top-ups.
  // ══════════════════════════════════════════════════════════════════════════
  await notifyHeldCreditsOnUnmeteredPlan(
    userId,
    "FREE",
    `trial-recycle:${platform}:${platformUserId}`,
  ).catch(() => undefined);

  return { recycled: true };
}
