import {
  ANALYTICS_MASTER_BLOCK_KEYS,
  MEMBER_BLOCK_KEYS,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

/**
 * Per-role staff visibility (Settings → What people see → Team members).
 *
 * BrandTeamMember.role is OWNER | MANAGER | EDITOR | HEAD_EDITOR | VA.
 * This module exposes three picker roles. HEAD_EDITOR uses the Editor set.
 * OWNER / role=BRAND is ungated — these toggles never hide the owner's nav.
 *
 * Stored as prefixed keys on User.hiddenNavItems (no new column):
 *   staff:<role>:<navKey>        → hide that org-nav item for the role
 *   staff:<role>:card:<blockKey> → hide that org-dashboard card for the role
 * Legacy unprefixed Team/Editors/VAs keys still hide that chrome for every
 * staff role until the next Team-members save rewrites them as prefixes.
 */

export const STAFF_VISIBILITY_ROLES = ["manager", "editor", "va"] as const;
export type StaffVisibilityRole = (typeof STAFF_VISIBILITY_ROLES)[number];

export const STAFF_ROLE_PREFIX = "staff:";

/**
 * Real staff org sidebar. Brand drops Opportunities/Leaderboard; community
 * drops Payments.
 *
 * This list is the Team-members tab's Navbar toggles, and it must COVER every
 * row the OWNER's org nav can show for the same org kind — otherwise a leader
 * can see an item they cannot grant or deny to a manager/editor/VA. `settings`
 * was exactly that gap: it sat on the brand nav (and now on the community nav
 * too) with no toggle behind it. Alerts is not here because it has its own
 * master switch on the same card. Guarded by
 * lib/org/__tests__/staff-navbar-covers-owner-nav.test.ts, which diffs this
 * list against Sidebar.tsx's own nav arrays in BOTH directions — a new nav row
 * with no toggle fails, and so does a toggle for a row that does not exist.
 */
export const STAFF_NAVBAR_ITEMS: ReadonlyArray<{ key: string; label: string }> =
  [
    { key: "dashboard", label: "Dashboard" },
    { key: "creators", label: "Creators" },
    { key: "opportunities", label: "Opportunities" },
    { key: "course", label: "Course" },
    { key: "recorded-calls", label: "Recorded calls" },
    { key: "resources", label: "Resources" },
    { key: "roadmap", label: "Roadmap" },
    { key: "leaderboard", label: "Leaderboard" },
    { key: "payments", label: "Creator Payments" },
    { key: "team", label: "Team" },
    { key: "editors", label: "Editors" },
    { key: "vas", label: "VAs" },
    { key: "settings", label: "Settings" },
  ];

export const STAFF_NAVBAR_KEYS: ReadonlySet<string> = new Set(
  STAFF_NAVBAR_ITEMS.map((item) => item.key),
);

/** Pre-prefix Team / Editors / VAs keys. Do not treat unprefixed course/resources as per-role. */
export const LEGACY_STAFF_NAV_KEYS: ReadonlySet<string> = new Set([
  "team",
  "editors",
  "vas",
]);

export function staffNavbarItemsFor(
  orgKind: "brand" | "community",
): ReadonlyArray<{ key: string; label: string }> {
  return STAFF_NAVBAR_ITEMS.filter((item) => {
    if (orgKind === "brand") {
      return item.key !== "opportunities" && item.key !== "leaderboard";
    }
    return item.key !== "payments";
  });
}

export function viewerStaffRoleFromMemberships(
  userRole: string | null | undefined,
  memberships: readonly { role: string; orgType?: string }[],
  orgKind: "brand" | "community",
): StaffVisibilityRole | "owner" | null {
  if (userRole === "BRAND") return "owner";
  const want = orgKind === "community" ? "COMMUNITY" : "BRAND";
  const seat =
    memberships.find((row) => row.orgType === want) ?? memberships[0];
  return staffRoleFromSeat(seat?.role);
}

export function staffNavKey(role: StaffVisibilityRole, key: string): string {
  return `${STAFF_ROLE_PREFIX}${role}:${key}`;
}

export function staffCardKey(role: StaffVisibilityRole, key: string): string {
  return `${STAFF_ROLE_PREFIX}${role}:card:${key}`;
}

export function isStaffPrefixedKey(value: string): boolean {
  return value.startsWith(STAFF_ROLE_PREFIX);
}

/**
 * Map a BrandTeamMember.role (or OWNER) onto a picker role.
 * OWNER is ungated. HEAD_EDITOR shares the Editor set. Unknown → null.
 */
export function staffRoleFromSeat(
  role?: string | null,
): StaffVisibilityRole | "owner" | null {
  if (!role) return null;
  if (role === "OWNER" || role === "BRAND") return "owner";
  if (role === "MANAGER") return "manager";
  if (role === "EDITOR" || role === "HEAD_EDITOR") return "editor";
  if (role === "VA") return "va";
  return null;
}

export function splitHiddenNavItems(hidden: readonly string[]): {
  staff: string[];
  other: string[];
} {
  const staff: string[] = [];
  const other: string[] = [];
  for (const value of hidden) {
    if (isStaffPrefixedKey(value)) staff.push(value);
    else other.push(value);
  }
  return { staff, other };
}

export function hiddenNavForRole(
  hidden: readonly string[],
  role: StaffVisibilityRole,
): Set<string> {
  const out = new Set<string>();
  const prefix = `${STAFF_ROLE_PREFIX}${role}:`;
  const cardPrefix = `${STAFF_ROLE_PREFIX}${role}:card:`;
  let sawPrefixed = false;
  for (const value of hidden) {
    if (value.startsWith(cardPrefix)) continue;
    if (value.startsWith(prefix)) {
      sawPrefixed = true;
      out.add(value.slice(prefix.length));
    }
  }
  if (!sawPrefixed) {
    for (const value of hidden) {
      if (!isStaffPrefixedKey(value) && LEGACY_STAFF_NAV_KEYS.has(value)) {
        out.add(value);
      }
    }
  }
  return out;
}

export function hiddenCardsForRole(
  hidden: readonly string[],
  role: StaffVisibilityRole,
): Set<string> {
  const out = new Set<string>();
  const prefix = `${STAFF_ROLE_PREFIX}${role}:card:`;
  for (const value of hidden) {
    if (value.startsWith(prefix)) out.add(value.slice(prefix.length));
  }
  return out;
}

export function encodeStaffVisibility(
  other: readonly string[],
  navByRole: Record<StaffVisibilityRole, ReadonlySet<string>>,
  cardsByRole: Record<StaffVisibilityRole, ReadonlySet<string>>,
): string[] {
  const next = other.filter(
    (value) => !LEGACY_STAFF_NAV_KEYS.has(value) && !isStaffPrefixedKey(value),
  );
  for (const role of STAFF_VISIBILITY_ROLES) {
    for (const key of navByRole[role]) {
      if (STAFF_NAVBAR_KEYS.has(key)) next.push(staffNavKey(role, key));
    }
    for (const key of cardsByRole[role]) {
      next.push(staffCardKey(role, key));
    }
  }
  return next;
}

export function staffNavHiddenForRole(
  key: string,
  hiddenNavItems: readonly string[] | null | undefined,
  role: StaffVisibilityRole | "owner" | null,
): boolean {
  if (!role || role === "owner") return false;
  if (!STAFF_NAVBAR_KEYS.has(key)) return false;
  const hidden = Array.isArray(hiddenNavItems) ? hiddenNavItems : [];
  return hiddenNavForRole(hidden, role).has(key);
}

/**
 * Hide the org Roadmap for a staff seat.
 *
 * Reads ONLY the `staff:<role>:roadmap` keys the Team members tab writes.
 *
 * It used to fall back to `User.showMemberDashboardRoadmap` when no prefixed
 * key existed. That column is CREATOR-facing: before #1331 the CREATORS tab of
 * "What people see" wrote it (see `4c56aa55^:130-131`), and #1331 re-pointed
 * that toggle to `roadmapEnabled` with no migration. So every stored `false`
 * means "hide Roadmap from CREATORS" — reading it here applied that choice to
 * managers, editors and VAs instead, the exact opposite audience. The column
 * keeps its creator meaning in lib/creator/dashboard-block-visibility.ts and
 * lib/community/member-access.ts; the STAFF decision no longer consults it.
 *
 * Fails OPEN: a seat with no explicit Team-members choice keeps Roadmap.
 */
export function staffRoadmapHiddenForRole(
  hiddenNavItems: readonly string[] | null | undefined,
  role: StaffVisibilityRole | "owner" | null,
): boolean {
  if (!role || role === "owner") return false;
  const hidden = Array.isArray(hiddenNavItems) ? hiddenNavItems : [];
  // `hiddenNavForRole`'s legacy fallback only covers team/editors/vas, so an
  // unprefixed key can never resurrect the old cross-audience behaviour here.
  return hiddenNavForRole(hidden, role).has("roadmap");
}

export function applyStaffDashboardCardHides(
  base: ReadonlySet<MemberBlockKey>,
  hiddenNavItems: readonly string[] | null | undefined,
  seatRole: string | null | undefined,
): Set<MemberBlockKey> {
  const out = new Set(base);
  const mapped = staffRoleFromSeat(seatRole);
  if (!mapped || mapped === "owner") return out;
  const hidden = Array.isArray(hiddenNavItems) ? hiddenNavItems : [];
  const cards = hiddenCardsForRole(hidden, mapped);
  if (cards.has("analytics")) {
    for (const key of ANALYTICS_MASTER_BLOCK_KEYS) out.add(key);
  }
  for (const key of cards) {
    if (key !== "analytics" && MEMBER_BLOCK_KEYS.has(key as MemberBlockKey)) {
      out.add(key as MemberBlockKey);
    }
  }
  return out;
}
