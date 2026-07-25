/**
 * Signed-cookie helpers for the read-only "Student view" preview session.
 *
 * A FOURTH capability, distinct from the three that already exist — and net-new
 * rather than a reuse of any of them:
 *
 *  - leader "View as" (`rc_impersonate`) SWAPS the acting identity to a REAL
 *    member and shows that member's data. It deliberately refuses self-targeting
 *    ("Cannot view as yourself", app/api/community/impersonate/[creatorId]),
 *    so a founder cannot use it to see their OWN community as a student.
 *  - admin "Log in as" (`admin_impersonation`) is a full act-as for staff.
 *  - "Preview as a role" (`rc_preview_role`) CAPS an owner's teamRole down to a
 *    non-owner seat. It exposes no member data and never unlocks a member route.
 *
 * "Student view" is SELF-SCOPED: the acting identity NEVER changes. The cookie
 * only unlocks the member SHELL of a community the viewer already owns or
 * staffs, so every per-member surface (to-dos, weekly goals, progress log,
 * roadmap progress) resolves against the viewer's OWN user id and therefore
 * returns their OWN — empty — data. No other member's private data is ever
 * reachable through it. See lib/community/student-view.ts for the enforcement
 * chokepoint and the full invariant list.
 *
 * Edge-safe by construction: imports jose only (no Prisma, no next-auth), so
 * middleware / the mutation guard may import the cookie NAME + exit-path
 * constants for cheap presence checks without pulling Prisma into the Edge
 * bundle (the same reason lib/org/preview-role-cookie.ts is its own module).
 *
 * DISTINCT from the other three cookies by construction:
 *  - a different cookie NAME (`rc_student_view`),
 *  - different claim FIELDS (`communityId`/`viewerUserId`/`relation`),
 *  - a dedicated JWT `aud` (audience) claim, verified on read — so a View-as /
 *    admin / preview-role token replayed under this cookie name (or vice versa)
 *    fails verification even though all are HS256 under the same secret.
 */
import { SignJWT, jwtVerify } from "jose";

/** httpOnly cookie carrying the signed student-view claim. */
export const STUDENT_VIEW_COOKIE = "rc_student_view";

/** The exit handler — the one non-GET path allowed while the cookie is present. */
export const STUDENT_VIEW_EXIT_PATH = "/api/community/student-view/exit";

/** Session lifetime (seconds). Short — a look-see preview, not a login. */
export const STUDENT_VIEW_MAX_AGE_SEC = 30 * 60; // 30 min

/** JWT audience pinning this token to the student-view surface ONLY. */
const STUDENT_VIEW_AUDIENCE = "rippleugc:student-view";

/**
 * How the viewer is attached to the community they are previewing. Mirrors the
 * `relation` discriminator on GET /api/creator/programs, minus "MEMBER" — a
 * real member has no reason to preview (they ARE a student; the member routes
 * already admit them on their live BrandMembership).
 */
export type StudentViewRelation = "OWNER" | "STAFF";

/** Signed payload carried in the `rc_student_view` httpOnly cookie. */
export interface StudentViewClaim {
  /** CommunityStudentViewSession audit-row id (server-side revocation handle). */
  previewId: string;
  /** The community org (`User.id`) this preview is bound to — and ONLY this one. */
  communityId: string;
  /**
   * The viewer's OWN user id. Re-checked against the LIVE session on every read,
   * so a stolen/replayed cookie is inert in anyone else's browser. This is what
   * makes the preview SELF-scoped: it is never a session swap.
   */
  viewerUserId: string;
  /** The viewer's standing on that community when the preview started. */
  relation: StudentViewRelation;
}

const STUDENT_VIEW_RELATIONS: readonly StudentViewRelation[] = ["OWNER", "STAFF"];

/** True iff `value` is a previewable relation (never "MEMBER"). */
export function isStudentViewRelation(
  value: unknown,
): value is StudentViewRelation {
  return (
    typeof value === "string" &&
    (STUDENT_VIEW_RELATIONS as string[]).includes(value)
  );
}

function secretKey(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign the student-view cookie)",
    );
  }
  return new TextEncoder().encode(secret);
}

/** Sign a student-view claim into a compact JWT for the cookie value. */
export async function signStudentViewToken(
  claim: StudentViewClaim,
): Promise<string> {
  return new SignJWT({
    previewId: claim.previewId,
    communityId: claim.communityId,
    viewerUserId: claim.viewerUserId,
    relation: claim.relation,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(STUDENT_VIEW_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${STUDENT_VIEW_MAX_AGE_SEC}s`)
    .sign(secretKey());
}

/**
 * Verify + decode a student-view cookie value. Returns the claim on success, or
 * `null` if the token is absent, malformed, tampered, expired, or minted for a
 * different audience (e.g. a View-as / admin / preview-role token). Never throws
 * — callers treat `null` as "not previewing".
 */
export async function verifyStudentViewToken(
  token: string | undefined | null,
): Promise<StudentViewClaim | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      audience: STUDENT_VIEW_AUDIENCE,
    });
    const { previewId, communityId, viewerUserId, relation } =
      payload as Record<string, unknown>;
    if (
      typeof previewId === "string" &&
      typeof communityId === "string" &&
      typeof viewerUserId === "string" &&
      isStudentViewRelation(relation)
    ) {
      return { previewId, communityId, viewerUserId, relation };
    }
    return null;
  } catch {
    return null;
  }
}
