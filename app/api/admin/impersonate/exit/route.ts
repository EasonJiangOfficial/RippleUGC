/**
 * POST /api/admin/impersonate/exit — end the current admin "Log in as"
 * session.
 *
 * Stamps the AdminImpersonationSession audit row's `endedAt` (the server-side
 * revocation — every copy of the cookie stops validating immediately) and
 * clears the httpOnly cookie. Returns `home: "/admin"` so the banner can send
 * the admin back to the admin panel.
 *
 * Auth: a logged-in session is required (anonymous callers can't poke this),
 * resolved DIRECTLY via getServerSession — NOT requireSession, which would
 * swap to the target and break the claim↔session binding inside
 * `endAdminImpersonation`. Deliberately NOT requireAdmin: an admin demoted
 * mid-session must still be able to clear the cookie (their claim already
 * stopped validating, so nothing swaps — but the browser cookie should go).
 *
 * Mirrors /api/community/impersonate/exit; the two exit routes stay separate
 * because the two impersonation systems are fully distinct.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { endAdminImpersonation } from "@/lib/admin/impersonation";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler() {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await endAdminImpersonation(userId);

  const res = NextResponse.json({ ok: true, home: "/admin" });
  if (result) {
    res.cookies.set(result.cookie);
  }
  return res;
}

export const POST = withJsonErrorBoundary("admin/impersonate/exit POST", postHandler);
