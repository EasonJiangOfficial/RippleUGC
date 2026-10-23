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
    // ⛔ THE TRANSACTION ALONE DOES NOT GIVE "ONE LIVE SESSION". Under READ
    // COMMITTED — Postgres's default, and Prisma's — two concurrent starts each
    // see only the PRE-EXISTING live set in their `updateMany` and NEITHER sees
    // the other's uncommitted insert, so all N inserts land live. An admin
    // double-clicking "Log in as" (or a client retrying a timed-out start) left
    // 3 live rows for one admin: the audit table then reports overlapping live
    // sessions, and Exit closes only the one whose id is in the cookie the
    // browser kept — the other cookies keep validating all four server-side
    // conjuncts until some LATER start happens to sweep them.
    //
    // There is no unique partial index on (adminId) WHERE endedAt IS NULL to
    // lean on (adding one is a migration this unit does not own), so serialize
    // the starts for one admin with a transaction-scoped advisory lock. It is
    // held to COMMIT and taken by every writer of this invariant, so the second
    // transaction's `updateMany` runs after the first has committed and sees
    // its row. `hashtext` keys the lock on the admin, so two DIFFERENT admins
    // starting at once never contend.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-impersonation-start'), hashtext(${adminId}))`;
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
 * Clear the act-as cookie AND close its audit row using the COOKIE ITSELF as
 * the authority, with no session and no admin wall in the way.
 *
 * ⛳ WHY A SECOND EXIT PATH EXISTS. `endAdminImpersonation` binds the row close
 * to the LIVE session user, which is correct for the admin panel's Exit button
 * — and unreachable for the one caller that needs it most. An admin DEMOTED
 * mid-session is 403'd by the coarse admin wall on every /api/admin/** route
 * including `impersonate/exit` (whose own docblock says it is exempt from
 * `requireAdmin` precisely so this cannot happen), so they were left holding a
 * signed act-as cookie for the rest of its 2h life with no way to drop it —
 * and the `AdminImpersonationSession` row stayed `endedAt: null` FOREVER, so
 * the panel's "who is acting as whom" was wrong from then on.
 *
 * SAFE WITHOUT A SESSION CHECK, because the only thing it can do is REVOKE.
 * The cookie is proof of possession of a signed claim, the row is closed only
 * when it is still live AND its `adminId` matches that claim, and closing it is
 * the documented server-side revocation ("every copy of the cookie stops
 * validating on the next request"). There is no state an attacker holding the
 * cookie could reach with this that they could not already reach by simply
 * discarding it — except that the audit trail now closes correctly.
 *
 * Returns the cookie-clearing directive, or `null` when no cookie was set.
 */
export async function clearAdminImpersonationByCookie(): Promise<{
  cookie: ResponseCookie;
} | null> {
  let raw: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    raw = store.get(ADMIN_IMPERSONATION_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  if (!raw) return null;

  const claim = await verifyAdminImpersonationToken(raw);
  if (claim) {
    // Best-effort: the browser must lose the cookie even if this write fails.
    await prisma.adminImpersonationSession
      .updateMany({
        where: { id: claim.sessionId, adminId: claim.adminId, endedAt: null },
        data: { endedAt: new Date() },
      })
      .catch((e) => {
        console.error(
          "[admin-impersonation] could not close audit row on cookie clear:",
          e instanceof Error ? e.message : e,
        );
      });
  }
  return { cookie: buildCookie("", 0) };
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
