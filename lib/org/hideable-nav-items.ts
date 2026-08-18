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
 * tab, not the Creators tab, and creator-role sessions never see those
 * three in nav even when the toggle is on ({@link sessionSeesStaffNav}).
 *
 * "dashboard"/"creators" are deliberately NEVER listed here (load-bearing
 * navigation). Settings is not a navbar row on the community nav (profile
 * menu only), so it has no toggle. Creator program tabs (roadmap /
 * opportunities / to-dos) are toggled on the Creators navbar via their
 * existing kill keys, not this hideable list. Alerts stays on leader nav.
 */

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
 * those routes). Org accounts (role BRAND) and coach-only staff
 * (isCoachingAccount) may. Creator-role sessions — including a creator who
 * also sits on a staff team — may not.
 */
export function sessionSeesStaffNav(user?: {
  role?: string;
  isCoachingAccount?: boolean;
} | null): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return true;
  if (user.isCoachingAccount === true) return true;
  return false;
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
