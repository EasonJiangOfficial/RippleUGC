/**
 * lib/community/opportunities/dto.ts — the SPLIT leader/member selects + the
 * privacy-preserving member mapper (plan §3.2 / §3.3, F8 / CR-16).
 *
 * TWO distinct Prisma selects + mappers so the member wire shape can NEVER carry
 * a foreign poster's identity:
 *
 *   • LEADER_OPPORTUNITY_SELECT — full display fields + moderation/audit fields
 *     + `postedByUserId` (a leader may see the submitter) + `_count.applications`.
 *
 *   • MEMBER_OPPORTUNITY_SELECT — public-safe display fields. It DOES select
 *     `postedByUserId`, but ONLY so the server can derive `isMine`; that raw id
 *     is STRIPPED by {@link mapMemberOpportunity} and is NEVER returned to a
 *     member. The sealed {@link MemberOpportunityDTO} output type has no
 *     `postedByUserId` field at all, so a mapped row cannot leak it (the privacy
 *     test + the "make the DTO emit postedByUserId" mutation-smoke both bind to
 *     that output type). Public-safe means: NO applicant notes, NO other
 *     applicants, NO emails, NO connected-account ids, NO foreign poster id.
 *
 * §3.3 states "MEMBER_OPPORTUNITY_SELECT OMITS postedByUserId" AND "the DTO
 * computes isMine = (row.postedByUserId === memberId)" — literally
 * contradictory (you cannot derive isMine from a field you did not select). This
 * module resolves it the security-first way: the SELECT includes the id
 * server-side (needed to derive isMine), the mapper OUTPUT omits it. See the
 * run-ledger CONCERN.
 */
import { Prisma, type CommunityOpportunityKind, type CommunityOpportunityStatus } from "@prisma/client";

/** Derived status that a query-time-expired OPEN row surfaces as (plan §6). */
export type EffectiveStatus = CommunityOpportunityStatus | "EXPIRED";

/**
 * Read-time outbound-URL boundary for `externalLink` (plan §3.1, codex CX-5 /
 * panel CV-2). Write-time `httpUrlSchema` + the client `isHttpUrl` guard mitigate
 * today, but §3.1 requires EVERY outbound URL re-validated AT READ — the DTO is
 * the last boundary before the wire. Parse with `new URL(...)` (guard the throw)
 * and emit the value ONLY when it is an absolute `http:`/`https:` URL; a
 * `javascript:` / `data:` / `ftp:` / protocol-relative / relative / malformed
 * value becomes `null`. Unlike the members-view `safeOutboundUrl` (which also
 * permits same-origin relative paths), an opportunity link is always an absolute
 * outbound URL, so relative values are rejected too.
 */
export function safeExternalHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? trimmed
    : null;
}

/**
 * An OPEN opportunity whose deadline has passed is "EXPIRED" (derived, NEVER a
 * stored status — the DB row stays OPEN so a leader can reopen it by bumping the
 * deadline). Every other row reports its stored status verbatim.
 */
export function deriveEffectiveStatus(
  status: CommunityOpportunityStatus,
  deadline: Date | null,
  now: Date = new Date(),
): EffectiveStatus {
  if (status === "OPEN" && deadline !== null && deadline.getTime() < now.getTime()) {
    return "EXPIRED";
  }
  return status;
}


/**
 * The client-facing URL for a poster-attached opportunity image.
 *
 * The column stores a STORAGE PATH (or, historically, an absolute URL); the
 * wire carries OUR route instead, exactly as `Campaign.logo` does. Two reasons:
 * a signed bucket link expires while the page is still open, and the route can
 * re-authorize the reader on every fetch. `null` column -> `null` URL, and the
 * UI renders its monogram tile rather than a broken frame.
 */
export function opportunityImageUrl(
  id: string,
  imageUrl: string | null,
): string | null {
  return imageUrl ? `/api/community/opportunities/${id}/image` : null;
}

/* -------------------------------------------------------------------------- */
/* LEADER select + mapper (full — may see the submitter)                       */
/* -------------------------------------------------------------------------- */

export const LEADER_OPPORTUNITY_SELECT = {
  id: true,
  communityId: true,
  postedByUserId: true,
  title: true,
  description: true,
  niches: true,
  videoType: true,
  bonuses: true,
  payRange: true,
  deadline: true,
  slots: true,
  externalLink: true,
  imageUrl: true,
  kind: true,
  status: true,
  closeReason: true,
  openedAt: true,
  moderatedAt: true,
  moderatedByUserId: true,
  closedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { applications: true } },
} satisfies Prisma.CommunityOpportunitySelect;

export type LeaderOpportunityRow = Prisma.CommunityOpportunityGetPayload<{
  select: typeof LEADER_OPPORTUNITY_SELECT;
}>;

export interface LeaderOpportunityDTO {
  id: string;
  communityId: string;
  postedByUserId: string | null;
  title: string;
  description: string | null;
  niches: string[];
  videoType: string | null;
  bonuses: string | null;
  payRange: string | null;
  deadline: Date | null;
  slots: number | null;
  externalLink: string | null;
  imageUrl: string | null;
  kind: CommunityOpportunityKind;
  status: CommunityOpportunityStatus;
  closeReason: string | null;
  openedAt: Date | null;
  moderatedAt: Date | null;
  moderatedByUserId: string | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  applicationCount: number;
  effectiveStatus: EffectiveStatus;
}

/** Map a leader-selected row to its wire DTO (adds effectiveStatus + count). */
export function mapLeaderOpportunity(
  row: LeaderOpportunityRow,
  now: Date = new Date(),
): LeaderOpportunityDTO {
  return {
    id: row.id,
    communityId: row.communityId,
    postedByUserId: row.postedByUserId,
    title: row.title,
    description: row.description,
    niches: row.niches,
    videoType: row.videoType,
    bonuses: row.bonuses,
    payRange: row.payRange,
    deadline: row.deadline,
    slots: row.slots,
    externalLink: safeExternalHttpUrl(row.externalLink),
    imageUrl: opportunityImageUrl(row.id, row.imageUrl),
    kind: row.kind,
    status: row.status,
    closeReason: row.closeReason,
    openedAt: row.openedAt,
    moderatedAt: row.moderatedAt,
    moderatedByUserId: row.moderatedByUserId,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    applicationCount: row._count.applications,
    effectiveStatus: deriveEffectiveStatus(row.status, row.deadline, now),
  };
}

/* -------------------------------------------------------------------------- */
/* MEMBER select + mapper (public-safe — never a foreign poster id)            */
/* -------------------------------------------------------------------------- */

/**
 * Public-safe member select. `postedByUserId` is selected for the SERVER ONLY —
 * {@link mapMemberOpportunity} derives `isMine` from it and DROPS it. NEVER
 * return a raw MEMBER_OPPORTUNITY_SELECT row to a member without mapping it
 * first; the mapper is the privacy boundary.
 */
export const MEMBER_OPPORTUNITY_SELECT = {
  id: true,
  title: true,
  description: true,
  niches: true,
  videoType: true,
  bonuses: true,
  payRange: true,
  deadline: true,
  slots: true,
  externalLink: true,
  imageUrl: true,
  kind: true,
  status: true,
  createdAt: true,
  // Server-side ONLY — stripped by mapMemberOpportunity; never on the wire.
  postedByUserId: true,
} satisfies Prisma.CommunityOpportunitySelect;

export type MemberOpportunityRow = Prisma.CommunityOpportunityGetPayload<{
  select: typeof MEMBER_OPPORTUNITY_SELECT;
}>;

/**
 * The SEALED member wire shape. There is intentionally NO `postedByUserId` field
 * — a member only ever learns `isMine`. Adding `postedByUserId` here would break
 * the privacy invariant (and the mutation-smoke that asserts it).
 */
export interface MemberOpportunityDTO {
  id: string;
  title: string;
  description: string | null;
  niches: string[];
  videoType: string | null;
  bonuses: string | null;
  payRange: string | null;
  deadline: Date | null;
  slots: number | null;
  externalLink: string | null;
  imageUrl: string | null;
  kind: CommunityOpportunityKind;
  status: CommunityOpportunityStatus;
  createdAt: Date;
  /** True IFF the viewer authored this row (their own PENDING/REJECTED referral). */
  isMine: boolean;
  effectiveStatus: EffectiveStatus;
}

/**
 * Map a member-selected row to the public-safe member DTO. Derives `isMine`
 * server-side from the selected-but-not-exposed `postedByUserId`, then omits
 * that id from the output. A tombstoned poster (`postedByUserId === null`) is
 * never anyone's `isMine`.
 */
export function mapMemberOpportunity(
  row: MemberOpportunityRow,
  viewerUserId: string,
  now: Date = new Date(),
): MemberOpportunityDTO {
  const isMine = row.postedByUserId !== null && row.postedByUserId === viewerUserId;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    niches: row.niches,
    videoType: row.videoType,
    bonuses: row.bonuses,
    payRange: row.payRange,
    deadline: row.deadline,
    slots: row.slots,
    externalLink: safeExternalHttpUrl(row.externalLink),
    imageUrl: opportunityImageUrl(row.id, row.imageUrl),
    kind: row.kind,
    status: row.status,
    createdAt: row.createdAt,
    isMine,
    effectiveStatus: deriveEffectiveStatus(row.status, row.deadline, now),
  };
}
