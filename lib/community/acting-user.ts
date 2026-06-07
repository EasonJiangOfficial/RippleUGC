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
import {
  IMPERSONATION_COOKIE,
  verifyImpersonationToken,
} from "@/lib/community/cookie";
import { validateImpersonationClaimForSession } from "@/lib/community/impersonation";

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
export async function resolveActingUserId(sessionUserId?: string): Promise<
  ActingUserResult | ActingUserError
> {
  let userId = sessionUserId ?? null;
  if (!userId) {
    const sessionResult = await requireSession();
    if (sessionResult.error || !sessionResult.userId) {
      return {
        actingUserId: null,
        impersonating: false,
        error:
          sessionResult.error ??
          NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }
    userId = sessionResult.userId;
  }

  // Read the impersonation cookie from the request scope. `cookies()` throws
  // "called outside a request scope" in contexts without one (unit tests, or
  // non-request server code) — in that case there is no impersonation and we
  // act as the session user. At runtime, route handlers always have the scope.
  let raw: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    raw = store.get(IMPERSONATION_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  const claim = await verifyImpersonationToken(raw);

  // No (valid) cookie, or it belongs to a different leader → act as self.
  if (!claim || claim.leaderId !== userId) {
    return { actingUserId: userId, impersonating: false, error: null };
  }

  const validClaim = await validateImpersonationClaimForSession(userId, claim);
  if (!validClaim) {
    return { actingUserId: userId, impersonating: false, error: null };
  }

  return {
    actingUserId: validClaim.creatorId,
    impersonating: true,
    error: null,
  };
}
