/**
 * GET /api/org/nav-visibility — "which nav rows has my org switched off for my
 * seat?"
 *
 * ═══ WHY THIS ROUTE EXISTS ═════════════════════════════════════════════════
 * Settings → What people see → Team members can hide "Resources" from the
 * Editor role, or "Group calls" from the VA role. The org sidebar honours that
 * (components/layout/Sidebar.tsx → `staffNavHiddenForRole`) and so do the
 * routes (lib/org/nav-feature-guard.ts) — but the two CONFINED staff shells,
 * `app/editor/layout.tsx` and `app/va/layout.tsx`, built STATIC nav arrays and
 * consulted nothing. The row rendered, the click landed, and the server
 * answered `resources_hidden`.
 *
 * They could not consult anything: `/api/brand/settings` and
 * `/api/community/settings` are LEADER-ONLY, and a confined editor or VA seat
 * had no endpoint it was allowed to read `hiddenNavItems` from. This is that
 * endpoint, and it is the whole of it — it returns nav keys and nothing else,
 * never the org's settings.
 *
 * ═══ IT FAILS OPEN, AND THAT IS DELIBERATE ═════════════════════════════════
 * An unresolved org, an unrecognised seat or an auth refusal all return
 * `{ hidden: [] }` — hide nothing. A nav row is not a permission; the ROUTES
 * are the enforcement point and they are unchanged. Failing closed here would
 * let a transient error blank a staffer's workspace.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { hiddenNavFeatureKeys } from "@/lib/org/nav-feature-guard";

export async function GET() {
  const { orgId, userId, error } = await requireOrgLeader({ allowStaff: true });
  // Not a staff seat of any org (or not signed in) — nothing to hide, and no
  // reason to make the shell render an error state over a nav decoration.
  if (error || !orgId || !userId) return NextResponse.json({ hidden: [] });
  return NextResponse.json({ hidden: await hiddenNavFeatureKeys(orgId, userId) });
}
