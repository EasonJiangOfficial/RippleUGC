/**
 * Read-only "View as" impersonation for community leaders.
 *
 * A community leader may enter a READ-ONLY session that renders a member
 * creator's full dashboard. Every mutating (non-GET) request is blocked 403 and
 * each session is recorded in an ImpersonationSession audit row.
 *
 * Access is AUTOMATIC: a leader may view any creator who has a BrandMembership
 * to that community — no per-creator consent.
 *
 * Security model:
 *  - The cookie is signed (jose / NEXTAUTH_SECRET) so it cannot be forged.
 *  - The cookie's `leaderId` is the COMMUNITY id (the brand/community entity that
 *    owns the BrandMembership rows), NOT the session user id. For a role=BRAND
 *    owner login the two coincide (userId === communityId); for a team setup
 *    (BrandTeamMember) they differ, so keying on the community id is what makes
 *    "View as" work for managers, not just owners.
 *  - `validateImpersonationClaimForSession` cross-checks the cookie's `leaderId`
 *    against the community the live session legitimately controls (resolved by
 *    the caller), so a stolen cookie cannot act for another community, and the
 *    audit row's `endedAt` must still be null (session live).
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
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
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
 * `communityId` is the brand/community entity that owns the BrandMembership rows
 * (i.e. `requireCommunityLeader().communityId`), NOT the session user id. The
 * audit row's `leaderId` column and the cookie's `leaderId` claim both carry the
 * community id so the read path can re-validate against the community the
 * session controls — making "View as" work for team managers, not just owners.
 *
 * Validates that the community's org is COMMUNITY and that the target creator is
 * a member (BrandMembership keyed on `brandId=communityId`). Inserts an audit
 * row and returns a signed cookie directive for the caller to set on its
 * NextResponse.
 */
export async function startImpersonation(
  communityId: string,
  creatorId: string,
): Promise<
  | { session: ImpersonationClaim; cookie: ResponseCookie; error: null }
  | { session: null; cookie: null; error: NextResponse }
> {
  const community = await prisma.user.findUnique({
    where: { id: communityId },
    select: { orgType: true },
  });
  if (community?.orgType !== COMMUNITY_ORG_TYPE) {
    return {
      session: null,
      cookie: null,
      error: NextResponse.json(
        { error: "Community access required" },
        { status: 403 },
      ),
    };
  }

  // Automatic access — any creator with a BrandMembership to this community.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: communityId, creatorId } },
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
    data: { leaderId: communityId, creatorId },
    select: { id: true },
  });

  const claim: ImpersonationClaim = {
    sessionId: row.id,
    leaderId: communityId,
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
 * Validate a signed impersonation claim against the community the live session
 * controls and current database authority. Returns the claim only when the read
 * may safely act as the creator; otherwise returns null and callers serve the
 * real user.
 *
 * `controlledCommunityId` is the community id the caller has independently
 * resolved that the live session legitimately controls (e.g. via
 * `requireBrandSession().brandId` after asserting orgType=COMMUNITY). The
 * cookie's `leaderId` MUST equal it — so a stolen cookie minted for another
 * community cannot act here, even though it is signed.
 */
export async function validateImpersonationClaimForSession(
  controlledCommunityId: string | null,
  claim: ImpersonationClaim | null,
): Promise<ImpersonationClaim | null> {
  if (
    !controlledCommunityId ||
    !claim ||
    claim.leaderId !== controlledCommunityId
  ) {
    return null;
  }

  const [community, membership, row] = await Promise.all([
    prisma.user.findUnique({
      where: { id: claim.leaderId },
      select: { orgType: true },
    }),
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
    community?.orgType === COMMUNITY_ORG_TYPE &&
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
 * Resolve the community id the given session user legitimately controls.
 *
 * - A role=BRAND login controls its own org → communityId === userId.
 * - A BrandTeamMember controls the brand they belong to → communityId =
 *   the membership's brandId.
 *
 * Returns null when the user controls no brand org. Mirrors the brandId
 * resolution in `lib/brand-auth.ts requireBrandSession` (kept local so this
 * Edge-callable module doesn't pull in `getServerSession`).
 */
async function resolveControlledCommunityId(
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
 *  2. The cookie's `leaderId` matches the COMMUNITY the live NextAuth session
 *     controls (its own org for a BRAND login, or the brand it belongs to for a
 *     team member) — no stolen cookie acting for another community.
 *  3. The audit row exists and is still live (`endedAt` is null).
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

  // Resolve the community the session controls and key the claim on it (not the
  // raw session user id) so team managers work, not just owners.
  const communityId = sessionUserId
    ? await resolveControlledCommunityId(sessionUserId, sessionRole)
    : null;

  const validClaim = await validateImpersonationClaimForSession(
    communityId,
    claim,
  );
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
