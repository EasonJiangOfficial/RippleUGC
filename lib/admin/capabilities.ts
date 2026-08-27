/**
 * lib/admin/capabilities.ts — SCOPED ADMIN PRIVILEGES, IN ONE PLACE.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Owner, verbatim (2026-08-26):
 *   "on the creator side you cant mark the call as booked from creator side,
 *    the admin partner can only do that, make a separate type of admin account
 *    only for the partner, managing boosted campaigns, attaching social media
 *    accounts"
 *   "allow me to create admin accounts with different priveledges"
 *
 * Admin access used to be one bit: `User.adminRole === "ADMIN"` or nothing.
 * A partner needs THREE things and must not get the other forty, so the bit
 * grew a companion list: `User.adminCapabilities`.
 *
 * ═══ THE TWO KINDS OF ADMIN ════════════════════════════════════════════════
 *   FULL   — `adminRole === "ADMIN"`. Unchanged. Reaches everything, holds
 *            every capability implicitly, and is the ONLY kind that may grant
 *            or revoke a capability (see app/api/admin/admins/route.ts).
 *   SCOPED — `adminRole !== "ADMIN"` AND `adminCapabilities` is non-empty.
 *            Reaches exactly the routes that opted in by naming a capability
 *            it holds. Everything else 403s.
 *
 * There is deliberately NO new `UserRole` enum member. "Is a scoped admin" is
 * derived from the list being non-empty, so revoking the last capability
 * revokes admin access in the same write — no second field to forget.
 *
 * ═══ FAIL CLOSED ═══════════════════════════════════════════════════════════
 * The column is a plain `String[]`, so it can hold anything a future
 * hand-written UPDATE puts there. `sanitizeCapabilities` is the ONLY way this
 * codebase reads it: an unrecognised string is dropped, never honoured. A
 * route that asks for a capability that is not in `ADMIN_CAPABILITIES` is
 * therefore asking for something nobody can hold, and denies.
 *
 * ═══ ADDING A FOURTH ═══════════════════════════════════════════════════════
 * One line in `ADMIN_CAPABILITIES`, one line in `ADMIN_CAPABILITY_LABELS`.
 * The type, the validator, the grant screen and the checkbox list all follow.
 */

/**
 * Every capability that exists. The order here is the order the grant screen
 * lists them in.
 */
export const ADMIN_CAPABILITIES = [
  /** Manage boosted UGC Deals — the admin-side boosted queue. */
  "BOOSTED_CAMPAIGNS",
  /** Attach and detach social accounts on admin-controlled UGC Deals. */
  "SOCIAL_ACCOUNTS",
  /** Mark a partner call as booked. The creator cannot; see the route. */
  "PARTNER_CALLS",
] as const;

export type AdminCapability = (typeof ADMIN_CAPABILITIES)[number];

/** Human copy for the grant screen. Product term is "UGC Deal", not "campaign". */
export const ADMIN_CAPABILITY_LABELS: Record<AdminCapability, string> = {
  BOOSTED_CAMPAIGNS: "Manage boosted UGC Deals",
  SOCIAL_ACCOUNTS: "Attach social accounts",
  PARTNER_CALLS: "Mark partner calls as booked",
};

/**
 * The PARTNER preset — the concrete role the owner asked for. Kept as its own
 * export rather than "all of them" so a fourth capability added later does not
 * silently widen every partner account that already exists.
 */
export const PARTNER_ADMIN_CAPABILITIES: readonly AdminCapability[] = [
  "BOOSTED_CAMPAIGNS",
  "SOCIAL_ACCOUNTS",
  "PARTNER_CALLS",
];

/** Narrowing guard. Anything not in the list above is not a capability. */
export function isAdminCapability(value: unknown): value is AdminCapability {
  return (
    typeof value === "string" &&
    (ADMIN_CAPABILITIES as readonly string[]).includes(value)
  );
}

/**
 * The ONLY reader of a raw `adminCapabilities` value. Drops anything unknown,
 * de-duplicates, and returns them in declaration order so two equal grants
 * always compare equal.
 */
export function sanitizeCapabilities(raw: unknown): AdminCapability[] {
  if (!Array.isArray(raw)) return [];
  const held = new Set(raw.filter(isAdminCapability));
  return ADMIN_CAPABILITIES.filter((c) => held.has(c));
}

/**
 * True when this user is a SCOPED admin — not a full admin, but holding at
 * least one recognised capability. Used by middleware to let them reach
 * /admin at all; every route still re-checks its own capability.
 */
export function hasAnyAdminCapability(raw: unknown): boolean {
  return sanitizeCapabilities(raw).length > 0;
}

/**
 * Which admin tabs a capability makes usable. A SCOPED admin sees only these;
 * a FULL admin sees the whole strip and never consults this map.
 *
 * This is a VISIBILITY hint, not the security boundary — every route behind
 * every tab still checks for itself. Hiding a tab a partner would only get a
 * 403 from is a usability decision; it is not what keeps them out.
 *
 * Slugs are from lib/admin/admin-tabs.ts. Typed as `string` here rather than
 * importing `AdminTab` so the tab list can keep importing nothing.
 */
export const ADMIN_CAPABILITY_TABS: Record<AdminCapability, readonly string[]> = {
  // Both halves of the Boosted Accounts screen: it lists boosted deals AND
  // attaches accounts to them, so either capability makes the tab worth showing.
  BOOSTED_CAMPAIGNS: ["boosted-accounts"],
  SOCIAL_ACCOUNTS: ["boosted-accounts"],
  PARTNER_CALLS: ["partner-calls"],
};

/** Every tab slug a scoped admin holding `raw` should see, de-duplicated. */
export function scopedAdminTabs(raw: unknown): string[] {
  const seen = new Set<string>();
  for (const cap of sanitizeCapabilities(raw)) {
    for (const tab of ADMIN_CAPABILITY_TABS[cap]) seen.add(tab);
  }
  return [...seen];
}
