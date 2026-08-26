/**
 * Team members tab → per-role staff chrome and staff Roadmap.
 *
 * Settings → What people see → Team members writes prefixed
 * `staff:<role>:<key>` entries on `hiddenNavItems`. There are three groups:
 * "Owners & Managers" (OWNER + role=BRAND + MANAGER, stored under
 * `staff:manager:*`), Editors (EDITOR + HEAD_EDITOR) and VAs.
 *
 * THE ORG ACCOUNT IS NO LONGER EXEMPT. These functions used to short-circuit on
 * `viewerUserId === orgId`, which is why an owner could switch VAs off and keep
 * seeing VAs. The owner is now inside the "Owners & Managers" group and is
 * judged by its toggles, exactly like a manager. `settings` is the one key that
 * can never be hidden from that group — see OWNER_GROUP_UNHIDEABLE_NAV_KEYS.
 *
 * Callers: Sidebar.tsx filterOrgNavByFeatureFlags, app/{brand,community}/layout.tsx,
 * app/api/{brand,community}/team{,/editors/overview,/vas/overview}/route.ts.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { STAFF_NAV_KEYS } from "@/lib/org/hideable-nav-items";
import {
  staffNavHiddenForRole,
  staffRoadmapHiddenForRole,
  staffRoleFromSeat,
  type StaffVisibilityRole,
} from "@/lib/org/staff-role-visibility";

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

export type StaffNavViewer = {
  role?: string;
  isCoachingAccount?: boolean;
  staffSeat?: string | null;
};

function mappedStaffRole(
  viewer: StaffNavViewer | null,
): StaffVisibilityRole | null {
  if (!viewer) return null;
  // The org's own account belongs to the owner-and-manager group.
  if (isOrgLeaderRole(viewer.role)) return staffRoleFromSeat("OWNER");
  return staffRoleFromSeat(viewer.staffSeat);
}

/**
 * True when this nav key should be removed from THIS viewer's org sidebar.
 * OWNER / role=BRAND is ungated. Prefixed keys are per seat; legacy
 * unprefixed Team/Editors/VAs still hide that chrome for every staff role.
 */
export function staffNavHiddenForViewer(
  key: string,
  hiddenNavItems: readonly string[] | null | undefined,
  viewer: StaffNavViewer | null,
): boolean {
  if (!isCoachOnlyStaff(viewer)) return false;
  const role = mappedStaffRole(viewer);
  if (role) return staffNavHiddenForRole(key, hiddenNavItems, role);
  if (!STAFF_NAV_KEYS.has(key)) return false;
  return Array.isArray(hiddenNavItems) && hiddenNavItems.includes(key);
}

/**
 * After auth: 404 a team member when the org hid this staff-chrome key.
 * The org account (`viewerUserId === orgId`) is never refused.
 * Ordering: call AFTER requireBrandSession / requireCommunityLeader.
 */
async function staffRoleForViewer(
  orgId: string,
  viewerUserId: string,
): Promise<StaffVisibilityRole | null> {
  // The org account is a MEMBER of the owner-and-manager group, not an
  // exception to it — this single line is what makes an owner's own toggle
  // apply to the owner's own routes.
  if (viewerUserId === orgId) return staffRoleFromSeat("OWNER");
  const seat = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: orgId, userId: viewerUserId } },
    select: { role: true },
  });
  return staffRoleFromSeat(seat?.role);
}

export async function refuseHiddenStaffNav(
  orgId: string,
  viewerUserId: string,
  key: StaffNavKey,
): Promise<NextResponse | null> {
  const [org, role] = await Promise.all([
    prisma.user.findUnique({
      where: { id: orgId },
      select: { hiddenNavItems: true },
    }),
    staffRoleForViewer(orgId, viewerUserId),
  ]);
  const hidden = Array.isArray(org?.hiddenNavItems) ? org.hiddenNavItems : [];
  if (staffNavHiddenForRole(key, hidden, role)) {
    return NextResponse.json({ error: `${key}_hidden` }, { status: 404 });
  }
  if (!role && hidden.includes(key)) {
    return NextResponse.json({ error: `${key}_hidden` }, { status: 404 });
  }
  return null;
}

/**
 * After auth: 404 a team member when the Team members tab hid Roadmap for
 * that seat's role. The org account and leaders keep /community/roadmap and
 * /brand/roadmap. This is the only server-side gate on the roadmap APIs
 * beyond `requireOrgLeader` itself — the layout redirect is client-side and
 * fails OPEN on a settings-read error. (Confined VA/EDITOR seats are refused
 * by `requireOrgLeader` outright: roadmap does not opt into `allowStaff`.)
 *
 * Reads ONLY `staff:<role>:roadmap`. It used to also 404 on the legacy
 * CREATOR-facing `showMemberDashboardRoadmap` column — see
 * {@link staffRoadmapHiddenForRole} for why that hid Roadmap from the wrong
 * audience.
 */
export async function refuseHiddenStaffRoadmap(
  orgId: string,
  viewerUserId: string,
): Promise<NextResponse | null> {
  const [org, role] = await Promise.all([
    prisma.user.findUnique({
      where: { id: orgId },
      select: { hiddenNavItems: true },
    }),
    staffRoleForViewer(orgId, viewerUserId),
  ]);
  const hidden = Array.isArray(org?.hiddenNavItems) ? org.hiddenNavItems : [];
  if (staffRoadmapHiddenForRole(hidden, role)) {
    return NextResponse.json({ error: "roadmap_hidden" }, { status: 404 });
  }
  return null;
}
