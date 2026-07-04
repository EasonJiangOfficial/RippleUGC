/**
 * Admin "Log in as" — FULL act-as impersonation for platform admins.
 *
 * An admin picks any non-admin account from the admin panel and experiences
 * the app exactly as that user (creator nav, brand dashboard, community view —
 * whatever the target's role/orgType renders), INCLUDING mutations, with a
 * small guardrail list and a full audit trail.
 *
 * SECURITY MODEL — mirrors the community "View as" trust model
 * (lib/community/impersonation.ts) but is a fully DISTINCT system (different
 * cookie, different validator, different middleware semantics):
 *  - The cookie is signed (jose / NEXTAUTH_SECRET, dedicated `aud`) so it
 *    cannot be forged, and a community token cannot be replayed here.
 *  - The claim's `adminId` MUST equal the LIVE NextAuth session's user id —
 *    a stolen cookie cannot act under someone else's login.
 *  - The admin's ADMIN status is re-verified from the DATABASE on every
 *    validation — a stale JWT that still says "ADMIN" after a demotion can't
 *    keep the act-as session alive.
 *  - The AdminImpersonationSession audit row must be LIVE (endedAt null) —
 *    server-side revocation: closing the row kills every copy of the cookie.
 *  - No nesting (an act-as session cannot start another impersonation of
 *    either kind) and no admin-targets-admin (foot-gun guard).
 *  - Guardrailed mutations (credential/billing/deletion) are rejected 403
 *    while a live act-as session exists — see guardAdminImpersonation below.
 *
 * The effective-user SWAP lives in lib/admin/effective-user.ts (one shared
 * chokepoint consumed by the central session guards). The ADMIN guard
 * (lib/admin-auth.ts) never swaps — admin routes always act as the real admin
 * so the admin panel + exit route keep working mid-impersonation.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import type { ResponseCookie } from "next/dist/compiled/@edge-runtime/cookies";
import { prisma } from "@/lib/prisma";
import { authOptions, loadTeamMembershipClaims } from "@/lib/auth";
import {
  resolveAccountHomePath,
  type AccountHomeUser,
} from "@/lib/account-home";
import {
  ADMIN_IMPERSONATION_COOKIE,
  ADMIN_IMPERSONATION_MAX_AGE_SEC,
  signAdminImpersonationToken,
  verifyAdminImpersonationToken,
  type AdminImpersonationClaim,
} from "@/lib/admin/impersonation-cookie";

export type { AdminImpersonationClaim } from "@/lib/admin/impersonation-cookie";
export { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

function buildCookie(value: string, maxAge: number): ResponseCookie {
  return {
    name: ADMIN_IMPERSONATION_COOKIE,
    value,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

/**
 * Read + signature-verify the admin act-as claim from the request's cookies.
 * Returns `null` when absent/invalid, or when there is no request scope (unit
 * tests, non-request server code) — in that case there is no impersonation.
 * SIGNATURE ONLY — callers must still run
 * `validateAdminImpersonationClaimForSession` before trusting the claim.
 */
export async function readAdminImpersonationClaim(): Promise<AdminImpersonationClaim | null> {
  let raw: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    raw = store.get(ADMIN_IMPERSONATION_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  return verifyAdminImpersonationToken(raw);
}

/**
 * Validate a signature-verified claim against the LIVE session and current
 * database authority. Returns the claim only when the request may safely act
 * as the target; otherwise null and callers serve the real user.
 *
 * Valid ⇔ ALL of:
 *  1. `sessionUserId` (the live NextAuth session user) === claim.adminId —
 *     a stolen cookie cannot act under another login.
 *  2. That user is STILL an admin per the DATABASE (adminRole === "ADMIN") —
 *     a stale JWT can't lie about admin status.
 *  3. The audit row exists, is LIVE (endedAt null), and matches the claim's
 *     adminId/targetUserId — server-side revocation defeats stolen/stale
 *     cookies the moment the row is closed.
 *  4. The TARGET is still a non-admin — a target promoted to ADMIN mid-
 *     session kills the claim everywhere at once (the swap already refused
 *     to act as an admin; without this rule the mutation guard kept 403ing
 *     while requests ran as the real admin — a stuck half-state).
 *
 * Mirrors `validateImpersonationClaimForSession` in the community system.
 */
export async function validateAdminImpersonationClaimForSession(
  sessionUserId: string | null,
  claim: AdminImpersonationClaim | null,
): Promise<AdminImpersonationClaim | null> {
  if (!sessionUserId || !claim || claim.adminId !== sessionUserId) {
    return null;
  }

  const [admin, target, row] = await Promise.all([
    prisma.user.findUnique({
      where: { id: claim.adminId },
      select: { adminRole: true },
    }),
    prisma.user.findUnique({
      where: { id: claim.targetUserId },
      select: { adminRole: true },
    }),
    prisma.adminImpersonationSession.findUnique({
      where: { id: claim.sessionId },
      select: { endedAt: true, adminId: true, targetUserId: true },
    }),
  ]);

  const valid =
    admin !== null &&
    admin.adminRole === "ADMIN" &&
    target !== null &&
    target.adminRole !== "ADMIN" &&
    row !== null &&
    row.endedAt === null &&
    row.adminId === claim.adminId &&
    row.targetUserId === claim.targetUserId;

  return valid ? claim : null;
}

/** Where a freshly started act-as session should land, by target shape. */
export function targetHomePath(target: AccountHomeUser): string {
  return resolveAccountHomePath(target);
}

/**
 * Start an admin act-as session.
 *
 * SECURITY: the CALLER must have already proven the live session is an admin
 * via `requireAdmin()` (the exact guard every admin route uses) and passed
 * that REAL admin id here. This function enforces the remaining gates:
 * target exists (404), target is not the admin themself (400), target is not
 * another ADMIN (403 foot-gun guard). Inserts the audit row and returns a
 * signed cookie directive + the target's natural home path.
 */
export async function startAdminImpersonation(
  adminId: string,
  targetUserId: string,
  reason?: string | null,
): Promise<
  | {
      claim: AdminImpersonationClaim;
      cookie: ResponseCookie;
      redirect: string;
      target: { id: string; name: string | null; email: string };
      error: null;
    }
  | {
      claim: null;
      cookie: null;
      redirect: null;
      target: null;
      error: NextResponse;
    }
> {
  const fail = (error: NextResponse) => ({
    claim: null as null,
    cookie: null as null,
    redirect: null as null,
    target: null as null,
    error,
  });

  const target = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      orgType: true,
      adminRole: true,
      isCoachingAccount: true,
    },
  });

  if (!target) {
    return fail(
      NextResponse.json({ error: "User not found" }, { status: 404 }),
    );
  }
  if (target.id === adminId) {
    return fail(
      NextResponse.json(
        { error: "You are already logged in as this account" },
        { status: 400 },
      ),
    );
  }
  // Foot-gun guard: one admin must never act as another admin account.
  if (target.adminRole === "ADMIN") {
    return fail(
      NextResponse.json(
        { error: "Cannot impersonate another admin" },
        { status: 403 },
      ),
    );
  }

  const teamMemberships =
    target.role === "BRAND"
      ? undefined
      : await loadTeamMembershipClaims(target.id);

  // ONE live session per admin: end any earlier live rows first. Without
  // this, replacing/clearing the cookie orphans the previous row — still
  // "live" in the audit table, revocable only via the old JWT until it
  // expires. Starting a new session supersedes any prior one, so the old
  // row is stamped ended in the same transaction that opens the new one.
  const row = await prisma.$transaction(async (tx) => {
    await tx.adminImpersonationSession.updateMany({
      where: { adminId, endedAt: null },
      data: { endedAt: new Date() },
    });
    return tx.adminImpersonationSession.create({
      data: { adminId, targetUserId, reason: reason ?? null },
      select: { id: true },
    });
  });

  const claim: AdminImpersonationClaim = {
    sessionId: row.id,
    adminId,
    targetUserId,
  };
  const token = await signAdminImpersonationToken(claim);

  return {
    claim,
    cookie: buildCookie(token, ADMIN_IMPERSONATION_MAX_AGE_SEC),
    redirect: targetHomePath({
      role: target.role,
      orgType: target.orgType,
      isCoachingAccount: target.isCoachingAccount,
      teamMemberships,
    }),
    target: { id: target.id, name: target.name, email: target.email },
    error: null,
  };
}

/**
 * End the current admin act-as session for the given LIVE session user.
 *
 * Closes the live audit row (sets `endedAt` — the server-side revocation that
 * invalidates every copy of the cookie) and returns a cookie-clearing
 * directive. The row close is bound to `sessionUserId` so only the admin who
 * owns the session can stamp it. Returns `null` when no cookie was present.
 */
export async function endAdminImpersonation(
  sessionUserId: string,
): Promise<{ cookie: ResponseCookie } | null> {
  let raw: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    raw = store.get(ADMIN_IMPERSONATION_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  const claim = await verifyAdminImpersonationToken(raw);

  // Always clear the cookie once we know one was set, so a stale/invalid
  // cookie still gets removed from the browser.
  const clearCookie = buildCookie("", 0);

  if (!claim) {
    return raw ? { cookie: clearCookie } : null;
  }

  // Close the audit row if it is still live and belongs to this admin.
  await prisma.adminImpersonationSession.updateMany({
    where: { id: claim.sessionId, adminId: sessionUserId, endedAt: null },
    data: { endedAt: new Date() },
  });

  return { cookie: clearCookie };
}

/**
 * GUARDRAIL — hard server-side block for sensitive mutations while a LIVE
 * act-as session is in effect. Returns a 403 NextResponse to short-circuit
 * the route, or `null` when the action may proceed (no claim / invalid /
 * revoked claim — i.e. the caller is acting as themself).
 *
 * Applied to: change password, account deletion (user + brand), Stripe
 * billing mutations (checkout / portal / trial-decision downgrade), and
 * starting ANOTHER impersonation of either kind (no nesting). Everything
 * else is allowed — this is full act-as.
 *
 * Runs the FULL validation (signature + live-session binding + DB admin
 * re-check + live audit row), not just cookie presence, so a stale cookie on
 * a normal user's browser can never lock them out of these actions.
 */
export async function guardAdminImpersonation(): Promise<NextResponse | null> {
  const claim = await readAdminImpersonationClaim();
  if (!claim) return null;

  // Resolve the REAL session user directly — requireSession would swap to the
  // target (the whole point of the act-as chokepoint), but the claim binds to
  // the real admin's login.
  const session = await getServerSession(authOptions);
  const sessionUserId =
    (session?.user as { id?: string } | undefined)?.id ?? null;

  const valid = await validateAdminImpersonationClaimForSession(
    sessionUserId,
    claim,
  );
  if (!valid) return null;

  return NextResponse.json(
    {
      error:
        "This action is disabled while logged in as another user (admin impersonation). Exit the session first.",
    },
    { status: 403 },
  );
}
