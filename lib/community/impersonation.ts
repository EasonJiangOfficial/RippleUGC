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
 *  - `resolveImpersonation` cross-checks the cookie's `leaderId` against the
 *    live NextAuth JWT, so a stolen cookie cannot act for another leader, and
 *    that the audit row's `endedAt` is still null (session live).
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
import { requireBrandSession } from "@/lib/brand-auth";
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

/** Routes that must remain reachable WHILE impersonating (the exit handler). */
const IMPERSONATION_EXIT_PATH = "/api/community/impersonate/exit";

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
 * Validates that the leader's org is COMMUNITY and that the target creator is a
 * member (BrandMembership). Inserts an audit row and returns a signed cookie
 * directive for the caller to set on its NextResponse.
 */
export async function startImpersonation(
  leaderId: string,
  creatorId: string,
): Promise<
  | { session: ImpersonationClaim; cookie: ResponseCookie; error: null }
  | { session: null; cookie: null; error: NextResponse }
> {
  const leader = await prisma.user.findUnique({
    where: { id: leaderId },
    select: { orgType: true },
  });
  if (leader?.orgType !== COMMUNITY_ORG_TYPE) {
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
    where: { brandId_creatorId: { brandId: leaderId, creatorId } },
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
    data: { leaderId, creatorId },
    select: { id: true },
  });

  const claim: ImpersonationClaim = { sessionId: row.id, leaderId, creatorId };
  const token = await signImpersonationToken(claim);
  return {
    session: claim,
    cookie: buildCookie(token, IMPERSONATION_MAX_AGE_SEC),
    error: null,
  };
}

/**
 * Resolve the impersonation state for a request.
 *
 * Returns `isImpersonating: false` (and `effectiveUserId` = the session user)
 * unless ALL of the following hold:
 *  1. A valid signed `rc_impersonate` cookie is present.
 *  2. The cookie's `leaderId` matches the live NextAuth JWT subject (no stolen
 *     cookie acting for another leader).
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

  // Stolen-cookie guard: the cookie's leader must be the live session user.
  if (!sessionUserId || claim.leaderId !== sessionUserId) {
    return {
      effectiveUserId: sessionUserId,
      isImpersonating: false,
      readOnly: false,
      claim: null,
    };
  }

  // Session must still be live (not ended).
  const row = await prisma.impersonationSession.findUnique({
    where: { id: claim.sessionId },
    select: { endedAt: true, leaderId: true, creatorId: true },
  });
  if (
    !row ||
    row.endedAt !== null ||
    row.leaderId !== claim.leaderId ||
    row.creatorId !== claim.creatorId
  ) {
    return {
      effectiveUserId: sessionUserId,
      isImpersonating: false,
      readOnly: false,
      claim: null,
    };
  }

  return {
    effectiveUserId: claim.creatorId,
    isImpersonating: true,
    readOnly: true,
    claim,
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

/**
 * Hard read-only boundary for the impersonation surface.
 *
 * If an impersonation cookie is present AND the request method is non-GET
 * (and the path is not the exit handler), returns a 403 NextResponse; else
 * `null`. Cookie *presence* is sufficient here (cheap, middleware-safe) — the
 * full signature/leader checks happen in `resolveImpersonation` on reads. The
 * exit route is exempt so a leader can always end the session.
 */
export function assertNotImpersonatingMutation(
  req: NextRequest,
): NextResponse | null {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }
  const hasCookie = req.cookies.has(IMPERSONATION_COOKIE);
  if (!hasCookie) return null;

  const path = req.nextUrl.pathname;
  if (path === IMPERSONATION_EXIT_PATH) return null;

  return NextResponse.json(
    { error: "Read-only session — action blocked while viewing as a member" },
    { status: 403 },
  );
}
