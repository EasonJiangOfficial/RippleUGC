/**
 * Cross-account claim guard: a given social account (platform + platformUserId)
 * may be connected to only ONE RippleUGC account at a time.
 *
 * WHY
 * ───
 * Two RippleUGC users connecting the SAME Instagram/TikTok/YouTube account would
 * double-publish, double-count views, and fight over the OAuth token on refresh.
 * So a connect is BLOCKED (with a clear message) when the social account is
 * already live on a DIFFERENT RippleUGC user. Once the first user disconnects it
 * (sets `disconnectedAt`), the account is free and another user can connect it.
 *
 * Reconnects by the SAME user are never blocked — the conflict check excludes the
 * current user, so re-auth / token refresh / a reconnect that mints a new
 * platformUserId all pass (per-user dedupe is handled separately in dedupe.ts).
 *
 * Scope: this is keyed on the LIVE rows only (`disconnectedAt: null`). A stale,
 * disconnected row never blocks a fresh connect.
 */
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";

export interface SocialAccountClaim {
  /** The platform enum value, e.g. "INSTAGRAM" | "TIKTOK" | "YOUTUBE". */
  readonly platform: Platform;
  /** The platform's stable user id (IG user id / TikTok open_id / YT channel id). */
  readonly platformUserId: string;
  /** The RippleUGC user attempting the connect — excluded from the conflict check. */
  readonly userId: string;
}

/**
 * Returns the conflicting LIVE connection if this social account is already
 * connected to a DIFFERENT RippleUGC user, else null. Callers should block the
 * connect (redirect to /accounts?error=account_in_use) when this is non-null.
 */
export async function findConflictingClaim(
  claim: SocialAccountClaim,
): Promise<{ id: string; username: string | null } | null> {
  if (!claim.platformUserId) return null; // nothing to key on — let the upsert proceed
  const conflict = await prisma.connectedAccount.findFirst({
    where: {
      platform: claim.platform,
      platformUserId: claim.platformUserId,
      disconnectedAt: null,
      userId: { not: claim.userId },
    },
    select: { id: true, username: true },
  });
  return conflict;
}
