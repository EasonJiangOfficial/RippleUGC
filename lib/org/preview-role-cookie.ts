/**
 * Signed-cookie helpers for the read-only "Preview as a team-member role"
 * session.
 *
 * A THIRD, lighter capability distinct from the leader View-as (`rc_impersonate`)
 * and the admin Log-in-as (`admin_impersonation`): an org OWNER previews the
 * permission surface of a non-owner seat (MANAGER/CSM/VA/EDITOR). It exposes NO
 * member data — it only CAPS the owner's effective `teamRole` down to a
 * non-owner seat, so every owner-only gate begins 403-ing exactly as it would
 * for a real Manager.
 *
 * Edge-safe by construction: imports jose only (no Prisma, no next-auth), so
 * middleware / the mutation-guard may import the cookie NAME + exit-path
 * constants for cheap presence checks without pulling Prisma into the Edge
 * bundle (the exact reason lib/community/mutation-guard.ts is its own module).
 *
 * DISTINCT from the two impersonation cookies by construction:
 *  - a different cookie NAME (`rc_preview_role`),
 *  - different claim FIELDS (`role`/`orgId`/`orgKind`/`targetUserId`),
 *  - a dedicated JWT `aud` (audience) claim, verified on read — so a signed
 *    View-as / admin token replayed under this cookie name (or vice versa)
 *    fails verification even though all are HS256 under the same secret.
 */
import { SignJWT, jwtVerify } from "jose";

/** httpOnly cookie carrying the signed preview-role claim. */
export const PREVIEW_ROLE_COOKIE = "rc_preview_role";

/** The exit handler — the one non-GET path allowed while the cookie is present. */
export const PREVIEW_ROLE_EXIT_PATH = "/api/org/preview-role/exit";

/** Session lifetime (seconds). Short — a look-see preview, not a login. */
export const PREVIEW_ROLE_MAX_AGE_SEC = 30 * 60; // 30 min

/** JWT audience pinning this token to the preview-role surface ONLY. */
const PREVIEW_ROLE_AUDIENCE = "rippleugc:preview-role";

/** Non-owner seat roles a preview may target. OWNER is never previewable. */
export type PreviewRole = "MANAGER" | "HEAD_EDITOR" | "EDITOR" | "VA";

/** Org sub-type the preview is bound to (matches the /api/org/* orgKind param). */
export type PreviewOrgKind = "brand" | "community";

/** Signed payload carried in the `rc_preview_role` httpOnly cookie. */
export interface PreviewRoleClaim {
  /** PreviewRoleSession audit-row id (server-side revocation handle). */
  previewId: string;
  /** The org the preview is bound to (the brand/community `User.id`). */
  orgId: string;
  /** The org sub-type — the cap only applies when it matches the resolved kind. */
  orgKind: PreviewOrgKind;
  /** The seat's display role (drives the banner label + non-owner validation). */
  role: PreviewRole;
  /** The live BrandTeamMember seat the preview was started from (banner name +
   *  a live-seat re-check on reads). Never used to widen a read — this is not a
   *  session swap; it only caps the owner's own teamRole. */
  targetUserId: string;
}

const PREVIEW_ROLES: readonly PreviewRole[] = [
  "MANAGER",
  "HEAD_EDITOR",
  "EDITOR",
  "VA",
];

/** True iff `value` is a non-owner previewable seat role. */
export function isPreviewRole(value: unknown): value is PreviewRole {
  return typeof value === "string" && (PREVIEW_ROLES as string[]).includes(value);
}

function secretKey(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign the preview-role cookie)",
    );
  }
  return new TextEncoder().encode(secret);
}

/** Sign a preview-role claim into a compact JWT for the cookie value. */
export async function signPreviewRoleToken(
  claim: PreviewRoleClaim,
): Promise<string> {
  return new SignJWT({
    previewId: claim.previewId,
    orgId: claim.orgId,
    orgKind: claim.orgKind,
    role: claim.role,
    targetUserId: claim.targetUserId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(PREVIEW_ROLE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${PREVIEW_ROLE_MAX_AGE_SEC}s`)
    .sign(secretKey());
}

/**
 * Verify + decode a preview-role cookie value. Returns the claim on success, or
 * `null` if the token is absent, malformed, tampered, expired, or minted for a
 * different audience (e.g. a View-as / admin token). Never throws — callers
 * treat `null` as "not previewing".
 */
export async function verifyPreviewRoleToken(
  token: string | undefined | null,
): Promise<PreviewRoleClaim | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      audience: PREVIEW_ROLE_AUDIENCE,
    });
    const { previewId, orgId, orgKind, role, targetUserId } = payload as Record<
      string,
      unknown
    >;
    if (
      typeof previewId === "string" &&
      typeof orgId === "string" &&
      (orgKind === "brand" || orgKind === "community") &&
      isPreviewRole(role) &&
      typeof targetUserId === "string"
    ) {
      return { previewId, orgId, orgKind, role, targetUserId };
    }
    return null;
  } catch {
    return null;
  }
}
