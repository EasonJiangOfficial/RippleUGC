/**
 * lib/admin/surfaces.ts — ADMIN SURFACE GRANTS. THE PAGE IS THE UNIT.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Owner, verbatim (2026-08-27):
 *   "for admin permissions there should be allot more permissions, theres way
 *    more settings in admin pannel that need to be accounted for, these partner
 *    admin accounts need to have toggles and management for all admin pages and
 *    toggles"
 *   "and pages as a higher level thing in case I dont want some admins to see
 *    certain pages entirely"
 *
 * So the PRIMARY unit is the admin surface — a page. Switching a page off for
 * an admin is one string removed. Nested actions exist only where a page is one
 * route with one save (Settings) or where one screen mixes a harmless read with
 * a money move (Manage, Escrow, Invoices, Boosted Accounts).
 *
 * ═══ THE STORAGE SHAPE ═════════════════════════════════════════════════════
 * NO NEW COLUMN. Grants live in the existing `User.adminCapabilities String[]`.
 * Two string forms, and nothing else:
 *
 *   page:<surfaceId>        the whole surface — its tab(s), its /admin path
 *                           prefixes, its non-action routes.
 *   <surfaceId>.<action>    one nested action. HONOURED ONLY WHEN
 *                           `page:<surfaceId>` is also held.
 *
 * That second rule is the owner's "higher level thing": removing `page:settings`
 * kills every settings action in the SAME edit, with no second field to forget.
 * It is enforced inside `sanitizeGrants` — the only reader — so it cannot be
 * bypassed by a hand-written UPDATE.
 *
 * ═══ LEGACY STRINGS ════════════════════════════════════════════════════════
 * `BOOSTED_CAMPAIGNS` / `SOCIAL_ACCOUNTS` / `PARTNER_CALLS` remain valid, are
 * expanded at READ time by `LEGACY_CAPABILITY_ALIASES`, and are never rewritten.
 * Already-issued JWTs keep working; no data migration exists to go wrong.
 *
 * ═══ TOMBSTONES ════════════════════════════════════════════════════════════
 * A grant string is NEVER renamed or removed — a rename turns a stored grant
 * into a silent revoke (or worse, a silent re-grant). Retired ids go into
 * `RETIRED_ADMIN_GRANTS`. Same pattern as the removed managed-creator tab slug
 * in lib/admin/admin-tabs.ts.
 *
 * ═══ FAIL CLOSED ═══════════════════════════════════════════════════════════
 * Unknown string → dropped. Ungrantable surface → dropped. Orphan action →
 * dropped. Unclaimed /admin path → full admin only. Hiding a tab or a page
 * shell is USABILITY; every route re-checks for itself.
 */

import { ADMIN_TABS, type AdminTab } from "@/lib/admin/admin-tabs";
import {
  ADMIN_CAPABILITIES,
  type AdminCapability,
  isAdminCapability,
} from "@/lib/admin/capabilities";

// ─── The registry ────────────────────────────────────────────────────────────

export type AdminSurfaceGroup = "growth" | "content" | "editors" | "ops" | "money";

type SurfaceDef = {
  readonly label: string;
  readonly group: AdminSurfaceGroup;
  /** Tab slugs this surface owns. May be empty (an API/page-only surface). */
  readonly tabs: readonly AdminTab[];
  /** `/admin` pathname PREFIXES this surface owns. */
  readonly paths: readonly string[];
  /** Nested action suffixes. May be empty. */
  readonly actions: readonly string[];
  /** false ⇒ unstorable, full admin only, forever. */
  readonly grantable: boolean;
};

/**
 * Every admin surface. Declaration order is the order the grant screen lists
 * them in and the order `sanitizeGrants` returns them in.
 */
export const ADMIN_SURFACES = {
  stats: {
    label: "Stats",
    group: "growth",
    tabs: ["stats"],
    paths: [],
    actions: [],
    grantable: true,
  },
  manage: {
    label: "Users & brands",
    group: "growth",
    tabs: ["manage"],
    paths: [],
    // credits     — grant/refund real credits (1 credit = $1).
    // destructive — delete a user/brand, change a plan, set trial days.
    //
    // ⚠️ `impersonate` IS DELIBERATELY GONE (retired 2026-08-27, tombstoned in
    // RETIRED_ADMIN_GRANTS). It was a grant that did nothing but mint audit
    // rows: /api/admin/impersonate admitted the holder and wrote a real
    // AdminImpersonationSession row plus a signed cookie, but EVERY consumer
    // of that cookie re-checks the actor's DB `adminRole === "ADMIN"`, so the
    // act-as swap never happened. Fail-closed, but dishonest — the grant
    // screen advertised a power nobody could use. Impersonation is the
    // highest-blast-radius admin action there is, so the honest resolution is
    // full-admin-only, not wiring a scoped path into it.
    actions: ["credits", "destructive"],
    grantable: true,
  },
  campaigns: {
    label: "UGC Deals",
    group: "growth",
    tabs: ["campaigns"],
    paths: [],
    actions: [],
    grantable: true,
  },
  // ⛔ RETIRED 2026-10-21 with boosted posting. Kept (grant strings are never
  // removed — see TOMBSTONES) but with no tab and never offered: see
  // RETIRED_ADMIN_SURFACES.
  "boosted-accounts": {
    label: "Boosted Accounts",
    group: "ops",
    tabs: [],
    paths: [],
    actions: ["attach", "unboost"],
    grantable: true,
  },
  "partner-calls": {
    label: "Partner Calls",
    group: "ops",
    tabs: [],
    paths: [],
    actions: [],
    grantable: true,
  },
  /**
   * ⚠️ NOT GRANTABLE, AND THAT IS THE SECURITY BOUNDARY OF THE WHOLE FEATURE.
   * A scoped admin that could reach the grant screen could grant itself every
   * surface, which makes scoping decorative. `page:admins` is deliberately
   * absent from ADMIN_GRANTS, so it is unstorable even from curl.
   */
  admins: {
    label: "Admins",
    group: "ops",
    tabs: ["admins"],
    paths: [],
    actions: [],
    grantable: false,
  },
  settings: {
    label: "Settings",
    group: "ops",
    tabs: ["settings"],
    paths: [],
    // The Settings tab is ONE route with ONE whole-form save, so page-level
    // gating is meaningless there — every field is action-gated instead.
    // See lib/admin/settings-permissions.ts.
    actions: ["ops", "security", "payouts"],
    grantable: true,
  },
  referrals: {
    label: "Referrals",
    group: "money",
    tabs: ["referrals"],
    paths: [],
    actions: [],
    grantable: true,
  },
  costs: {
    label: "Costs",
    group: "money",
    tabs: ["costs"],
    paths: [],
    actions: [],
    grantable: true,
  },
  invoices: {
    label: "Invoices",
    group: "money",
    tabs: ["invoices"],
    paths: [],
    // send — finalizes AND emails a real Stripe invoice. Irreversible outbound
    // charge; separate from the seat-price field that sits beside it.
    actions: ["send"],
    grantable: true,
  },
  /** Financial planning only. This surface is intentionally full-admin-only. */
  "credit-calculator": {
    label: "Credit Calculator",
    group: "money",
    tabs: ["credit-calculator"],
    paths: ["/admin/credits/calculator"],
    actions: [],
    grantable: false,
  },
  "inspiration-content": {
    label: "Inspiration",
    group: "content",
    tabs: ["inspiration-content"],
    paths: [],
    actions: [],
    grantable: true,
  },
  "portfolio-builder": {
    label: "Portfolio Builder",
    group: "content",
    tabs: ["portfolio-builder"],
    // The two standalone duplicate pages. NOT dead — lib/creator/api-prefixes.ts
    // references them — so they are gated here rather than deleted.
    paths: ["/admin/portfolios", "/admin/portfolio-brands"],
    actions: [],
    grantable: true,
  },
  editors: {
    label: "Editors",
    group: "editors",
    tabs: ["editors"],
    paths: [],
    // payout — settles an editor withdrawal request (money leaves, the editor
    // is emailed) and sends an editor earning down a Wise/PayPal rail. The
    // page grant alone is the READ half: the earnings table, the withdrawal
    // queue, the tax-form status. Escrow and Invoices both got this split;
    // Editors is the third money surface and was missed.
    actions: ["payout"],
    grantable: true,
  },
  /**
   * THREE tabs, ONE surface, deliberately. editor-course / editor-roadmap /
   * editor-resources are bare re-exports of the community builders and share a
   * SINGLE authorization boundary (`resolvePlatformOrgForAdmin` in
   * lib/community/auth.ts). Splitting them into three grants would be a lie:
   * a grant on any one reaches all three.
   */
  "editor-training": {
    label: "Editor course, roadmap & resources",
    group: "editors",
    tabs: ["editor-course", "editor-roadmap", "editor-resources"],
    paths: [],
    actions: [],
    grantable: true,
  },
  "creator-roadmap": {
    label: "Creator Roadmap",
    group: "content",
    tabs: ["creator-roadmap"],
    paths: [],
    actions: [],
    grantable: true,
  },
  "system-health": {
    label: "System Health",
    group: "ops",
    tabs: ["system-health"],
    paths: [],
    actions: [],
    grantable: true,
  },
  "edit-jobs": {
    label: "Edit jobs",
    group: "editors",
    tabs: ["edit-jobs"],
    paths: [],
    actions: [],
    grantable: true,
  },
  /**
   * The highest-risk surface in the panel. `escrow.adjust` is the documented
   * break-glass (it raises
   * API_ADMIN_ESCROW_ADJUST on every use) plus freeze/unfreeze/debt-repay.
   */
  escrow: {
    label: "Escrow",
    group: "money",
    tabs: ["escrow"],
    paths: ["/admin/escrow"],
    actions: ["adjust"],
    grantable: true,
  },
  /** Admin-only refresh-tag routes that belong to no tab and no page. */
  "refresh-tags": {
    label: "Refresh tags",
    group: "ops",
    tabs: [],
    paths: [],
    actions: [],
    grantable: true,
  },
} as const satisfies Record<string, SurfaceDef>;

export type AdminSurfaceId = keyof typeof ADMIN_SURFACES;

export const ADMIN_SURFACE_IDS = Object.keys(ADMIN_SURFACES) as AdminSurfaceId[];

/**
 * Every grant string. `page:` grants first in registry order, then every
 * action in surface order.
 *
 * ⚠️ `page:admins` IS ABSENT. The design doc's "19 pages + 10 actions = 29"
 * counted the ungrantable Admins surface; the security rule (no grant may ever
 * unlock the grant screen) wins over the arithmetic, so the real count is 28.
 */
export const ADMIN_GRANTS: readonly AdminGrant[] = [
  ...ADMIN_SURFACE_IDS.filter((id) => ADMIN_SURFACES[id].grantable).map(
    (id) => `page:${id}` as AdminGrant,
  ),
  ...ADMIN_SURFACE_IDS.flatMap((id) =>
    ADMIN_SURFACES[id].actions.map((a) => `${id}.${a}` as AdminGrant),
  ),
];

/**
 * Grant strings that once existed and must never be reused for something else.
 * Empty today; a retired id goes here, it never just disappears.
 */
export const RETIRED_ADMIN_GRANTS: readonly string[] = [
  // Retired 2026-08-27. See the `manage` surface comment: it admitted a scoped
  // admin to POST /api/admin/impersonate, which wrote an audit row and set a
  // cookie that no consumer would ever honour for a non-full admin. Never
  // reuse this string for anything else — a stored copy must keep meaning
  // "nothing", not silently become a different power.
  "manage.impersonate",
];

// ─── Types ───────────────────────────────────────────────────────────────────

export type AdminGrant =
  | `page:${AdminSurfaceId}`
  | "manage.credits"
  | "manage.destructive"
  | "boosted-accounts.attach"
  | "boosted-accounts.unboost"
  | "settings.ops"
  | "settings.security"
  | "settings.payouts"
  | "invoices.send"
  | "editors.payout"
  | "escrow.adjust";

// ─── Labels (total record — tsc forces an entry for every new grant) ──────────

export const ADMIN_GRANT_LABELS: Record<AdminGrant, string> = {
  "page:stats": "Stats dashboard",
  "page:manage": "Users & brands",
  "page:campaigns": "UGC Deals",
  "page:boosted-accounts": "Boosted Accounts",
  "page:partner-calls": "Partner Calls",
  "page:admins": "Admins (never grantable)",
  "page:settings": "Settings",
  "page:referrals": "Referrals",
  "page:costs": "Costs",
  "page:invoices": "Invoices",
  "page:credit-calculator": "Credit Calculator (never grantable)",
  "page:inspiration-content": "Inspiration",
  "page:portfolio-builder": "Portfolio Builder",
  "page:editors": "Editors",
  "page:editor-training": "Editor course, roadmap & resources",
  "page:creator-roadmap": "Creator Roadmap",
  "page:system-health": "System Health",
  "page:edit-jobs": "Edit jobs",
  "page:escrow": "Escrow",
  "page:refresh-tags": "Refresh tags",
  "manage.credits": "Grant and refund credits",
  "manage.destructive": "Delete accounts, change plans and trials",
  "boosted-accounts.attach": "Attach and detach social accounts",
  "boosted-accounts.unboost": "Take a deal off the boosted rail",
  "settings.ops": "Refresh caps, scraper and schedule settings",
  "settings.security": "Alert recipients, booking links and Discord drops",
  "settings.payouts": "Payout rails, seat price and pay-cycle settings",
  "invoices.send": "Finalize and email a Stripe invoice",
  "editors.payout": "Settle an editor withdrawal and send editor payouts",
  "escrow.adjust": "Adjust, freeze and repay a brand's escrow",
};

/**
 * Moves or configures real money, or reaches a person's account directly.
 * The grant screen keeps these behind a collapsed danger section and arms a
 * confirm when one is newly ticked. `page:settings` is NOT here: the page grant
 * alone renders the tab and writes NOTHING — every field is action-gated.
 */
export const GRANT_IS_SENSITIVE: Record<AdminGrant, boolean> = {
  "page:stats": true, // revenue / MRR tiles
  "page:manage": false,
  "page:campaigns": true, // sets what creators get paid
  "page:boosted-accounts": false,
  "page:partner-calls": false,
  "page:admins": true,
  "page:settings": false,
  "page:referrals": true,
  "page:costs": true,
  "page:invoices": true,
  "page:credit-calculator": true,
  "page:inspiration-content": false,
  "page:portfolio-builder": false,
  "page:editors": true, // editor payouts + W-9 / W-8 tax PII
  "page:editor-training": false,
  "page:creator-roadmap": false,
  "page:system-health": false,
  "page:edit-jobs": false,
  "page:escrow": true,
  "page:refresh-tags": false,
  "manage.credits": true,
  "manage.destructive": true,
  "boosted-accounts.attach": false,
  "boosted-accounts.unboost": false,
  "settings.ops": false,
  "settings.security": true,
  "settings.payouts": true,
  "invoices.send": true,
  "editors.payout": true,
  "escrow.adjust": true,
};

// ─── Presets (code arrays, spelled out — never "all of them") ─────────────────

/**
 * The PARTNER role the owner asked for. Exactly the reach of the three legacy
 * capabilities, so an existing partner account is byte-for-byte unaffected.
 */
export const PARTNER_PRESET: readonly AdminGrant[] = [
  "page:boosted-accounts",
  "boosted-accounts.attach",
  "boosted-accounts.unboost",
  "page:partner-calls",
];

/**
 * Day-to-day support: see who's who, see what's broken, see the edit queue.
 *
 * `page:stats` IS DELIBERATELY ABSENT and stays absent — it is the revenue /
 * MRR dashboard, and `surface-registry.test.ts` correctly refuses any preset
 * containing a grant flagged in `GRANT_IS_SENSITIVE`.
 *
 * That used to leave the Manage tab half-empty (audit H3, 2026-08-28): every
 * list on the screen is read from `GET /api/admin`, which was gated on
 * `page:stats` alone, so a Support admin held the tab and got `stats === null`
 * forever. Fixed in the ROUTE, not here — `app/api/admin/route.ts` now gates on
 * `requireAdminAny(["page:stats", "page:manage"])` and zeroes the money fields
 * for a caller without `page:stats`, exactly as it already narrows
 * `posts.allUsers` for a caller without `page:manage`. The two Create cards
 * (which POST to a `manage.destructive` route and could only ever 403) still
 * do not render for a holder who lacks that action.
 */
export const SUPPORT_PRESET: readonly AdminGrant[] = [
  "page:manage",
  "page:system-health",
  "page:edit-jobs",
  "page:inspiration-content",
];

/** Content operations: the library, the portfolios, the roadmaps, the course. */
export const CONTENT_PRESET: readonly AdminGrant[] = [
  "page:inspiration-content",
  "page:portfolio-builder",
  "page:creator-roadmap",
  "page:editor-training",
];

/**
 * Surfaces that went with boosted posting (2026-10-21). Their grant strings
 * stay valid so stored rows and the retired routes still parse, but the grant
 * screen never offers them and no preset hands them out.
 */
export const RETIRED_ADMIN_SURFACES: ReadonlySet<AdminSurfaceId> = new Set<AdminSurfaceId>([
  "boosted-accounts",
  "partner-calls",
]);

export const ADMIN_GRANT_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly grants: readonly AdminGrant[];
}[] = [
  { id: "support", label: "Support", grants: SUPPORT_PRESET },
  { id: "content", label: "Content", grants: CONTENT_PRESET },
];

// ─── Legacy capability aliases ───────────────────────────────────────────────

/**
 * Read-time expansion of the three pre-existing capability strings.
 *
 * ⚠️ ONE NAMED, ACCEPTED DELTA: today `SOCIAL_ACCOUNTS` alone does NOT unlock
 * `GET /api/admin/campaigns/boosted` (that is `BOOSTED_CAMPAIGNS`). Under the
 * alias it does, because the Boosted Accounts tab cannot render without that
 * list. It is a read-only list of boosted deal ids/names for someone who can
 * already attach accounts to them. The production `adminCapabilities` column
 * held zero non-empty rows when this shipped (the scoped-admin panel was
 * unreachable — see app/admin/page.tsx), so nobody's reach actually widened.
 */
export const LEGACY_CAPABILITY_ALIASES: Record<AdminCapability, readonly AdminGrant[]> = {
  BOOSTED_CAMPAIGNS: ["page:boosted-accounts", "boosted-accounts.unboost"],
  SOCIAL_ACCOUNTS: ["page:boosted-accounts", "boosted-accounts.attach"],
  PARTNER_CALLS: ["page:partner-calls"],
};

// ─── Predicates ──────────────────────────────────────────────────────────────

const GRANT_SET: ReadonlySet<string> = new Set(ADMIN_GRANTS);

/**
 * Is this `User.adminRole` value the FULL admin role?
 *
 * A ONE-LINE HELPER WITH A REASON: route-guard-map.test.ts fails any file under
 * app/api/admin that spells `adminRole === "ADMIN"` itself, because a
 * hand-rolled caller check is the exact bypass class that let two routes skip
 * lib/admin-auth entirely. A route that legitimately inspects a TARGET's role
 * as DATA (can this delete go ahead?) still needs the comparison, so it goes
 * through here rather than being written out at the call site — the guard test
 * keeps its teeth and the honest use has somewhere to live.
 */
export function isFullAdminRole(role: string | null | undefined): boolean {
  return role === "ADMIN";
}

/** Narrowing guard. Anything not in ADMIN_GRANTS is not a grant. */
export function isAdminGrant(value: unknown): value is AdminGrant {
  return typeof value === "string" && GRANT_SET.has(value);
}

/** The surface a grant belongs to. `page:x` → x; `x.y` → x. */
export function surfaceOfGrant(grant: AdminGrant): AdminSurfaceId {
  return (
    grant.startsWith("page:") ? grant.slice(5) : grant.slice(0, grant.indexOf("."))
  ) as AdminSurfaceId;
}

/**
 * THE ONLY READER of a raw `adminCapabilities` value, anywhere.
 *
 *   1. expand legacy capability strings via LEGACY_CAPABILITY_ALIASES
 *   2. drop anything failing isAdminGrant
 *   3. drop any grant whose surface is grantable:false
 *   4. drop any `<surface>.<action>` whose `page:<surface>` is absent
 *   5. de-dupe, return in ADMIN_GRANTS declaration order
 */
export function sanitizeGrants(raw: unknown): AdminGrant[] {
  if (!Array.isArray(raw)) return [];

  const held = new Set<AdminGrant>();
  for (const entry of raw) {
    if (isAdminCapability(entry)) {
      for (const g of LEGACY_CAPABILITY_ALIASES[entry]) held.add(g);
      continue;
    }
    if (isAdminGrant(entry) && ADMIN_SURFACES[surfaceOfGrant(entry)].grantable) {
      held.add(entry);
    }
  }

  // An action with no page grant is an orphan and is dropped. This is what
  // makes "switch the page off" a single edit the owner cannot half-do.
  for (const g of [...held]) {
    if (!g.startsWith("page:") && !held.has(`page:${surfaceOfGrant(g)}` as AdminGrant)) {
      held.delete(g);
    }
  }

  return ADMIN_GRANTS.filter((g) => held.has(g));
}

/** True when this user is a SCOPED admin — holds at least one usable grant. */
export function hasAnyAdminGrant(raw: unknown): boolean {
  return sanitizeGrants(raw).length > 0;
}

/** The surfaces a holder may reach at all (i.e. holds a `page:` grant for). */
export function grantedSurfaces(raw: unknown): AdminSurfaceId[] {
  return sanitizeGrants(raw)
    .filter((g) => g.startsWith("page:"))
    .map((g) => surfaceOfGrant(g));
}

/**
 * Every admin tab slug a scoped admin holding `raw` should see, de-duplicated.
 * DERIVED from the granted surfaces — there is no second tab map to drift.
 * VISIBILITY ONLY: every route behind every tab re-checks for itself.
 */
export function scopedAdminTabs(raw: unknown): AdminTab[] {
  const seen = new Set<AdminTab>();
  for (const id of grantedSurfaces(raw)) {
    for (const tab of ADMIN_SURFACES[id].tabs) seen.add(tab);
  }
  return ADMIN_TABS.filter((t) => seen.has(t));
}

/**
 * Which surface owns an `/admin` pathname, by LONGEST matching prefix.
 * `null` means no surface claims it — and at the wall `null` means FULL ADMIN
 * ONLY, so a new standalone admin page ships gated rather than open.
 */
export function adminSurfaceForPath(pathname: string): AdminSurfaceId | null {
  let best: AdminSurfaceId | null = null;
  let bestLen = -1;
  for (const id of ADMIN_SURFACE_IDS) {
    for (const p of ADMIN_SURFACES[id].paths) {
      if ((pathname === p || pathname.startsWith(`${p}/`)) && p.length > bestLen) {
        best = id;
        bestLen = p.length;
      }
    }
  }
  return best;
}

/** Re-exported so callers need one import. The legacy list is unchanged. */
export { ADMIN_CAPABILITIES, isAdminCapability };
export type { AdminCapability, AdminTab };
