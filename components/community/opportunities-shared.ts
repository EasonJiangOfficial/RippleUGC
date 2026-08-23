/**
 * Client-safe wire types + pure helpers for the community Opportunities UI.
 *
 * IMPORTANT: this module is imported by "use client" components, so it MUST
 * stay free of any server-only import (no @/lib/prisma, no Prisma value import,
 * no @/lib/community/opportunities/* DTOs). These are hand-written mirrors of
 * the API's JSON shapes — data reaches the client via `fetch` only. Keeping
 * them local is deliberate: a server-only import leaking into a client bundle
 * fails at `next build` (not at tsc).
 */

export type OpportunityKind = "OPPORTUNITY" | "REFERRAL";
export type OpportunityStatus = "OPEN" | "PENDING" | "CLOSED" | "REJECTED";
export type EffectiveStatus = "OPEN" | "PENDING" | "CLOSED" | "REJECTED" | "EXPIRED";
export type CloseReason = "MANUAL" | "FULL" | null;
export type ApplicationStatus = "PENDING" | "ACCEPTED" | "DECLINED";

/** A row on the LEADER board (GET /api/community/opportunities). */
export interface LeaderOpp {
  id: string;
  communityId: string;
  postedByUserId: string | null;
  title: string;
  description: string | null;
  niches: string[];
  videoType: string | null;
  bonuses: string | null;
  payRange: string | null;
  deadline: string | null;
  slots: number | null;
  externalLink: string | null;
  /** Route URL for the poster-attached image, or null. See MemberOpp. */
  imageUrl: string | null;
  kind: OpportunityKind;
  status: OpportunityStatus;
  closeReason: CloseReason;
  // Timestamps are ISO strings; the event ones are null until the event fires.
  openedAt: string | null;
  moderatedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  applicationCount: number;
  effectiveStatus: EffectiveStatus;
}

export interface LeaderCounts {
  open: number;
  pending: number;
  closed: number;
  rejected: number;
}

export interface LeaderListResponse {
  opportunities: LeaderOpp[];
  counts: LeaderCounts;
  nextCursor: string | null;
}

/** One application in the leader's per-opportunity applications drawer. */
export interface LeaderApplication {
  id: string;
  status: ApplicationStatus;
  note: string | null;
  decidedAt: string | null;
  createdAt: string;
  applicant: { name: string | null; image: string | null } | null;
}

export interface LeaderApplicationsResponse {
  applications: LeaderApplication[];
  nextCursor: string | null;
}

/** A row on the MEMBER browse view. Note: NO postedByUserId on this wire. */
export interface MemberOpp {
  id: string;
  title: string;
  description: string | null;
  niches: string[];
  videoType: string | null;
  bonuses: string | null;
  payRange: string | null;
  deadline: string | null;
  slots: number | null;
  externalLink: string | null;
  /**
   * The poster-attached image, as OUR route URL
   * (`/api/community/opportunities/<id>/image`) — never a signed bucket link,
   * so the client never holds a URL that expires while the page is open. Null
   * when no image was attached; the UI renders a monogram tile, not a gap.
   */
  imageUrl: string | null;
  kind: OpportunityKind;
  status: OpportunityStatus;
  createdAt: string;
  isMine: boolean;
  effectiveStatus: EffectiveStatus;
  full: boolean;
  myApplication: { status: ApplicationStatus } | null;
}

export interface MemberListResponse {
  opportunities: MemberOpp[];
  nextCursor: string | null;
}

/**
 * A row on the member's "Applied" list (GET .../opportunities/applications/mine).
 * The nested `opportunity` is the SAME member-opportunity shape as the browse
 * board (mapped through the one `mapMemberOpportunity` boundary, CJ-3) — no
 * foreign `postedByUserId`, ever.
 */
export interface MyApplication {
  id: string;
  status: ApplicationStatus;
  note: string | null;
  decidedAt: string | null;
  createdAt: string;
  opportunity: {
    id: string;
    title: string;
    description: string | null;
    niches: string[];
    videoType: string | null;
    bonuses: string | null;
    payRange: string | null;
    deadline: string | null;
    slots: number | null;
    externalLink: string | null;
    imageUrl: string | null;
    kind: OpportunityKind;
    status: OpportunityStatus;
    createdAt: string;
    isMine: boolean;
    effectiveStatus: EffectiveStatus;
  };
}

export interface MyApplicationsResponse {
  applications: MyApplication[];
  nextCursor: string | null;
}

/** The full create/edit field set. Collected by OpportunityFormModal. */
export interface OpportunityFormValues {
  title: string;
  description: string;
  niches: string[];
  videoType: string;
  payRange: string;
  bonuses: string;
  /** YYYY-MM-DD or "" (from <input type="date">). */
  deadline: string;
  /** kept as a string for the number input; parsed on submit. */
  slots: string;
  externalLink: string;
  kind: OpportunityKind;
}

export const EMPTY_FORM_VALUES: OpportunityFormValues = {
  title: "",
  description: "",
  niches: [],
  videoType: "",
  payRange: "",
  bonuses: "",
  deadline: "",
  slots: "",
  externalLink: "",
  kind: "OPPORTUNITY",
};

/** Defensive: only treat a link as an href if it is an http(s) URL. */
export function isHttpUrl(link: string | null | undefined): link is string {
  if (!link) return false;
  return /^https?:\/\//i.test(link.trim());
}

/**
 * Format a deadline (ISO or YYYY-MM-DD) as e.g. "Jul 20". UTC so the day shown
 * matches the stored date-only value (US zones would otherwise show -1 day).
 */
export function fmtDeadline(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The <input type="date"> value for a deadline (ISO or YYYY-MM-DD → YYYY-MM-DD). */
export function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  // Both "2026-07-20" and "2026-07-20T00:00:00.000Z" slice to the same day.
  return iso.slice(0, 10);
}

/** Leader-side slots label: server sends slots + applicationCount, not `full`. */
export function leaderSlotsLabel(slots: number | null, applicationCount: number): string | null {
  if (slots == null) return null;
  if (applicationCount >= slots) return "Full";
  return `${slots} ${slots === 1 ? "slot" : "slots"}`;
}

/** Member-side slots label: the server already derived `full` for the viewer. */
export function memberSlotsLabel(slots: number | null, full: boolean): string | null {
  if (slots == null) return null;
  if (full) return "Full";
  return `${slots} ${slots === 1 ? "slot" : "slots"}`;
}

/* -------------------------------------------------------------------------- */
/* Compensation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * What a member sees when an opportunity carries no compensation at all.
 * `payRange` is nullable AND free text, so "unspecified" is a real, common
 * state — the card says so rather than rendering an empty gap.
 */
export const COMPENSATION_UNSPECIFIED = "Compensation not specified";

/**
 * COMPENSATION on a CommunityOpportunity is the free-text `payRange` column
 * (`VarChar(120)`, e.g. "$50–$150 / video" — see prisma/schema.prisma and the
 * "Pay range" input in OpportunityFormModal). There is NO numeric/cents money
 * column on this model, so this cannot be a `formatCents`-style formatter;
 * `bonuses` is a SEPARATE free-text perks field (rev share, free product), not
 * the headline rate.
 *
 * Formatting rules (deliberately conservative — never rewrite a poster's copy):
 *   • trim + collapse internal whitespace runs (a pasted "$50   –   $150"
 *     stops rendering as ragged text on a tight card);
 *   • a value that is JUST a number or a number range ("500", "50-150",
 *     "1,000 to 2,500") gets money formatting: `$500`, `$50–$150`,
 *     `$1,000–$2,500` (an en dash, matching the form placeholder);
 *   • anything else (already has a currency symbol, a unit, a "per video", a
 *     non-USD currency, "TBD"…) is passed through verbatim after the trim.
 * Null / undefined / blank → `null` (the caller renders
 * {@link COMPENSATION_UNSPECIFIED}).
 */
export function fmtCompensation(payRange: string | null | undefined): string | null {
  if (!payRange) return null;
  const compact = payRange.trim().replace(/\s+/g, " ");
  if (compact === "") return null;
  const match = /^(\d[\d,]*(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*(\d[\d,]*(?:\.\d+)?))?$/i.exec(
    compact,
  );
  if (!match) return compact;
  const low = usd(match[1]);
  const high = match[2] === undefined ? null : usd(match[2]);
  return high === null ? low : `${low}–${high}`;
}

function usd(raw: string): string {
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return `$${raw}`;
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/* -------------------------------------------------------------------------- */
/* Bonuses + video type — free text that is USUALLY structured                 */
/* -------------------------------------------------------------------------- */

/** One "reach this threshold, earn this payout" row parsed out of `bonuses`. */
export interface BonusTier {
  /** Left of the separator, e.g. "10.0K views". */
  label: string;
  /** Right of the separator, e.g. "$60". */
  value: string;
}

/**
 * The separators a poster actually types between a threshold and its payout.
 * A line is a tier when it carries ONE of these with text on both sides; the
 * FIRST occurrence in the line splits it, so "10.0K views -> $60" splits at the
 * arrow rather than anywhere later.
 */
const BONUS_TIER_LINE = /^(.+?)\s*(?:→|->|=>|:|—|–)\s*(.+)$/;

/**
 * Read a `bonuses` blob as a LIST of tiers, or `null` when it is genuinely
 * prose.
 *
 * `bonuses` is one free-text column, but posters overwhelmingly fill it with a
 * newline-separated payout ladder ("10.0K views → $60"). Rendering that ladder
 * as a paragraph is what the owner saw as a run-on wall; rendering it as one
 * pill per tier is what they asked for.
 *
 * The test is SHAPE, not the field: EVERY non-empty line must parse as
 * `<something> <sep> <something>`. One prose line ("and a free product") makes
 * the whole value prose again, so a mixed blob is never half-pills-half-text.
 */
export function parseBonusTiers(
  bonuses: string | null | undefined,
): BonusTier[] | null {
  if (!bonuses) return null;
  const lines = bonuses
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;

  const tiers: BonusTier[] = [];
  for (const line of lines) {
    const match = BONUS_TIER_LINE.exec(line);
    if (!match) return null;
    tiers.push({ label: match[1].trim(), value: match[2].trim() });
  }
  return tiers;
}

/**
 * `videoType` is a comma-separated set in practice ("Talking head, Skits, Text
 * on Screen"), so it renders as pills like niches rather than as one sentence.
 */
export function splitVideoTypes(videoType: string | null | undefined): string[] {
  if (!videoType) return [];
  return videoType
    .split(",")
    // A poster writing an Oxford list ("Reaction, Listicle, Skit, and Tutorial")
    // would otherwise get a pill that literally reads "and Tutorial".
    .map((value) => value.trim().replace(/^and\s+/i, ""))
    .filter((value) => value.length > 0);
}

/* -------------------------------------------------------------------------- */
/* Member action state (the ONE place the apply/blocked decision is made)      */
/* -------------------------------------------------------------------------- */

/**
 * What the member-facing action row shows for one opportunity. Derived in ONE
 * pure place so the collapsed browse card and the detail modal can NEVER
 * disagree about whether a member may apply.
 *
 *  • `apply`   — the Apply button (opens the application form).
 *  • `applied` — the member already applied; show their application status.
 *  • `blocked` — no apply path; `label` says why.
 */
export type MemberOppAction =
  | { kind: "apply" }
  | { kind: "applied"; status: ApplicationStatus }
  | { kind: "blocked"; label: string };

/**
 * The apply gate. `kind === "apply"` is returned IFF the member is not the
 * poster, has no existing application, the row has room, and its EFFECTIVE
 * status is OPEN — exactly the old inline `applyable` predicate, so a member
 * still cannot reach the application form for something they cannot apply to
 * (the server re-checks all of it under the row lock anyway; this is the UI
 * half). Only the blocked LABELS changed: an expired row now says "Expired"
 * instead of "Closed", and an own post reads as a submission state.
 *
 * Order matters and mirrors the pre-collapse card exactly:
 * existing application → full → own post → expired → non-OPEN → apply.
 */
export function memberOppAction(opp: MemberOpp): MemberOppAction {
  if (opp.myApplication) return { kind: "applied", status: opp.myApplication.status };
  if (opp.full) return { kind: "blocked", label: "Full" };
  if (opp.isMine) {
    // Members can only ever author REFERRALs, so this is the referral
    // moderation lane: PENDING waits on a leader, REJECTED was turned down.
    if (opp.status === "PENDING") return { kind: "blocked", label: "Pending approval" };
    if (opp.status === "REJECTED") return { kind: "blocked", label: "Not approved" };
    return { kind: "blocked", label: "Your post" };
  }
  if (opp.effectiveStatus === "EXPIRED") return { kind: "blocked", label: "Expired" };
  if (opp.effectiveStatus !== "OPEN") return { kind: "blocked", label: "Closed" };
  return { kind: "apply" };
}

/**
 * Build the create/PATCH request body from form values. Empty strings are
 * omitted so the server doesn't 400 on an empty value that fails a URL/length
 * check; niches are always sent as an array. `includeKind` adds the kind field
 * (leader create only — the server ignores it elsewhere).
 */
export function buildOpportunityBody(
  values: OpportunityFormValues,
  opts: { includeKind: boolean },
): Record<string, unknown> {
  const body: Record<string, unknown> = { title: values.title.trim() };
  const desc = values.description.trim();
  if (desc) body.description = desc;
  if (values.niches.length > 0) body.niches = values.niches;
  const videoType = values.videoType.trim();
  if (videoType) body.videoType = videoType;
  const bonuses = values.bonuses.trim();
  if (bonuses) body.bonuses = bonuses;
  const payRange = values.payRange.trim();
  if (payRange) body.payRange = payRange;
  if (values.deadline) body.deadline = values.deadline;
  const slots = values.slots.trim();
  if (slots) {
    const n = Number.parseInt(slots, 10);
    if (Number.isFinite(n)) body.slots = n;
  }
  const link = values.externalLink.trim();
  if (link) body.externalLink = link;
  if (opts.includeKind) body.kind = values.kind;
  return body;
}
