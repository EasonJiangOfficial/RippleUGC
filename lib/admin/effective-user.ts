/**
 * THE effective-user swap chokepoint for admin "Log in as" (full act-as).
 *
 * Implemented ONCE here and consumed by the central session guards —
 * `lib/session.ts requireSession`, `lib/brand-auth.ts requireOrgSession`
 * (which `requireBrandSession` / `requireCommunityLeader` delegate to), and
 * `lib/plan.ts redirectIfMissingAccess` — so creator routes, brand routes,
 * community routes and plan gates all behave as the TARGET user while a valid
 * admin act-as claim is live. No per-route copy-paste.
 *
 * The ADMIN guard (lib/admin-auth.ts requireAdmin) must NEVER call this:
 * admin routes always act as the REAL admin, which is what keeps the admin
 * panel and the exit route usable mid-impersonation.
 *
 * Trust model (see lib/admin/impersonation.ts): the swap happens ONLY when
 *  1. the `admin_impersonation` cookie verifies (signature + audience),
 *  2. the claim's adminId === the LIVE session's user id,
 *  3. that user is still an ADMIN per the DATABASE (stale JWT can't lie),
 *  4. the AdminImpersonationSession audit row is LIVE (endedAt null) —
 *     server-side revocation: once the row is stamped, the very next request
 *     silently falls back to the real admin session.
 * Anything short of all four → the original session is returned UNTOUCHED
 * (same reference — byte-identical behavior when no claim exists).
 */
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { loadTeamMembershipClaims } from "@/lib/auth";
import {
  readAdminImpersonationClaim,
  validateAdminImpersonationClaimForSession,
} from "@/lib/admin/impersonation";

/** The session-user fields the app's guards and routes actually consult. */
interface SessionUserShape {
  id?: string;
  role?: string;
  adminRole?: string;
  orgType?: string;
  onboardingCompleted?: boolean;
  isCoachingAccount?: boolean;
  teamMemberships?: unknown[];
  name?: string | null;
  email?: string | null;
  image?: string | null;
  /**
   * ⛳ DECLARED HERE SO THE SWAP CANNOT SILENTLY MISS THEM AGAIN.
   *
   * `lib/auth.ts` puts both of these on `session.user`, but neither was in this
   * interface — so the spread below carried the REAL ADMIN's grant array and
   * dual-account flag straight into the acted-as identity, under `adminRole:
   * "USER"`, and TypeScript could not see the omission. No server route reads
   * either field off a swapped session today, which is the only reason this was
   * not already a live privilege leak; the next one to do so would inherit it.
   */
  adminCapabilities?: unknown[];
  isCreatorEnabled?: boolean;
}

export interface EffectiveSessionResult {
  /** The session to serve: the original, or a NEW swapped copy (never mutated). */
  session: Session;
  /** The effective user id (target while acting, else the real user). */
  userId: string | null;
  /** True when a live admin act-as swap was applied. */
  actingAsTarget: boolean;
  /** The REAL admin's user id while acting, else null. */
  realAdminId: string | null;
}

function passthrough(session: Session): EffectiveSessionResult {
  return {
    session,
    userId: (session.user as SessionUserShape | undefined)?.id ?? null,
    actingAsTarget: false,
    realAdminId: null,
  };
}

/**
 * Resolve the effective session for a request: the TARGET user's identity
 * when a fully validated admin act-as claim is live, else the original
 * session unchanged.
 *
 * Immutable: the swapped result is a brand-new object — the caller's session
 * is never mutated (some callers hold it across the call).
 */
export async function resolveEffectiveSession(
  session: Session,
): Promise<EffectiveSessionResult> {
  const realUser = session.user as SessionUserShape | undefined;
  const realUserId = realUser?.id ?? null;
  if (!realUserId) return passthrough(session);

  // Cheap exit: no (valid-signature) cookie → no DB work, original session.
  const claim = await readAdminImpersonationClaim();
  if (!claim) return passthrough(session);

  const valid = await validateAdminImpersonationClaimForSession(
    realUserId,
    claim,
  );
  if (!valid) return passthrough(session);

  const target = await prisma.user.findUnique({
    where: { id: valid.targetUserId },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      role: true,
      orgType: true,
      adminRole: true,
      onboardingCompleted: true,
      isCoachingAccount: true,
      isCreatorEnabled: true,
    },
  });
  // Target deleted mid-session, or (belt-and-braces) promoted to admin since
  // the session started → fall back to the real admin silently.
  if (!target || target.adminRole === "ADMIN") return passthrough(session);

  // Build the swapped session as a NEW object (immutability — the original
  // session object is returned untouched on every other path and must not be
  // polluted by the swap).
  // Load the TARGET's org-staff memberships (EDITOR / VA / MANAGER …).
  // The admin's JWT claims must never leak through — but the target's must,
  // or client routing treats every staff account as a plain creator.
  const targetTeamMemberships =
    target.role === "BRAND"
      ? undefined
      : await loadTeamMembershipClaims(target.id);

  const swappedUser: SessionUserShape = {
    ...(realUser as SessionUserShape),
    id: target.id,
    name: target.name,
    email: target.email,
    image: target.image,
    role: target.role,
    orgType: target.orgType,
    onboardingCompleted: target.onboardingCompleted,
    isCoachingAccount: target.isCoachingAccount,
    // The target is never an admin (start + validation both enforce it) and
    // the admin's own privileges must not leak into the acted-as identity.
    adminRole: "USER",
    // ⛔ THE OTHER TWO HALVES OF THAT SENTENCE, which the code did not honour.
    // `adminCapabilities` is the admin's fine-grained grant array and
    // `isCreatorEnabled` their dual-account flag; both rode through the spread
    // untouched because neither was in the override list (nor, until now, in
    // `SessionUserShape`). An acted-as identity holds NO admin grants — an
    // empty array, never the target's own (a non-admin has none) and never the
    // admin's.
    adminCapabilities: [],
    isCreatorEnabled: target.isCreatorEnabled,
    teamMemberships: targetTeamMemberships ?? [],
  };

  const swapped: Session = {
    ...session,
    user: swappedUser as Session["user"],
  };

  return {
    session: swapped,
    userId: target.id,
    actingAsTarget: true,
    realAdminId: realUserId,
  };
}
