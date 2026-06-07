/**
 * Impersonation-aware acting-user resolver for the read-only "View as" surface.
 *
 * The bridge that lets the existing creator read APIs serve the IMPERSONATED
 * creator's data without touching dozens of routes. A small set of GET read
 * endpoints (dashboard, campaigns, finances reads) call this INSTEAD of
 * `requireSession().userId`. The middleware mutation block guarantees non-GET
 * can never reach an impersonated surface, so this only ever widens read scope.
 *
 * Security mirrors `resolveImpersonation` but in a request-less server context
 * (Route Handlers using `requireSession`): the cookie's `leaderId` must equal
 * the live NextAuth session id, and the audit row must still be live.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import {
  IMPERSONATION_COOKIE,
  verifyImpersonationToken,
} from "@/lib/community/cookie";

export interface ActingUserResult {
  /** The user whose data to serve: impersonated creator, or the session user. */
  actingUserId: string;
  /** True when a valid, live impersonation session is in effect. */
  impersonating: boolean;
  error: null;
}

export interface ActingUserError {
  actingUserId: null;
  impersonating: false;
  error: NextResponse;
}

/**
 * Resolve the acting user id for an impersonation-aware GET read.
 *
 * - Unauthenticated → 401 error (from requireSession).
 * - No valid live impersonation cookie → acts as the session user.
 * - Valid cookie whose leaderId matches the session AND the leader's org is
 *   COMMUNITY AND the audit row is live → acts as the impersonated creator.
 */
export async function resolveActingUserId(): Promise<
  ActingUserResult | ActingUserError
> {
  const { userId, error } = await requireSession();
  if (error || !userId) {
    return {
      actingUserId: null,
      impersonating: false,
      error: error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const { cookies } = await import("next/headers");
  const store = await cookies();
  const raw = store.get(IMPERSONATION_COOKIE)?.value;
  const claim = await verifyImpersonationToken(raw);

  // No (valid) cookie, or it belongs to a different leader → act as self.
  if (!claim || claim.leaderId !== userId) {
    return { actingUserId: userId, impersonating: false, error: null };
  }

  // Confirm the leader is still a COMMUNITY org and the session row is live.
  const [leader, row] = await Promise.all([
    prisma.user.findUnique({
      where: { id: claim.leaderId },
      select: { orgType: true },
    }),
    prisma.impersonationSession.findUnique({
      where: { id: claim.sessionId },
      select: { endedAt: true, leaderId: true, creatorId: true },
    }),
  ]);

  const live =
    leader?.orgType === COMMUNITY_ORG_TYPE &&
    row !== null &&
    row.endedAt === null &&
    row.leaderId === claim.leaderId &&
    row.creatorId === claim.creatorId;

  if (!live) {
    return { actingUserId: userId, impersonating: false, error: null };
  }

  return { actingUserId: claim.creatorId, impersonating: true, error: null };
}
