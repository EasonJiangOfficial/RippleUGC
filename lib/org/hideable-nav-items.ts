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
 * "dashboard"/"creators"/"settings" are deliberately NEVER listed here (load-
 * bearing navigation) — see the NEVER-hideable note on
 * `filterOrgNavByFeatureFlags` for the hard guard. "roadmap"/"alerts"/
 * "opportunities" are also absent: those already have their own dedicated
 * MASTER toggle (Settings → Features) and must not be double-gated here.
 */

export interface HideableNavItem {
  /** Stable key — must match the `key` on the corresponding
   *  brandNavigation/communityNavigation entry in Sidebar.tsx. */
  key: string;
  /** Label shown next to the toggle in Settings → Sidebar Items. */
  label: string;
}

/** Hideable items on the BRAND org sidebar (components/layout/Sidebar.tsx
 *  `brandNavigation`). Order matches the nav's own top-to-bottom order. */
export const BRAND_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [
  { key: "course", label: "Course" },
  { key: "resources", label: "Resources" },
  { key: "payments", label: "Creator Payments" },
  { key: "team", label: "Team" },
  { key: "editors", label: "Editors" },
  { key: "vas", label: "VAs" },
];

/** Hideable items on the COMMUNITY org sidebar (components/layout/Sidebar.tsx
 *  `communityNavigation`). Order matches the nav's own top-to-bottom order. */
export const COMMUNITY_HIDEABLE_NAV_ITEMS: HideableNavItem[] = [
  { key: "course", label: "Course" },
  { key: "resources", label: "Resources" },
  { key: "leaderboard", label: "Leaderboard" },
  { key: "team", label: "Team" },
  { key: "editors", label: "Editors" },
  { key: "vas", label: "VAs" },
];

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

/**
 * Team / Editors / VAs are staff chrome. The Creators / creator-sidebar
 * settings list must not offer them — not even as toggled-off rows.
 * The allowlist above is unchanged so a stored hidden key still filters
 * org nav; this is display-only.
 */
export const CREATOR_SIDEBAR_OMIT_KEYS: ReadonlySet<string> = new Set([
  "team",
  "editors",
  "vas",
]);

export function creatorSidebarItems(
  items: readonly HideableNavItem[],
): HideableNavItem[] {
  return items.filter((item) => !CREATOR_SIDEBAR_OMIT_KEYS.has(item.key));
}
