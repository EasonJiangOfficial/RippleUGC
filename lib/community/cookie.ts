/**
 * Signed-cookie helpers for the read-only "View as" impersonation session.
 *
 * The cookie payload is a JWT (HS256) signed with NEXTAUTH_SECRET — we reuse
 * the existing auth secret rather than introduce a new one. `jose` is already a
 * NextAuth dependency in this repo, so no new package is added.
 *
 * The cookie is httpOnly + SameSite=Lax + Secure (prod) so it cannot be read by
 * client JS; the read-only banner reads server state instead. See
 * docs/plans/community-feature.md.
 */
import { SignJWT, jwtVerify } from "jose";
import type { ImpersonationClaim } from "@/lib/community/types";

/** httpOnly cookie carrying the signed impersonation claim. */
export const IMPERSONATION_COOKIE = "rc_impersonate";

/** Session lifetime (seconds). Short — a "View as" tour, not a login. */
export const IMPERSONATION_MAX_AGE_SEC = 2 * 60 * 60; // 2h

function secretKey(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not set (needed to sign impersonation cookie)");
  }
  return new TextEncoder().encode(secret);
}

/** Sign an impersonation claim into a compact JWT for the cookie value. */
export async function signImpersonationToken(
  claim: ImpersonationClaim,
): Promise<string> {
  return new SignJWT({
    sessionId: claim.sessionId,
    leaderId: claim.leaderId,
    creatorId: claim.creatorId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${IMPERSONATION_MAX_AGE_SEC}s`)
    .sign(secretKey());
}

/**
 * Verify + decode an impersonation cookie value. Returns the claim on success,
 * or `null` if the token is absent, malformed, tampered, or expired. Never
 * throws — callers treat `null` as "not impersonating".
 */
export async function verifyImpersonationToken(
  token: string | undefined | null,
): Promise<ImpersonationClaim | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const { sessionId, leaderId, creatorId } = payload as Record<string, unknown>;
    if (
      typeof sessionId === "string" &&
      typeof leaderId === "string" &&
      typeof creatorId === "string"
    ) {
      return { sessionId, leaderId, creatorId };
    }
    return null;
  } catch {
    return null;
  }
}
