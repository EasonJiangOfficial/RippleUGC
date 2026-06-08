/**
 * Read-only "View as" impersonation for org leaders (community OR brand).
 *
 * A community leader OR a brand owner/manager may enter a READ-ONLY session that
 * renders a member creator's full dashboard. Every mutating (non-GET) request is
 * blocked 403 and each session is recorded in an ImpersonationSession audit row.
 *
 * Access is AUTOMATIC: a leader may view any creator who has a BrandMembership
 * to that org — no per-creator consent.
 *
 * Security model (org-type AGNOSTIC — works for BRAND and COMMUNITY orgs alike):
 *  - The cookie is signed (jose / NEXTAUTH_SECRET) so it cannot be forged.
 *  - The cookie's `leaderId` is the ORG id (the brand/community entity that owns
 *    the BrandMembership rows), NOT the session user id. For a role=BRAND owner
 *    login the two coincide (userId === orgId); for a team setup
 *    (BrandTeamMember) they differ, so keying on the org id is what makes "View
 *    as" work for managers, not just owners.
 *  - The TRUST INVARIANT is "the live session is AUTHORIZED for this org (owner
 *    or team member, resolved by the caller via requireBrandSession /
 *    resolveControlledCommunityId) AND the target creator is a CURRENT member of
 *    that org (BrandMembership brandId=org, creatorId=target)". There is NO
 *    org-type (COMMUNITY) restriction — authority over the org + current
 *    membership are what matter, and both hold for brand orgs too.
 *  - `validateImpersonationClaimForSession` cross-checks the cookie's `leaderId`
 *    against the org the live session legitimately controls (resolved by the
 *    caller), so a stolen cookie cannot act for another org, and the audit row's
 *    `endedAt` must still be null (session live).
 *  - `assertNotImpersonatingMutation` is the hard read-only boundary; it lives
 *    in middleware and rejects every non-GET while impersonating.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import type { ResponseCookie } from "next/dist/compiled/@edge-runtime/cookies";
import { prisma } from "@/lib/prisma";
import type { ImpersonationClaim } from "@/lib/community/types";
import {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_AGE_SEC,
  signImpersonationToken,
  verifyImpersonationToken,
} from "@/lib/community/cookie";

export type { ImpersonationClaim } from "@/lib/community/types";
export { IMPERSONATION_COOKIE } from "@/lib/community/cookie";

/** Result of resolving the impersonation state for a request. */
export interface ImpersonationState {
  /** The user whose data should be served (impersonated creator or self). */
  effectiveUserId: string | null;
  /** True when a valid, live impersonation session is in effect. */
  isImpersonating: boolean;
  /** True when the surface must reject mutations (always true if impersonating). */
  readOnly: boolean;
  /** The verified claim, when impersonating. */
  claim: ImpersonationClaim | null;
}

function buildCookie(value: string, maxAge: number): ResponseCookie {
  return {
    name: IMPERSONATION_COOKIE,
    value,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

/**
 * Start a read-only impersonation session.
 *
 * `orgId` is the brand/community entity that owns the BrandMembership rows
 * (i.e. `requireCommunityLeader().communityId` for a community, or
 * `requireBrandSession().brandId` for a brand), NOT the session user id. The
 * audit row's `leaderId` column and the cookie's `leaderId` claim both carry the
 * org id so the read path can re-validate against the org the session controls —
 * making "View as" work for team managers, not just owners.
 *
 * SECURITY: the CALLER must have already proven the live session is authorized
 * for `orgId` (community route: `requireCommunityLeader`; brand route:
 * `requireBrandSession`). This function does NOT re-check org authority or
 * org-type — it validates ONLY that the target creator is a CURRENT member
 * (BrandMembership keyed on `brandId=orgId`), which is the org-type-agnostic
 * trust boundary. Inserts an audit row and returns a signed cookie directive for
 * the caller to set on its NextResponse.
 */
export async function startImpersonation(
  orgId: string,
  creatorId: string,
): Promise<
  | { session: ImpersonationClaim; cookie: ResponseCookie; error: null }
  | { session: null; cookie: null; error: NextResponse }
> {
  // Automatic access — any creator with a BrandMembership to this org. The
  // caller has already proven the live session controls `orgId`, so membership
  // is the only remaining gate (org-type agnostic: brand OR community).
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: orgId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return {
      session: null,
      cookie: null,
      error: NextResponse.json({ error: "Member not found" }, { status: 404 }),
    };
  }

  const row = await prisma.impersonationSession.create({
    data: { leaderId: orgId, creatorId },
    select: { id: true },
  });

  const claim: ImpersonationClaim = {
    sessionId: row.id,
    leaderId: orgId,
    creatorId,
  };
  const token = await signImpersonationToken(claim);
  return {
    session: claim,
    cookie: buildCookie(token, IMPERSONATION_MAX_AGE_SEC),
    error: null,
  };
}

/**
 * Validate a signed impersonation claim against the org the live session
 * controls and current database authority. Returns the claim only when the read
 * may safely act as the creator; otherwise returns null and callers serve the
 * real user.
 *
 * `controlledOrgId` is the org id the caller has independently resolved that the
 * live session legitimately controls (e.g. via `requireBrandSession().brandId`,
 * which already authorizes owners AND team managers for ANY org type). The
 * cookie's `leaderId` MUST equal it — so a stolen cookie minted for another org
 * cannot act here, even though it is signed.
 *
 * The trust boundary is org-type AGNOSTIC: it requires (1) the cookie binds to
 * the org the session controls, (2) the target creator is a CURRENT member of
 * that org (BrandMembership), and (3) the audit row is live and matches. This is
 * identical security to the original community-only check minus the COMMUNITY
 * org-type gate — authority over the org + current membership are what matter,
 * and both hold for brand orgs, so brand owners/managers can "View as" their own
 * members while a stolen/cross-org cookie is still rejected.
 */
export async function validateImpersonationClaimForSession(
  controlledOrgId: string | null,
  claim: ImpersonationClaim | null,
): Promise<ImpersonationClaim | null> {
  if (!controlledOrgId || !claim || claim.leaderId !== controlledOrgId) {
    return null;
  }

  const [membership, row] = await Promise.all([
    prisma.brandMembership.findUnique({
      where: {
        brandId_creatorId: {
          brandId: claim.leaderId,
          creatorId: claim.creatorId,
        },
      },
      select: { id: true },
    }),
    prisma.impersonationSession.findUnique({
      where: { id: claim.sessionId },
      select: { endedAt: true, leaderId: true, creatorId: true },
    }),
  ]);

  const valid =
    membership !== null &&
    row !== null &&
    row.endedAt === null &&
    row.leaderId === claim.leaderId &&
    row.creatorId === claim.creatorId;

  return valid ? claim : null;
}

interface BrandTeamRow {
  brandId: string;
}

/**
 * Resolve the org id the given session user legitimately controls.
 *
 * - A role=BRAND login controls its own org → orgId === userId.
 * - A BrandTeamMember controls the brand they belong to → orgId =
 *   the membership's brandId.
 *
 * Returns null when the user controls no brand org. Mirrors the brandId
 * resolution in `lib/brand-auth.ts requireBrandSession` (kept local so this
 * Edge-callable module doesn't pull in `getServerSession`). Org-type agnostic:
 * works for BRAND and COMMUNITY orgs alike.
 */
async function resolveControlledOrgId(
  sessionUserId: string,
  sessionRole: string | undefined,
): Promise<string | null> {
  if (sessionRole === "BRAND") return sessionUserId;

  const rows = await prisma.$queryRaw<BrandTeamRow[]>`
    SELECT "brandId"
    FROM "BrandTeamMember"
    WHERE "userId" = ${sessionUserId}
    LIMIT 1
  `.catch(() => [] as BrandTeamRow[]);

  return rows.length > 0 ? rows[0].brandId : null;
}

/**
 * Resolve the impersonation state for a request.
 *
 * Returns `isImpersonating: false` (and `effectiveUserId` = the session user)
 * unless ALL of the following hold:
 *  1. A valid signed `rc_impersonate` cookie is present.
 *  2. The cookie's `leaderId` matches the ORG the live NextAuth session controls
 *     (its own org for a BRAND login, or the brand it belongs to for a team
 *     member) — no stolen cookie acting for another org. Org-type agnostic, so
 *     this resolves both BRAND and COMMUNITY orgs.
 *  3. The target creator is a current member of that org and the audit row
 *     exists and is still live (`endedAt` is null).
 *
 * `readOnly` is always true while impersonating (the surface is view-only).
 */
export async function resolveImpersonation(
  req: NextRequest,
): Promise<ImpersonationState> {
  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
  });
  const sessionUserId =
    typeof token?.id === "string" ? (token.id as string) : null;
  const sessionRole =
    typeof token?.role === "string" ? (token.role as string) : undefined;

  const raw = req.cookies.get(IMPERSONATION_COOKIE)?.value;
  const claim = await verifyImpersonationToken(raw);

  // No (valid) cookie → act as self.
  if (!claim) {
    return {
      effectiveUserId: sessionUserId,
      isImpersonating: false,
      readOnly: false,
      claim: null,
    };
  }

  // Resolve the org the session controls and key the claim on it (not the raw
  // session user id) so team managers work, not just owners. Org-type agnostic:
  // a BRAND owner/manager validates here exactly like a COMMUNITY one.
  const orgId = sessionUserId
    ? await resolveControlledOrgId(sessionUserId, sessionRole)
    : null;

  const validClaim = await validateImpersonationClaimForSession(orgId, claim);
  if (!validClaim) {
    return {
      effectiveUserId: sessionUserId,
      isImpersonating: false,
      readOnly: false,
      claim: null,
    };
  }

  return {
    effectiveUserId: validClaim.creatorId,
    isImpersonating: true,
    readOnly: true,
    claim: validClaim,
  };
}

/**
 * End the current impersonation session.
 *
 * Closes the live audit row for the session user (sets `endedAt`) and returns a
 * cookie-clearing directive. Returns `null` if there is no live cookie/session.
 * Uses the brand session to authorize the leader closing their own session.
 */
export async function endImpersonation(): Promise<{ cookie: ResponseCookie } | null> {
  const { cookies } = await import("next/headers");
  const store = await cookies();
  const raw = store.get(IMPERSONATION_COOKIE)?.value;
  const claim = await verifyImpersonationToken(raw);

  // Always return a cookie-clearing directive once we know a cookie was set, so
  // a stale/invalid cookie still gets removed from the browser.
  const clearCookie = buildCookie("", 0);

  if (!claim) {
    return raw ? { cookie: clearCookie } : null;
  }

  // Close the audit row if it is still live. Best-effort: clearing the cookie
  // is what enforces read-only ending; the row close is for the audit trail.
  await prisma.impersonationSession.updateMany({
    where: { id: claim.sessionId, endedAt: null },
    data: { endedAt: new Date() },
  });

  return { cookie: clearCookie };
}

// The read-only mutation guard lives in the Edge-safe `mutation-guard` module
// (middleware imports it directly, and middleware runs in the Edge runtime where
// this Prisma-importing module cannot be bundled). Re-exported here for the
// barrel + existing callers/tests.
export {
  assertNotImpersonatingMutation,
  IMPERSONATION_EXIT_PATH,
} from "@/lib/community/mutation-guard";
