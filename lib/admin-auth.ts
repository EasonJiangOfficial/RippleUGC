import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
import {
  type AdminCapability,
  isAdminCapability,
  sanitizeCapabilities,
} from "@/lib/admin/capabilities";

/**
 * The admin gate. TWO shapes, and the difference is the whole security model:
 *
 *   requireAdmin()            — FULL admin only. `adminRole === "ADMIN"`.
 *                               Byte-for-byte the behaviour this had before
 *                               capabilities existed, so every route that does
 *                               not opt in stays full-admin-only.
 *   requireAdmin(CAPABILITY)  — a full admin, OR a SCOPED admin holding that
 *                               capability (lib/admin/capabilities.ts).
 *
 * ═══ FAILS CLOSED ══════════════════════════════════════════════════════════
 * · An unknown capability string is denied — it is a capability nobody holds.
 * · A scoped admin reaching a route that never opted in is denied, because
 *   `requireAdmin()` with no argument only ever looks at `adminRole`.
 * · A database error on the scoped lookup is denied. The new power is the
 *   SCOPED admin's; refusing it on a bad read costs a partner one retry,
 *   whereas granting it on a bad read is an escalation.
 *
 * ═══ WHY THE SCOPED PATH RE-READS THE DATABASE ═════════════════════════════
 * `adminRole` is trusted from the JWT because it always has been. Capabilities
 * are NOT: revoking a partner has to bite immediately, not whenever their token
 * next refreshes. The token carries the list only so `middleware.ts` (edge, no
 * Prisma) can decide whether to let the request reach a route at all — the
 * route's own answer comes from the row. Full admins never take this path, so
 * they pay no extra query.
 *
 * The Prisma import is DYNAMIC for the same reason: the full-admin path (every
 * caller that existed before this change) must not gain a module dependency.
 */
export async function requireAdmin(capability?: AdminCapability): Promise<{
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

  const forbidden = {
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };

  // No capability asked for ⇒ full-admin-only route ⇒ this is a plain 403,
  // exactly as before. An unrecognised capability is denied for the same
  // reason: nobody can hold it.
  if (capability === undefined || !isAdminCapability(capability)) {
    return forbidden;
  }

  try {
    const { prisma } = await import("@/lib/prisma");
    const row = await prisma.user.findUnique({
      where: { id: user.id },
      select: { adminRole: true, adminCapabilities: true },
    });
    if (!row) return forbidden;
    // A stale JWT that says USER on a row that says ADMIN is still a full admin.
    if (row.adminRole === "ADMIN") return { userId: user.id, error: null };
    if (sanitizeCapabilities(row.adminCapabilities).includes(capability)) {
      return { userId: user.id, error: null };
    }
    return forbidden;
  } catch (err) {
    console.error(
      "[admin-auth] scoped capability lookup failed, denying:",
      err instanceof Error ? err.message : "unknown error",
    );
    return forbidden;
  }
}

/**
 * Backward-compatible helper — returns true only when the session user is a
 * FULL admin. Deliberately takes no capability: every caller of this predates
 * scoped admins and must keep meaning "full admin".
 */
export async function isAdminAuthenticated(): Promise<boolean> {
  const { error } = await requireAdmin();
  return error === null;
}
