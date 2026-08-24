/**
 * Where a "Preview as a team-member role" session should land.
 *
 * A seat's home is the surface that seat actually works on. VA staff work at
 * `/va` and editors at `/editor` — neither is reachable from the leader
 * dashboard, so dropping a "preview as your editor" on `/brand/dashboard`
 * showed the owner a capped MANAGER view of a page that editor never opens.
 * MANAGER genuinely has no separate workspace, so it keeps the leader
 * dashboard: there, the `teamRole` cap IS the thing being previewed.
 *
 * Pure + dependency-free so the start route, the status route (whose `home`
 * feeds the banner's Exit button) and tests all agree on one answer.
 */
import type { PreviewOrgKind, PreviewRole } from "@/lib/org/preview-role-cookie";

/** The leader dashboard for an org kind — the MANAGER preview's home. */
export function orgDashboardHome(orgKind: PreviewOrgKind): string {
  return orgKind === "community" ? "/community/dashboard" : "/brand/dashboard";
}

/** The surface a previewed seat works on. */
export function previewHomeForRole(
  role: PreviewRole,
  orgKind: PreviewOrgKind,
): string {
  if (role === "VA") return "/va";
  if (role === "EDITOR" || role === "HEAD_EDITOR") return "/editor";
  return orgDashboardHome(orgKind);
}
