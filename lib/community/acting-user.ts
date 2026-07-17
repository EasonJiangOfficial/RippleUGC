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
 * the ORG the live session controls (resolved via `requireBrandSession`, which
 * authorizes owners AND team managers for ANY org type), and the audit row must
 * still be live. Keying on the controlled org id — rather than the raw session
 * user id — is what lets a team manager "View as", not only the role=BRAND owner
 * login (where userId === orgId). Org-type AGNOSTIC: a BRAND owner/manager
 * viewing their own member resolves here exactly like a COMMUNITY leader.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  IMPERSONATION_COOKIE,
  verifyImpersonationToken,
} from "@/lib/community/cookie";
import { validateImpersonationClaimForSession } from "@/lib/community/impersonation";

export interface ActingUserResult {
  /** The user whose data to serve: impersonated creator, or the session user. */
  actingUserId: string;
  /**
   * The LIVE session user (the impersonator when impersonating; otherwise the
   * same as actingUserId). Callers that must reconcile the DATA's tenant against
   * the real logged-in user — not the widened acting id — use this. It is the
   * SESSION user id (owner login → orgId, or the raw team-manager user id).
   */
  sessionUserId: string;
  /**
   * The ORG the impersonation session is BOUND to (the cookie's/claim's
   * `leaderId`, i.e. the single brand/community the live session proved it
   * controls via requireBrandSession). This is the ONLY tenant a "View as"
   * read may authorize — NOT every org the session user manages. Tenant guards
   * (lib/community/session-scope.ts) admit a campaign iff its resolved org ===
   * `scopeOrgId`, so a multi-org leader viewing member M can never reach M's
   * OTHER-org data. `null` when not impersonating (the guards never run then).
   */
  scopeOrgId: string | null;
  /** True when a valid, live impersonation session is in effect. */
  impersonating: boolean;
  /**
   * When `impersonating`, the org the impersonation is bound to (the cookie's
   * `leaderId`, === the org the session controls). `null` when acting as self.
   * Callers on COMMUNITY-scoped surfaces reconcile this against the accessed
   * `communityId` so a leader of A "viewing as" a member shared with B cannot
   * read B's community through the impersonation (CJ-7).
   */
  leaderId: string | null;
  error: null;
}

export interface ActingUserError {
  actingUserId: null;
  sessionUserId: null;
  scopeOrgId: null;
  impersonating: false;
  leaderId: null;
  error: NextResponse;
}

/**
 * Resolve the acting user id for an impersonation-aware GET read.
 *
 * - Unauthenticated → 401 error (from requireSession).
 * - No valid live impersonation cookie → acts as the session user.
 * - Valid cookie whose leaderId matches the ORG the session controls (owner or
 *   team manager, any org type) AND the target is a current member of that org
 *   AND the audit row is live → acts as the impersonated creator.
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
        sessionUserId: null,
        scopeOrgId: null,
        impersonating: false,
        leaderId: null,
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

  // No (valid) cookie → act as self. (Cheap exit before any extra DB work — the
  // community-id resolution below only runs when a signed claim is present.)
  if (!claim) {
    return {
      actingUserId: userId,
      sessionUserId: userId,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: null,
    };
  }

  // Resolve the org the live session controls (its own org for a BRAND login, or
  // the brand it belongs to for a team member) and require the cookie's leaderId
  // to equal it. For a role=BRAND owner login this is just the session user id
  // (userId === orgId); for a team manager it is the brand they manage.
  // `requireBrandSession` authorizes owners AND team managers for ANY org type,
  // so this keeps the read-only security model intact for BRAND and COMMUNITY
  // orgs alike: a stolen cookie minted for another org cannot act here, even
  // though it is signed. `requireBrandSession` re-reads the session — acceptable
  // since we only reach this branch when an impersonation cookie is present.
  const brand = await requireBrandSession();
  const orgId = brand.error ? null : brand.brandId;

  if (!orgId || claim.leaderId !== orgId) {
    return {
      actingUserId: userId,
      sessionUserId: userId,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: null,
    };
  }

  const validClaim = await validateImpersonationClaimForSession(orgId, claim);
  if (!validClaim) {
    return {
      actingUserId: userId,
      sessionUserId: userId,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: null,
    };
  }

  return {
    actingUserId: validClaim.creatorId,
    sessionUserId: userId,
    // Bind the read to the org the impersonation cookie was minted for (===
    // orgId, since validateImpersonationClaimForSession required claim.leaderId
    // === orgId). Tenant guards authorize ONLY this org — never the full set of
    // brands the session user manages.
    scopeOrgId: validClaim.leaderId,
    impersonating: true,
    // The org this impersonation is bound to (=== the controlled orgId). Callers
    // reconcile this against the accessed communityId (CJ-7).
    leaderId: orgId,
    error: null,
  };
}
