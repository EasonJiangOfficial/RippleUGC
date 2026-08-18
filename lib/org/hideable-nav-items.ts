/**
 * Hideable sidebar items (leader-UX item 3) — the single source of truth for
 * WHICH stable nav-item keys a brand/community org may hide via
 * Settings → Sidebar Items (SidebarItemsSettingsCard), shared with the
 * filter that actually removes them from the rendered nav
 * (components/layout/Sidebar.tsx `filterOrgNavByFeatureFlags`).
 *
 * Keeping ONE list that both the settings UI and the filter import means a
 * key can never exist in one place but not the other — the settings UI can
 * only ever offer a key the filter is willing to act on, and the filter can
 * only ever act on a key the settings UI could have produced.
 *
 * Visibility-only: hiding an item here never gates the underlying page/route
 * (unlike the roadmapEnabled/alertsEnabled/opportunitiesEnabled MASTER
 * feature toggles on FeaturesSettingsCard, which ALSO take the feature out of
 * effect server-side) — the direct URL still works, only the nav entry is
 * suppressed.
 *
 * Team / Editors / VAs are staff chrome: they render on the Team members
 * tab, not the Creators tab, and a session with NO org staff seat never sees
 * those three in nav even when the toggle is on ({@link sessionSeesStaffNav}).
 *
 * "dashboard"/"creators"/"settings" are deliberately NEVER listed here
 * (load-bearing navigation) — the Creators tab can never remove them. The
 * Team members tab CAN hide them per staff seat, through the separate
 * `staff:<role>:<key>` list in lib/org/staff-role-visibility.ts — EXCEPT
 * `settings` for the "Owners & Managers" group, which is refused outright
 * (OWNER_GROUP_UNHIDEABLE_NAV_KEYS) because that group contains the owner and
 * an owner who hid Settings could never unhide anything. The profile-menu
 * Settings link is unaffected either way, so no seat is ever locked out.
 * Creator program tabs (roadmap / opportunities / to-dos) are toggled on the
 * Creators navbar via their existing kill keys, not this hideable list.
 * Alerts stays on leader nav.
 */

import { staffRoleFromSeat } from "@/lib/org/staff-role-visibility";

export interface HideableNavItem {
  /** Stable key — must match the `key` on the corresponding
   *  brandNavigation/communityNavigation entry in Sidebar.tsx. */
  key: string;
  /** Label shown next to the toggle in Settings → What people see. */
  label: string;
}

/** Staff chrome — Team / Editors / VAs. Lives on the Team members tab. */
export const STAFF_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [
  { key: "team", label: "Team" },
  { key: "editors", label: "Editors" },
  { key: "vas", label: "VAs" },
];

export const STAFF_NAV_KEYS: ReadonlySet<string> = new Set(
  STAFF_HIDEABLE_NAV_ITEMS.map((item) => item.key),
);

/**
 * True when this session may see Team / Editors / VAs in org nav (and hit
 * those routes).
 *
 * The question is "does this viewer hold an org STAFF SEAT", NOT "what is
 * their primary role". Three ways to qualify:
 *   - the org's own account (role BRAND),
 *   - an auto-provisioned coach-only account (isCoachingAccount), or
 *   - a real `BrandTeamMember` seat — OWNER / MANAGER / HEAD_EDITOR / EDITOR /
 *     VA — carried on `staffSeat`.
 *
 * The third case is what this used to miss: a community OWNER whose primary
 * role is CREATOR (they created the community from a creator account, so they
 * are neither role BRAND nor auto-provisioned) returned false, and
 * `stripStaffNavForCreators` then removed Team / Editors / VAs from their own
 * nav. The two now agree.
 *
 * Seeing the chrome is not the same as keeping it: the per-seat Team-members
 * toggles still run afterwards (`staffNavHiddenForRole`), and the OWNER IS NO
 * LONGER EXEMPT there — OWNER and MANAGER are one group and its toggles change
 * the owner's own nav (see lib/org/staff-role-visibility.ts). A session with NO
 * seat at all (a plain creator) still returns false, so staff chrome never
 * leaks to a non-staff account.
 *
 * `staffSeat` is the raw `BrandTeamMember.role` string; it is mapped through
 * the SAME {@link staffRoleFromSeat} the visibility toggles use, so an unknown
 * or absent seat value grants nothing (fail closed) and the two can never
 * disagree about what counts as a seat.
 */
export function sessionSeesStaffNav(user?: {
  role?: string;
  isCoachingAccount?: boolean;
  staffSeat?: string | null;
} | null): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return true;
  if (user.isCoachingAccount === true) return true;
  return staffRoleFromSeat(user.staffSeat) !== null;
}

export function withoutStaffNavItems(
  items: readonly HideableNavItem[],
): HideableNavItem[] {
  return items.filter((item) => !STAFF_NAV_KEYS.has(item.key));
}

/** Hideable items on the BRAND org sidebar (components/layout/Sidebar.tsx
 *  `brandNavigation`). Order matches the nav's own top-to-bottom order. */
export const BRAND_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [
  { key: "course", label: "Course" },
  { key: "recorded-calls", label: "Recorded calls" },
  { key: "resources", label: "Resources" },
  { key: "payments", label: "Creator Payments" },
  ...STAFF_HIDEABLE_NAV_ITEMS,
];

/**
 * Hideable items on the COMMUNITY org sidebar. Order matches
 * `communityNavigation` (skipping always-visible Dashboard + Creators).
 * The Creators tab of What people see does NOT render this full list — it
 * renders {@link COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}. Staff keys render on
 * the Team members tab.
 */
export const COMMUNITY_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [
  { key: "course", label: "Course" },
  { key: "recorded-calls", label: "Recorded calls" },
  { key: "resources", label: "Resources" },
  { key: "leaderboard", label: "Leaderboard" },
  ...STAFF_HIDEABLE_NAV_ITEMS,
];

/**
 * Community Creators tab does not use this hideable list. The live
 * creator sidebar tabs are explicit toggles on SidebarItemsSettingsCard
 * (kill keys + Course/Dashboard/Resources member blocks). Dashboard
 * *cards* are member blocks, not this list.
 */
export const COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [];

/** Brand Creators tab: org-sidebar items that are not staff chrome. */
export const BRAND_CREATOR_HIDEABLE_NAV_ITEMS: HideableNavItem[] =
  withoutStaffNavItems(BRAND_HIDEABLE_NAV_ITEMS);

/**
 * Allowlist of every hideable key across both org kinds — the ONLY set
 * `filterOrgNavByFeatureFlags` will remove an item for. A key outside this
 * set (a never-hideable key like "dashboard", or a stale/unknown key left
 * over from a shipped-then-retired item) is never removed, no matter what a
 * stored `hiddenNavItems` array contains.
 */
export const HIDEABLE_NAV_KEYS: ReadonlySet<string> = new Set([
  ...BRAND_HIDEABLE_NAV_ITEMS.map((item) => item.key),
  ...COMMUNITY_HIDEABLE_NAV_ITEMS.map((item) => item.key),
]);
