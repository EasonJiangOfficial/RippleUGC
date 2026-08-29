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
 *
 * OWNERS AND MANAGERS ARE ONE GROUP. `staffRoleFromSeat` maps OWNER,
 * role=BRAND and MANAGER all onto the SAME `"manager"` picker role, so the
 * "Owners & Managers" toggles change the OWNER'S OWN NAV too.
 *
 * That INVERTS the old rule, which read "OWNER / role=BRAND is ungated — these
 * toggles never hide the owner's nav". The old rule is why an owner switched
 * VAs off, kept seeing VAs, and reported the feature as broken. Owner, verbatim:
 * *"managers toggle is good to stay, include owners what they see with
 * managers, they should be grouped"*. Consistent with `sessionIsOrgManagerOrOwner`
 * / `ORG_MANAGER_ROLES` (lib/team/workspace.ts), which already treat OWNER and
 * MANAGER as one set. There is deliberately no `"owner"` bucket left: an exempt
 * case sitting beside the decision is exactly what drifted.
 *
 * Switching an item off is now END TO END — the nav row goes AND the feature's
 * routes 404 (lib/org/nav-feature-guard.ts), because hiding a row while the
 * page still answers on a direct URL is the other half of "the toggle did
 * nothing".
 *
 * ⛔ ONE EXCEPTION, AND IT IS A HARD ONE: `settings` can never be hidden from
 * the owner-and-manager group. See {@link staffNavHiddenForRole}.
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
 * ⛔ THE LOCKOUT GUARD. Nav keys that can NEVER be hidden from the
 * owner-and-manager group, whatever `hiddenNavItems` contains.
 *
 * `settings` is the only nav route to the very card these toggles live on.
 * Now that owners are INSIDE the group (they used to be exempt), an owner who
 * switched Settings off would lose the screen that switches it back on — with
 * no recovery path in the product, permanently, for that org. So the key is
 * refused three independent ways: it is not offered by
 * {@link staffNavbarItemsFor} for this role, it is never written by
 * {@link encodeStaffVisibility}, and it is never acted on by
 * {@link staffNavHiddenForRole}. Any ONE of the three is sufficient; all three
 * are present so that removing one by accident cannot brick an account.
 *
 * EDITORS AND VAs ARE UNAFFECTED — Settings stays hideable for them, because a
 * locked-out editor still has a leader who can undo it. A locked-out owner has
 * nobody.
 */
export const OWNER_GROUP_UNHIDEABLE_NAV_KEYS: ReadonlySet<string> = new Set([
  "settings",
]);

/** The picker role that contains the org owner. */
export const OWNER_GROUP_ROLE = "manager" as const;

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
    { key: "recorded-calls", label: "Group calls" },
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
  role?: StaffVisibilityRole,
): ReadonlyArray<{ key: string; label: string }> {
  return STAFF_NAVBAR_ITEMS.filter((item) => {
    // Lockout guard, layer 1 of 3: never OFFER a Settings switch to the group
    // that contains the owner. See OWNER_GROUP_UNHIDEABLE_NAV_KEYS.
    if (
      role === OWNER_GROUP_ROLE &&
      OWNER_GROUP_UNHIDEABLE_NAV_KEYS.has(item.key)
    ) {
      return false;
    }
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
): StaffVisibilityRole | null {
  // The org's own account is a member of the owner-and-manager group, not an
  // exempt case beside it.
  if (userRole === "BRAND") return "manager";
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
 *
 * OWNER, the org's own account (role=BRAND) and MANAGER ALL map to `"manager"`
 * — one leadership group, one toggle set, and it applies to the owner's own
 * nav. HEAD_EDITOR shares the Editor set. Unknown → null (fail closed: an
 * unrecognised seat grants nothing).
 *
 * ⚠️ THIS IS NOT "THE ONE SEAM EVERY CALLER GOES THROUGH". It used to claim
 * that, and the claim was false. What DOES go through here: the creator/org
 * sidebar filter (components/layout/Sidebar.tsx), the brand/community
 * route-group layouts, the route guards (lib/org/nav-feature-guard.ts,
 * lib/org/staff-nav-access.ts), the Team-members settings card, and — since
 * 2026-08-28 — the two CONFINED staff shells.
 *
 * Those two, `app/editor/layout.tsx` and `app/va/layout.tsx`, used to build
 * STATIC nav arrays and consult nothing here, so an org that hid Resources for
 * editors still rendered the row and the server answered `resources_hidden` on
 * the click. They now read `GET /api/org/nav-visibility`
 * (`hiddenNavFeatureKeys` in lib/org/nav-feature-guard.ts), which exists
 * because the brand/community settings routes are leader-only and a confined
 * seat had nothing it was allowed to read `hiddenNavItems` from.
 *
 * That read FAILS OPEN and only decorates a nav: the page-level "turned off"
 * state in components/org/OrgResourcesPage.tsx is still what a direct URL
 * meets, and the routes are still the enforcement point.
 *
 * Do not restore the "one seam" wording without a test that proves it.
 */
export function staffRoleFromSeat(
  role?: string | null,
): StaffVisibilityRole | null {
  if (!role) return null;
  if (role === "OWNER" || role === "BRAND" || role === "MANAGER") {
    return "manager";
  }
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
  // DEPLOY SAFETY: the legacy unprefixed fallback is NOT applied to the
  // owner-and-manager group. Those bare `team`/`editors`/`vas` keys were
  // written while the OWNER WAS EXEMPT, so they only ever meant "hide this
  // staff chrome from staff". Now that the owner sits inside the manager
  // group, honouring them here would silently strip nav rows from every
  // existing owner the moment this ships — a feature lost on deploy, which is
  // exactly what must not happen. Only an EXPLICIT `staff:manager:*` key,
  // which only the new UI can write, reaches the owner group.
  if (!sawPrefixed && role !== OWNER_GROUP_ROLE) {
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
      // Lockout guard, layer 2 of 3: never PERSIST a Settings hide for the
      // owner-and-manager group, even if a stale client state carries one.
      if (
        role === OWNER_GROUP_ROLE &&
        OWNER_GROUP_UNHIDEABLE_NAV_KEYS.has(key)
      ) {
        continue;
      }
      if (STAFF_NAVBAR_KEYS.has(key)) next.push(staffNavKey(role, key));
    }
    for (const key of cardsByRole[role]) {
      next.push(staffCardKey(role, key));
    }
  }
  return next;
}

/**
 * Is this nav key hidden for this picker role?
 *
 * `"manager"` INCLUDES the org owner (see {@link staffRoleFromSeat}), so this
 * now returns true for an owner — that is the fix, not a regression. There is
 * no longer an exempt role: a null role (no recognised seat) is the only
 * fail-open case.
 *
 * ⛔ Lockout guard, layer 3 of 3: `settings` is never reported hidden for the
 * owner-and-manager group, so even a hand-crafted `staff:manager:settings` row
 * that predates layers 1 and 2 is inert and cannot brick the org.
 */
export function staffNavHiddenForRole(
  key: string,
  hiddenNavItems: readonly string[] | null | undefined,
  role: StaffVisibilityRole | null,
): boolean {
  if (!role) return false;
  if (role === OWNER_GROUP_ROLE && OWNER_GROUP_UNHIDEABLE_NAV_KEYS.has(key)) {
    return false;
  }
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
  role: StaffVisibilityRole | null,
): boolean {
  if (!role) return false;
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
  // No exempt role any more: an OWNER/MANAGER seat maps to "manager" and gets
  // that group's card hides, so the settings card and the dashboard agree.
  const mapped = staffRoleFromSeat(seatRole);
  if (!mapped) return out;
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
