/**
 * Team members tab → staff chrome (Team / Editors / VAs) and staff Roadmap.
 *
 * Settings → What people see → Team members writes `hiddenNavItems` for
 * Team / Editors / VAs and `showMemberDashboardRoadmap` for Roadmap. Those
 * must change what TEAM MEMBERS see, not the leader's own org nav.
 *
 * A leader is the org account (`role === "BRAND"`, or `viewerUserId === orgId`
 * on the server). Coach-only staff (`isCoachingAccount` and not BRAND) honor
 * the hides. Creators never see staff chrome ({@link sessionSeesStaffNav}).
 *
 * Callers: Sidebar.tsx filterOrgNavByFeatureFlags, app/{brand,community}/layout.tsx,
 * app/api/{brand,community}/team{,/editors/overview,/vas/overview}/route.ts.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { STAFF_NAV_KEYS } from "@/lib/org/hideable-nav-items";

export type StaffNavKey = "team" | "editors" | "vas";

export function isOrgLeaderRole(role?: string | null): boolean {
  return role === "BRAND";
}

export function isCoachOnlyStaff(user?: {
  role?: string;
  isCoachingAccount?: boolean;
} | null): boolean {
  if (!user) return false;
  return user.isCoachingAccount === true && user.role !== "BRAND";
}

export function staffNavKeyFromPath(pathname: string): StaffNavKey | null {
  if (pathname.includes("/team/editors")) return "editors";
  if (pathname.includes("/team/va")) return "vas";
  if (pathname.includes("/team")) return "team";
  return null;
}

export function isStaffRoadmapPath(pathname: string): boolean {
  return (
    pathname.startsWith("/community/roadmap") ||
    pathname.startsWith("/brand/roadmap")
  );
}

/**
 * True when this staff-chrome key should be removed from THIS viewer's nav.
 * Leaders always keep Team / Editors / VAs. Non-staff keys return false
 * (caller uses the generic hiddenNavItems path).
 */
export function staffNavHiddenForViewer(
  key: string,
  hiddenNavItems: readonly string[] | null | undefined,
  viewer: { role?: string; isCoachingAccount?: boolean } | null,
): boolean {
  if (!STAFF_NAV_KEYS.has(key)) return false;
  if (!isCoachOnlyStaff(viewer)) return false;
  return Array.isArray(hiddenNavItems) && hiddenNavItems.includes(key);
}

/**
 * After auth: 404 a team member when the org hid this staff-chrome key.
 * The org account (`viewerUserId === orgId`) is never refused.
 * Ordering: call AFTER requireBrandSession / requireCommunityLeader.
 */
export async function refuseHiddenStaffNav(
  orgId: string,
  viewerUserId: string,
  key: StaffNavKey,
): Promise<NextResponse | null> {
  if (viewerUserId === orgId) return null;
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { hiddenNavItems: true },
  });
  const hidden = Array.isArray(org?.hiddenNavItems) ? org.hiddenNavItems : [];
  if (hidden.includes(key)) {
    return NextResponse.json({ error: `${key}_hidden` }, { status: 404 });
  }
  return null;
}

/**
 * After auth: 404 a team member when the Team members Roadmap toggle is off.
 * Leaders keep /community/roadmap and /brand/roadmap.
 */
export async function refuseHiddenStaffRoadmap(
  orgId: string,
  viewerUserId: string,
): Promise<NextResponse | null> {
  if (viewerUserId === orgId) return null;
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { showMemberDashboardRoadmap: true },
  });
  if (!org || org.showMemberDashboardRoadmap !== false) return null;
  return NextResponse.json({ error: "roadmap_hidden" }, { status: 404 });
}
