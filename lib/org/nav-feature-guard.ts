/**
 * SERVER-side half of the "What people see → Team members" role toggles, for
 * ANY org nav feature (Course, Resources, Leaderboard, Creator Payments, Team,
 * Editors, VAs).
 *
 * WHY THIS EXISTS. Those toggles used to hide a NAV ROW and nothing else, and
 * they used to exempt the owner. An owner switched "VAs" off, kept seeing VAs
 * in their own sidebar, and reported the feature as broken. Two things were
 * wrong and both are fixed here and in lib/org/staff-role-visibility.ts:
 *
 *   1. OWNERS AND MANAGERS ARE ONE GROUP, and the group's toggles DO change
 *      the owner's own nav (owner, verbatim: "managers toggle is good to stay,
 *      include owners what they see with managers, they should be grouped").
 *      `staffRoleFromSeat` now maps OWNER / role=BRAND / MANAGER all to
 *      `"manager"`, so there is one decision, not an exempt case beside it.
 *
 *   2. "OFF" NOW MEANS THE ROUTE STOPS ANSWERING, not just that a row is
 *      missing. Hiding a nav row while the page still serves data on a direct
 *      URL is a half-fix, and it is the reason a settings toggle can look like
 *      it "did nothing". This is the same end-to-end shape `roadmapEnabled`
 *      already has (nav row + 404), applied to the per-role toggles.
 *
 * ORDERING RULE for callers: invoke AFTER the route's own authorization, never
 * before — an unauthorized caller must not learn the org's visibility config.
 * Same rule as `requireTodosAndWeeklyGoalsEnabled` and
 * lib/community/opportunities/guard.ts.
 *
 * FAIL OPEN on a missing org row or an unresolvable session, deliberately and
 * consistently with every other flag on that row: the caller has already
 * proven the org exists through its own guard, so a read that returns nothing
 * must never invent a hide the owner never configured.
 *
 * 404, NOT 403 — a switched-off feature and a feature that was never built
 * should look identical from outside, the same reason `opportunities_disabled`
 * and `roadmap_disabled` are 404s.
 *
 * ⛔ `settings` IS NOT GATEABLE HERE and must never be added to
 * {@link GATEABLE_NAV_FEATURE_KEYS}. See the lockout note on
 * `staffNavHiddenForRole` — hiding Settings from the owner-and-manager group
 * would remove the only screen that can switch it back on.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  staffNavHiddenForRole,
  staffRoleFromSeat,
} from "@/lib/org/staff-role-visibility";

/**
 * The nav keys a route may be gated on. Deliberately EXCLUDES:
 *   `settings`   — the owner's only way back to the toggles (lockout).
 *   `dashboard`  — the org home and the redirect target of every nav guard.
 *   `creators`   — the roster is why an org account exists; never flag-gated.
 *   `roadmap` / `alerts` / `opportunities` — these already have their own
 *                  master booleans and their own guards; one switch per
 *                  product, so a second one cannot disagree with the first.
 */
export const GATEABLE_NAV_FEATURE_KEYS = [
  "course",
  // Recorded calls is a Course TWIN with its own nav row and its own toggle,
  // so it gates independently. Hiding Course must not hide Recorded calls.
  "recorded-calls",
  "resources",
  "leaderboard",
  "payments",
  "team",
  "editors",
  "vas",
] as const;

export type GateableNavFeatureKey = (typeof GATEABLE_NAV_FEATURE_KEYS)[number];

export const GATEABLE_NAV_FEATURE_KEY_SET: ReadonlySet<string> = new Set(
  GATEABLE_NAV_FEATURE_KEYS,
);

/**
 * Resolve the CALLING session's visibility role within this org, using the
 * SAME `staffRoleFromSeat` seam the sidebar and the settings card use, so the
 * nav and the routes can never disagree about who a viewer is.
 *
 * The org's own account (`viewerUserId === orgId`) resolves to `"manager"` —
 * the grouped owner-and-manager bucket — NOT to an exempt case. That single
 * line is what makes an owner's own toggle apply to their own nav.
 */
async function viewerRoleForOrg(orgId: string, viewerUserId: string) {
  if (viewerUserId === orgId) return staffRoleFromSeat("OWNER");
  const seat = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: orgId, userId: viewerUserId } },
    select: { role: true },
  });
  return staffRoleFromSeat(seat?.role);
}

/**
 * Is this nav feature visible to `viewerUserId` in this org?
 *
 * The viewer is passed IN, exactly like `refuseHiddenStaffNav`, rather than
 * re-resolved from the session: every caller has already authenticated and
 * holds the id, and a second `getServerSession` read inside a guard would be
 * both a redundant round-trip and a hidden dependency on request scope.
 *
 * Fail-open on a missing viewer or a missing org row.
 */
export async function isNavFeatureVisible(
  orgId: string,
  viewerUserId: string | null | undefined,
  key: GateableNavFeatureKey,
): Promise<boolean> {
  if (!viewerUserId) return true;
  const [org, role] = await Promise.all([
    prisma.user.findUnique({
      where: { id: orgId },
      select: { hiddenNavItems: true },
    }),
    viewerRoleForOrg(orgId, viewerUserId),
  ]);
  if (!org) return true;
  const hidden = Array.isArray(org.hiddenNavItems) ? org.hiddenNavItems : [];
  return !staffNavHiddenForRole(key, hidden, role);
}

/**
 * Every gateable nav key hidden for this viewer in this org, in ONE pair of
 * queries rather than one pair per key.
 *
 * This is what `app/api/org/nav-visibility/route.ts` serves to the two
 * CONFINED staff shells (`app/editor/layout.tsx`, `app/va/layout.tsx`), which
 * build static nav arrays and previously rendered rows whose routes the server
 * then refused with `<key>_hidden`.
 *
 * Fails OPEN — an unresolved viewer, a missing org row or an unrecognised seat
 * hides nothing, exactly like {@link isNavFeatureVisible}. A nav row is not a
 * permission: the routes are the enforcement point and they are unchanged.
 */
export async function hiddenNavFeatureKeys(
  orgId: string,
  viewerUserId: string | null | undefined,
): Promise<GateableNavFeatureKey[]> {
  if (!viewerUserId) return [];
  const [org, role] = await Promise.all([
    prisma.user.findUnique({
      where: { id: orgId },
      select: { hiddenNavItems: true },
    }),
    viewerRoleForOrg(orgId, viewerUserId),
  ]);
  if (!org) return [];
  const hidden = Array.isArray(org.hiddenNavItems) ? org.hiddenNavItems : [];
  return GATEABLE_NAV_FEATURE_KEYS.filter((key) =>
    staffNavHiddenForRole(key, hidden, role),
  );
}

/**
 * Route guard: `null` to proceed, or the 404 to short-circuit on.
 * Error body is `<key>_hidden`, matching the existing `refuseHiddenStaffNav`.
 */
export async function refuseHiddenNavFeature(
  orgId: string,
  viewerUserId: string | null | undefined,
  key: GateableNavFeatureKey,
): Promise<NextResponse | null> {
  if (await isNavFeatureVisible(orgId, viewerUserId, key)) return null;
  return NextResponse.json({ error: `${key}_hidden` }, { status: 404 });
}
