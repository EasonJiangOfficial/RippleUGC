/**
 * The ONE creator-roster ROW contract — shared by BOTH roster APIs.
 *
 * GET /api/brand/creators and GET /api/community/creators are the same
 * feature, so they return the SAME row shape. Before this module they were
 * mirror images of each other (brand: email/username/joinedAt/totalPaid/
 * publicProfileUrl and no about/handles/portfolio/deals; community: exactly the
 * inverse), which is what kept the two roster CONTAINERS forked: neither one
 * could render the other's data. A payload difference is an implementation
 * constraint, not a product decision — so the payloads were converged and the
 * container followed (components/org/OrgCreatorsRoster).
 *
 * ─── The two lens asymmetries, both deliberate and both named here ──────────
 *  1. MONEY ({@link BRAND_ONLY_MONEY_FIELDS}). `totalPaid` and
 *     `payableViews` (CPM's denominator) are the ONLY keys that may be absent
 *     from the community payload: the community roster is
 *     money-free by design (CR-8). The community lens must never populate it,
 *     and the shared roster hides every money affordance unless the page opts
 *     in with `showEarnings`.
 *  2. EMAIL. `email` is a KEY on both sides (so the shape is genuinely one
 *     shape) but the community lens never fills it — it emits `null`. That is
 *     not an implementation constraint: it is the same recorded product
 *     decision the community creator-DETAIL route already enforces ("NO email —
 *     the community lens shows name/handle/metrics only … never PII like
 *     email", app/api/community/creators/[id]/route.ts). A community leader who
 *     needs a member's address gets it from the leader-only
 *     /api/community/creators/[id]/info endpoint, which is shared verbatim with
 *     the brand sibling.
 * Anything else that appears on one roster and not the other is a parity gap,
 * not an exception — and __tests__/components/CreatorsRosterParity.component.test.tsx
 * fails on it.
 *
 * Pure data + pure helpers: no Prisma, no React, no server-only imports, so
 * both routes AND the client roster can read the same types.
 */
import type { TrackerFieldsPayload } from "@/lib/org/tracker";
import type { LatestProgressLogEntryPayload } from "@/lib/org/progress-log";

/** One connected-account handle chip on a roster row. */
export interface OrgRosterAccount {
  platform: string;
  /** Bare handle, no "@". */
  username: string;
  /** Server-resolved public profile link (new tab), or null when none is safe. */
  profileUrl: string | null;
}

/** One active campaign x brand pairing surfaced as a "deal" chip. */
export interface OrgRosterDeal {
  campaignName: string;
  brandName: string;
}

/** Creator-written headline/bio (marketplace fallback applied server-side). */
export interface OrgRosterAbout {
  headline: string | null;
  bio: string | null;
}

/** Org-assigned member status (BrandMembership.statusId). */
export interface OrgRosterStatus {
  id: string;
  label: string;
  color: string;
}

/**
 * One roster row. Emitted verbatim by both roster routes and consumed verbatim
 * by the shared roster component.
 */
export interface OrgRosterCreator {
  /**
   * The member's user id. `id` and `creatorId` carry the SAME value under both
   * historical names — the brand payload always called it `id`, the community
   * payload (and the DB column) `creatorId`. Both are emitted so one shape
   * serves both surfaces without a rename ripple; new code reads `id`.
   */
  id: string;
  creatorId: string;
  name: string | null;
  /**
   * BRAND lens only — the community lens emits `null` by product decision (see
   * the module doc). Never assume a non-null value here.
   */
  email: string | null;
  image: string | null;
  /** First non-empty connected-account handle, or null. */
  username: string | null;
  totalViews: number;
  videoCount: number;
  connectedAccountCount: number;
  /** Distinct platforms across {@link accounts}, sorted. */
  platforms: string[];
  /** Per-account handle chips. */
  accounts: OrgRosterAccount[];
  about: OrgRosterAbout;
  /** Single portfolio link (leader-typed URL, else the canonical slug). */
  portfolioUrl: string | null;
  /** Public marketplace profile link, or null when the creator isn't listed. */
  publicProfileUrl: string | null;
  /** Currently-active deal chips, scoped to what THIS org may see. */
  deals: OrgRosterDeal[];
  /** ISO membership join date — also the canonical ranking's final tie-break. */
  joinedAt: string;
  status: OrgRosterStatus | null;
  tracker: TrackerFieldsPayload;
  latestEntry: LatestProgressLogEntryPayload | null;
  /**
   * MONEY — BRAND lens only (CR-8). The key is ABSENT (not zero, not null) on
   * the community payload. See {@link BRAND_ONLY_MONEY_FIELDS}.
   */
  totalPaid?: number;
  /**
   * MONEY-ADJACENT — BRAND lens only. Views on THIS brand's own campaigns
   * (the payable lens), the denominator of the roster CPM. `totalViews` is the
   * DISPLAY lens and also counts unassigned / personal-campaign reach the
   * brand never paid for, so CPM must not divide by it.
   */
  payableViews?: number;
}

/**
 * The roster payload key(s) that carry MONEY, and therefore the only keys the
 * community payload is allowed to omit. Named once, here, next to the shape —
 * the parity guard reads it rather than hard-coding an allowlist, so widening
 * the exception is a deliberate edit to this contract.
 *
 * Column-level sibling: `BRAND_ONLY_MONEY_COLUMNS` in lib/org/creator-sort.ts
 * (CPM is derived from `totalPaid` / `payableViews`, so it is a column, not a
 * payload field).
 */
export const BRAND_ONLY_MONEY_FIELDS = ["totalPaid", "payableViews"] as const;

/**
 * Reject a stored URL that is not a safe outbound link at READ time. Legacy
 * rows may hold `javascript:`/`data:` values; those are dropped (returned as
 * null), never emitted as a live href. Accepts:
 *   - a same-origin relative path (single leading "/", not protocol-relative
 *     "//" or a "/\" backslash trick), e.g. the canonical `/portfolio/<slug>`;
 *   - an absolute http(s) URL.
 * Everything else -> null.
 *
 * Shared by both routes: this used to live inside the community route only, so
 * the brand roster had no equivalent gate the day it started emitting stored
 * portfolio URLs.
 */
export function safeOutboundUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("/")) {
    // Reject protocol-relative ("//host") and backslash ("/\") tricks.
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    return trimmed;
  }
  try {
    const proto = new URL(trimmed).protocol;
    return proto === "https:" || proto === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}

/** Everything one roster row is built from, as either lens can supply it. */
export interface OrgRosterRowInput {
  creatorId: string;
  name: string | null;
  /** BRAND lens only — the community lens passes null (product decision). */
  email: string | null;
  /** Already resolved to a renderable URL by the caller. */
  image: string | null;
  /** Membership join date; a missing one degrades to the epoch, never throws. */
  joinedAt: Date | string | null | undefined;
  totalViews: number;
  videoCount: number;
  /** Every account THIS org's lens may show for the member. */
  accounts: readonly OrgRosterAccount[];
  about: OrgRosterAbout;
  /**
   * Portfolio-link candidates, most-preferred first (e.g. the leader-typed
   * membership URL, then the creator's canonical marketplace slug). EVERY
   * candidate is re-validated through {@link safeOutboundUrl}; the first
   * survivor wins, else null.
   */
  portfolioUrlCandidates: readonly (string | null | undefined)[];
  publicProfileUrl: string | null;
  deals: readonly OrgRosterDeal[];
  status: OrgRosterStatus | null;
  tracker: TrackerFieldsPayload;
  latestEntry: LatestProgressLogEntryPayload | null;
  /**
   * MONEY — pass ONLY from the brand lens. Leave `undefined` on the community
   * lens and the key is omitted from the emitted row entirely.
   */
  totalPaid?: number;
  /** MONEY-ADJACENT — brand lens only, like `totalPaid`. */
  payableViews?: number;
}

/** ISO string for a Date / ISO string / missing value. Never throws. */
function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? new Date(0).toISOString()
      : value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime())
      ? new Date(0).toISOString()
      : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

/**
 * Build ONE roster row. Both routes call this, which is what makes "the two
 * payloads have the same keys" true by construction rather than by review.
 *
 * Per-row safety: nothing in here throws on bad stored data — an unsafe
 * portfolio URL is dropped, a missing/invalid join date degrades to the epoch,
 * a blank handle is skipped. One bad row must never 500 a whole roster.
 */
export function buildOrgRosterRow(
  input: OrgRosterRowInput,
): OrgRosterCreator {
  const accounts = input.accounts.map((a) => ({
    platform: a.platform,
    username: a.username ?? "",
    profileUrl: safeOutboundUrl(a.profileUrl),
  }));
  const platforms = Array.from(new Set(accounts.map((a) => a.platform))).sort();
  const username =
    accounts.find((a) => a.username.trim() !== "")?.username ?? null;

  let portfolioUrl: string | null = null;
  for (const candidate of input.portfolioUrlCandidates) {
    const safe = safeOutboundUrl(candidate);
    if (safe) {
      portfolioUrl = safe;
      break;
    }
  }

  // EVERY optional value is normalised to `null`/`0` rather than left
  // `undefined`: `JSON.stringify` DROPS undefined properties, so an upstream
  // select that forgot a column would silently delete a KEY from one lens's
  // payload — the exact structural drift this contract exists to prevent.
  const row: OrgRosterCreator = {
    id: input.creatorId,
    creatorId: input.creatorId,
    name: input.name ?? null,
    email: input.email ?? null,
    image: input.image ?? null,
    username,
    totalViews: input.totalViews ?? 0,
    videoCount: input.videoCount ?? 0,
    connectedAccountCount: accounts.length,
    platforms,
    accounts,
    about: {
      headline: input.about?.headline ?? null,
      bio: input.about?.bio ?? null,
    },
    portfolioUrl,
    publicProfileUrl: safeOutboundUrl(input.publicProfileUrl),
    deals: input.deals.map((d) => ({
      campaignName: d.campaignName,
      brandName: d.brandName,
    })),
    joinedAt: toIso(input.joinedAt),
    status: input.status ?? null,
    tracker: input.tracker,
    latestEntry: input.latestEntry ?? null,
  };

  // MONEY is the one key that may be absent: only the brand lens passes it, so
  // the community payload never even carries the property (CR-8).
  if (input.totalPaid !== undefined) row.totalPaid = input.totalPaid;
  if (input.payableViews !== undefined) row.payableViews = input.payableViews;

  return row;
}
