/**
 * Signed-cookie helpers for the admin "Log in as" (full act-as) session.
 *
 * Mirrors the community "View as" cookie (lib/community/cookie.ts): the payload
 * is a JWT (HS256) signed with NEXTAUTH_SECRET via jose — no new secret, no new
 * package. The cookie is httpOnly + SameSite=Lax + Secure (prod) so client JS
 * can never read it; the banner/UI learns the state from the status endpoint.
 *
 * DISTINCT from the community impersonation cookie by construction:
 *  - different cookie NAME (`admin_impersonation` vs `rc_impersonate`),
 *  - different claim FIELDS (`adminId`/`targetUserId` vs `leaderId`/`creatorId`),
 *  - a dedicated JWT `aud` (audience) claim, verified on read — so a signed
 *    community token replayed under this cookie name (or vice versa) fails
 *    verification even though both are HS256 under the same secret.
 *
 * Edge-safe by construction: imports jose only (no Prisma, no next-auth), so
 * middleware may import the cookie NAME constant for presence checks.
 */
import { SignJWT, jwtVerify } from "jose";

/** httpOnly cookie carrying the signed admin act-as claim. */
export const ADMIN_IMPERSONATION_COOKIE = "admin_impersonation";

/** Session lifetime (seconds). Short — an admin support session, not a login. */
export const ADMIN_IMPERSONATION_MAX_AGE_SEC = 2 * 60 * 60; // 2h

/** JWT audience pinning this token to the admin act-as surface ONLY. */
const ADMIN_IMPERSONATION_AUDIENCE = "rippleugc:admin-impersonation";

/** Signed payload carried in the `admin_impersonation` httpOnly cookie. */
export interface AdminImpersonationClaim {
  /** AdminImpersonationSession audit-row id (server-side revocation handle). */
  sessionId: string;
  /** The REAL admin's user id — must equal the live NextAuth session user. */
  adminId: string;
  /** The account being acted as. */
  targetUserId: string;
}

function secretKey(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign the admin impersonation cookie)",
    );
  }
  return new TextEncoder().encode(secret);
}

/** Sign an admin act-as claim into a compact JWT for the cookie value. */
export async function signAdminImpersonationToken(
  claim: AdminImpersonationClaim,
): Promise<string> {
  return new SignJWT({
    sessionId: claim.sessionId,
    adminId: claim.adminId,
    targetUserId: claim.targetUserId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(ADMIN_IMPERSONATION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ADMIN_IMPERSONATION_MAX_AGE_SEC}s`)
    .sign(secretKey());
}

/**
 * Verify + decode an admin impersonation cookie value. Returns the claim on
 * success, or `null` if the token is absent, malformed, tampered, expired, or
 * minted for a different audience (e.g. a community "View as" token). Never
 * throws — callers treat `null` as "not impersonating".
 */
export async function verifyAdminImpersonationToken(
  token: string | undefined | null,
): Promise<AdminImpersonationClaim | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      audience: ADMIN_IMPERSONATION_AUDIENCE,
    });
    const { sessionId, adminId, targetUserId } = payload as Record<
      string,
      unknown
    >;
    if (
      typeof sessionId === "string" &&
      typeof adminId === "string" &&
      typeof targetUserId === "string"
    ) {
      return { sessionId, adminId, targetUserId };
    }
    return null;
  } catch {
    return null;
  }
}
