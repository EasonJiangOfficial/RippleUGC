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
