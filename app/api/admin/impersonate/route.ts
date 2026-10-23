/**
 * POST /api/admin/impersonate { userId, reason? } — start an admin "Log in as"
 * (full act-as) session.
 *
 * Authorization & guards:
 *  1. Caller must be a FULL admin via a bare `requireAdmin()` — see the guard.
 *     admin route uses (middleware additionally gates /api/admin/* on the
 *     token's adminRole). requireAdmin never swaps, so this always sees the
 *     REAL admin.
 *  2. No NESTING: a live admin act-as session blocks starting another one
 *     (`guardAdminImpersonation`), and a live community "View as" session
 *     blocks this too (the middleware non-GET block rejects it at the edge;
 *     the cookie check here is in-process defense in depth for completeness).
 *  3. Unknown target → 404; self-target → 400; ADMIN target → 403 (foot-gun
 *     guard) — all enforced inside `startAdminImpersonation`.
 *
 * On success: an AdminImpersonationSession audit row is created (the
 * server-side source of truth — closing it revokes the session), a signed
 * httpOnly `admin_impersonation` cookie is set, and the response carries the
 * target's natural home (`redirect`) so the admin lands on the right surface
 * (creator → /dashboard, brand → /brand/dashboard, community →
 * /community/dashboard).
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import {
  guardAdminImpersonation,
  startAdminImpersonation,
} from "@/lib/admin/impersonation";
import {
  IMPERSONATION_COOKIE,
  verifyImpersonationToken,
} from "@/lib/community/cookie";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  userId: z.string().min(1, "userId is required"),
  reason: z.string().max(500).optional(),
});

export async function POST(req: NextRequest) {
  /**
   * ⚠️ BARE `requireAdmin()` — FULL ADMIN ONLY, and that is a FIX, not a
   * tightening for its own sake. This used to ask for `manage.impersonate`,
   * which admitted a scoped admin and then wrote a real
   * AdminImpersonationSession row and a signed cookie — while every consumer
   * of that cookie re-checks the ACTOR's database `adminRole === "ADMIN"`, so
   * the act-as swap never actually happened. The grant minted audit rows and
   * nothing else: fail-closed, but a lie on the grant screen. The grant string
   * is retired (RETIRED_ADMIN_GRANTS in lib/admin/surfaces.ts) rather than
   * wired up, because impersonation is the highest-blast-radius action in the
   * panel and full-admin-only is the right default for it.
   */
  const { userId: adminId, error } = await requireAdmin();
  if (error) return error;

  // No nesting (admin-in-admin): a live act-as session must be exited first.
  const nested = await guardAdminImpersonation();
  if (nested) return nested;

  // No nesting (community "View as" → admin act-as): block only when the
  // View-as claim is actually LIVE — signature valid, bound to this login,
  // audit row unrevoked. A leftover rc_impersonate cookie from an exited or
  // expired session must NOT lock the admin out of act-as until it ages out
  // (mere presence used to 403 here). Middleware still rejects every non-GET
  // while a LIVE rc_impersonate validates, so the invariant holds.
  const rawViewAs = req.cookies.get(IMPERSONATION_COOKIE)?.value;
  let staleViewAsCookie = false;
  if (rawViewAs) {
    // Liveness check on the claim's OWN audit row — deliberately NOT
    // validateImpersonationClaimForSession, whose first argument is the
    // controlled ORG id (claim.leaderId): for a platform admin who is also a
    // team manager the leaderId differs from the session user id and a live
    // View-as would slip through. Any LIVE View-as in this browser blocks
    // act-as, whoever's org it binds to.
    const viewAsClaim = await verifyImpersonationToken(rawViewAs);
    const liveRow = viewAsClaim
      ? await prisma.impersonationSession.findUnique({
          where: { id: viewAsClaim.sessionId },
          select: { endedAt: true },
        })
      : null;
    if (liveRow && liveRow.endedAt === null) {
      return NextResponse.json(
        { error: "Exit the current View-as session before logging in as another account" },
        { status: 403 },
      );
    }
    staleViewAsCookie = true;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body" },
      { status: 400 },
    );
  }

  const result = await startAdminImpersonation(
    adminId!,
    parsed.data.userId,
    parsed.data.reason ?? null,
  );
  if (result.error) return result.error;

  const res = NextResponse.json({
    ok: true,
    redirect: result.redirect,
    target: result.target,
  });
  res.cookies.set(result.cookie);
  // Clear a stale View-as cookie as act-as starts — the two sessions never
  // coexist, and a leftover rc_impersonate would trip the Edge middleware's
  // presence-based mutation block for the whole act-as session.
  if (staleViewAsCookie) {
    res.cookies.set(IMPERSONATION_COOKIE, "", { maxAge: 0, path: "/" });
  }
  return res;
}
