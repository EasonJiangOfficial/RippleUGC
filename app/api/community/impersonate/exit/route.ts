/**
 * POST /api/community/impersonate/exit — end the current read-only "View as"
 * session.
 *
 * This route is intentionally exempt from the middleware mutation block (it is
 * the only non-GET path allowed while the impersonation cookie is present) so a
 * leader can always exit. `endImpersonation` closes the live audit row
 * (`endedAt`) and returns a cookie-clearing directive; we still require a
 * logged-in session so anonymous callers cannot poke this endpoint.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { endImpersonation } from "@/lib/community";

export async function POST() {
  const { error } = await requireSession();
  if (error) return error;

  const result = await endImpersonation();

  const res = NextResponse.json({ ok: true });
  if (result) {
    res.cookies.set(result.cookie);
  }
  return res;
}
