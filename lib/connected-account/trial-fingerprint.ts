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
import { recordAlert } from "@/lib/alerts/record";
import {
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
} from "@/lib/va/managed-creator";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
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
  // Read the CONNECTING account before acting — it decides both the managed
  // exemption below and the (legacy) drive-folder backfill. The extra read +
  // transaction run ONLY on this rare recycle branch, so the common connect path
  // is unchanged.
  const connecting = await prisma.user.findUnique({
    where: { id: userId },
    select: MANAGED_FULFILMENT_SELECT,
  });
  const connectingIsManaged = isVaManagedFulfilmentActive(connecting);

  // ENTITLEMENT × MEMBERSHIP: the exemption below is a FULFILMENT privilege, so
  // it now requires a live entitlement as well as a roster row. In practice the
  // two agree on the case that matters — a creator still inside their trial
  // resolves to MAX and keeps the exemption; one who already lapsed to FREE has
  // no trial left to protect, so the guard has nothing to suppress. Their
  // VaAssignment row is untouched either way.
  //
  // A ROSTERED creator is done-for-you managed. Owner directive (2026-07-10),
  // originally phrased against the ULTRA tier: a managed creator may be
  // downgraded ONLY from the admin side — this AUTOMATIC guard must never drop
  // them. Revoking their trial (→ FREE) merely because they connected a social
  // account would strand their in-production managed content. Spec Q17 deleted
  // that tier; the directive is carried by MEMBERSHIP, which is what "their
  // content is in production with staff" actually means (see
  // lib/va/managed-creator.ts). So SUPPRESS the drop, but preserve the
  // anti-abuse SIGNAL: raise an operator-facing alert (entity-scoped per creator
  // so repeat reconnects dedupe into one row) for a human to review whether the
  // comp is being farmed. Return `recycled: false` — truthful (no drop happened)
  // and it leaves the OAuth caller on the clean-success redirect: no trial
  // revoked, no half-state, the connect itself already succeeded upstream.
  if (connectingIsManaged) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.INTERNAL_TRIAL_RECYCLE,
      code: ALERT_CODES.ULTRA_TRIAL_RECYCLE_BLOCKED,
      message:
        `Managed creator ${userId} connected ${platform} account ${platformUserId}, ` +
        `first fingerprinted to non-paying user ${existing.firstUserId}. ` +
        `Trial-recycle drop SUPPRESSED (managed creators are admin-only ` +
        `downgrade) — review in case the comp is being abused.`,
      entityType: "User",
      entityId: userId,
      context: { platform, platformUserId, firstUserId: existing.firstUserId },
    });
    return { recycled: false };
  }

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
  // DEFENCE-IN-DEPTH: a managed connecting account already returned above, so
  // `connectingIsManaged` is false on this path and the backfill call never runs
  // today. It is retained (guarded, per #751) so that if the managed
  // early-return is ever removed, a managed → FREE write here would STILL
  // atomically backfill legacy drive-watch folders — the only thing standing
  // between a downgraded creator and auto-publishing raw footage. Do NOT delete
  // it as "dead code".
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
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        plan: "FREE",
        trialEndsAt: null,
        trialDecisionMade: true,
        creatorTrialGrantedAt: new Date(),
        ...(clearGrantSentinel ? { stripeSubscriptionId: null } : {}),
      },
    });
    if (connectingIsManaged) {
      await demoteUltraDriveFolders(tx, userId);
    }
  });
  return { recycled: true };
}
