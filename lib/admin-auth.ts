import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
import {
  type AdminGrant,
  type AdminCapability,
  isAdminGrant,
  isAdminCapability,
  LEGACY_CAPABILITY_ALIASES,
  sanitizeGrants,
} from "@/lib/admin/surfaces";

/**
 * The admin gate. THREE shapes, and the difference is the whole security model:
 *
 *   requireAdmin()              — FULL admin only. `adminRole === "ADMIN"`.
 *                                 Byte-for-byte the behaviour this had before
 *                                 scoped admins existed, so every route that
 *                                 does not opt in stays full-admin-only.
 *   requireAdmin(GRANT)         — a full admin, OR a SCOPED admin holding that
 *                                 grant (lib/admin/surfaces.ts).
 *   requireAdminAny([A, B])     — a full admin, OR a scoped admin holding ANY
 *                                 of them. For the handful of routes that are
 *                                 read by two different tabs.
 *
 * ⚠️ `requireAdmin`'s parameter MUST NEVER GAIN A DEFAULT. ~130 call sites rely
 * on "no argument means full admin only"; a default would silently widen every
 * one of them at once. Two tests assert the database is not even QUERIED on
 * that path, which is the tripwire.
 *
 * ═══ FAILS CLOSED ══════════════════════════════════════════════════════════
 * · An unknown grant string is denied — it is a grant nobody can hold.
 * · A scoped admin reaching a route that never opted in is denied.
 * · A database error on the scoped lookup is denied. The new power is the
 *   SCOPED admin's; refusing it on a bad read costs a partner one retry,
 *   whereas granting it on a bad read is an escalation.
 *
 * ═══ WHY THE SCOPED PATH RE-READS THE DATABASE ═════════════════════════════
 * `adminRole` is trusted from the JWT because it always has been. Grants are
 * NOT: revoking a partner has to bite immediately, not whenever their token
 * next refreshes. The token carries the list only so `middleware.ts` (edge, no
 * Prisma) can decide whether to let the request reach a surface at all — the
 * route's own answer comes from the row. Full admins never take this path, so
 * they pay no extra query.
 *
 * The Prisma import is DYNAMIC for the same reason: the full-admin path (every
 * caller that existed before this change) must not gain a module dependency.
 */
async function requireAdminGrants(grants: readonly AdminGrant[]): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const user = session.user as { id: string; adminRole?: string };

  if (user.adminRole === "ADMIN") {
    return { userId: user.id, error: null };
  }

  // The 403 names what would have been enough, so an owner can grant ONE
  // string instead of widening a whole surface to unblock somebody.
  const forbidden = {
    userId: null,
    error: NextResponse.json(
      { error: "Forbidden", need: grants },
      { status: 403 },
    ),
  };

  // No grant asked for ⇒ full-admin-only route ⇒ a plain 403, exactly as
  // before, WITHOUT touching the database. An unrecognised grant is denied for
  // the same reason: nobody can hold it.
  const wanted = grants.filter(isAdminGrant);
  if (wanted.length === 0) return forbidden;

  try {
    const { prisma } = await import("@/lib/prisma");
    const row = await prisma.user.findUnique({
      where: { id: user.id },
      select: { adminRole: true, adminCapabilities: true },
    });
    if (!row) return forbidden;
    // A stale JWT that says USER on a row that says ADMIN is still a full admin.
    if (row.adminRole === "ADMIN") return { userId: user.id, error: null };
    const held = sanitizeGrants(row.adminCapabilities);
    if (wanted.some((g) => held.includes(g))) {
      return { userId: user.id, error: null };
    }
    return forbidden;
  } catch (err) {
    console.error(
      "[admin-auth] scoped grant lookup failed, denying:",
      err instanceof Error ? err.message : "unknown error",
    );
    return forbidden;
  }
}

/**
 * NO DEFAULT PARAMETER, NOW OR EVER. Omitting the argument means FULL ADMIN
 * ONLY and performs zero database queries.
 *
 * A LEGACY capability string (`PARTNER_CALLS`, …) is still accepted and is
 * expanded to the grants it aliases, so an un-converted call site keeps
 * meaning exactly what it meant before the surface registry existed.
 */
export async function requireAdmin(
  grant?: AdminGrant | AdminCapability,
): Promise<{ userId: string | null; error: NextResponse | null }> {
  if (grant === undefined) return requireAdminGrants([]);
  if (isAdminCapability(grant)) {
    return requireAdminGrants(LEGACY_CAPABILITY_ALIASES[grant]);
  }
  return requireAdminGrants([grant as AdminGrant]);
}

/**
 * Any-of. For the four routes that are read by two different tabs
 * (`/api/admin/campaigns`, `/api/admin/niches`, `/api/admin/brand-billing`,
 * `/api/admin/settings`) — gating them on one grant would make the other tab
 * unusable for the admin who legitimately holds it.
 */
export async function requireAdminAny(grants: readonly AdminGrant[]): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requireAdminGrants(grants);
}

/**
 * For SERVER PAGE guards (a layout.tsx), where the answer is a redirect and
 * not a NextResponse. True for a full admin or a holder of `grant`.
 */
export async function hasAdminGrant(grant: AdminGrant): Promise<boolean> {
  const { error } = await requireAdmin(grant);
  return error === null;
}

/**
 * Backward-compatible helper — returns true only when the session user is a
 * FULL admin. Deliberately takes no grant: every caller of this predates
 * scoped admins and must keep meaning "full admin".
 */
export async function isAdminAuthenticated(): Promise<boolean> {
  const { error } = await requireAdmin();
  return error === null;
}

/**
 * The grants the CALLER effectively holds, in ONE query.
 *
 * Returns `null` for a FULL admin — meaning "every grant, implicitly" — so a
 * caller must handle that case explicitly rather than accidentally treating an
 * empty list as unrestricted. Returns `[]` for anyone else who holds nothing.
 *
 * Only for handlers that must make several permission decisions on ONE request
 * (the Settings whole-form save is the only one today: it PATCHes ~26 fields
 * at once and each has its own grant). Ordinary routes use `requireAdmin`.
 */
export async function callerAdminGrants(): Promise<AdminGrant[] | null> {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; adminRole?: string } | undefined;
  if (!user?.id) return [];
  if (user.adminRole === "ADMIN") return null;
  try {
    const { prisma } = await import("@/lib/prisma");
    const row = await prisma.user.findUnique({
      where: { id: user.id },
      select: { adminRole: true, adminCapabilities: true },
    });
    if (!row) return [];
    if (row.adminRole === "ADMIN") return null;
    return sanitizeGrants(row.adminCapabilities);
  } catch (err) {
    // FAILS CLOSED: an unreadable row holds nothing.
    console.error(
      "[admin-auth] caller grant lookup failed, treating as no grants:",
      err instanceof Error ? err.message : "unknown error",
    );
    return [];
  }
}
