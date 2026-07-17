/**
 * lib/community/opportunities/application-dto.ts — the split application selects
 * + privacy-preserving mappers (plan §3.2/§3.3, F8/C1).
 *
 *   • LEADER_APPLICATION_SELECT — the per-opportunity queue a leader sees:
 *     applicant display identity (name/image ONLY — NEVER email) + note + status.
 *     A tombstoned applicant (applicantId null) renders "Former member".
 *
 *   • MINE_APPLICATION_SELECT — the member's own Applied view. Carries the PARENT
 *     opportunity's public display fields (title/deadline/status/kind) so a
 *     closed/expired parent still renders — but NEVER `postedByUserId`, other
 *     applicants, or any foreign identity (C1).
 */
import { Prisma } from "@prisma/client";
import {
  MEMBER_OPPORTUNITY_SELECT,
  mapMemberOpportunity,
  type MemberOpportunityDTO,
} from "./dto";

/* -------------------------------------------------------------------------- */
/* Leader queue                                                                */
/* -------------------------------------------------------------------------- */

export const LEADER_APPLICATION_SELECT = {
  id: true,
  status: true,
  note: true,
  decidedAt: true,
  createdAt: true,
  applicant: { select: { id: true, name: true, image: true } },
} satisfies Prisma.CommunityOpportunityApplicationSelect;

export type LeaderApplicationRow = Prisma.CommunityOpportunityApplicationGetPayload<{
  select: typeof LEADER_APPLICATION_SELECT;
}>;

export interface LeaderApplicationDTO {
  id: string;
  status: string;
  note: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  /** Approved identity fields only; null → tombstoned "Former member". */
  applicant: { name: string | null; image: string | null } | null;
}

export function mapLeaderApplication(
  row: LeaderApplicationRow,
): LeaderApplicationDTO {
  return {
    id: row.id,
    status: row.status,
    note: row.note,
    decidedAt: row.decidedAt,
    createdAt: row.createdAt,
    applicant: row.applicant
      ? { name: row.applicant.name, image: row.applicant.image }
      : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Member "my applications"                                                    */
/* -------------------------------------------------------------------------- */

// CJ-3 / codex CX-3: the nested opportunity is selected with the SAME
// MEMBER_OPPORTUNITY_SELECT the browse board uses, so there is ONE member-facing
// projection. `mapMineApplication` then delegates that opportunity to the single
// `mapMemberOpportunity` boundary — the ONLY strip for member-facing opportunity
// data (§3.3). A future field added to the member select is validated/stripped in
// exactly one place instead of leaking through a second ad-hoc allowlist.
export const MINE_APPLICATION_SELECT = {
  id: true,
  status: true,
  note: true,
  decidedAt: true,
  createdAt: true,
  opportunity: { select: MEMBER_OPPORTUNITY_SELECT },
} satisfies Prisma.CommunityOpportunityApplicationSelect;

export type MineApplicationRow = Prisma.CommunityOpportunityApplicationGetPayload<{
  select: typeof MINE_APPLICATION_SELECT;
}>;

export interface MineApplicationDTO {
  id: string;
  status: string;
  note: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  /** The parent opportunity, mapped through the ONE member boundary. */
  opportunity: MemberOpportunityDTO;
}

export function mapMineApplication(
  row: MineApplicationRow,
  viewerUserId: string,
  now: Date = new Date(),
): MineApplicationDTO {
  return {
    id: row.id,
    status: row.status,
    note: row.note,
    decidedAt: row.decidedAt,
    createdAt: row.createdAt,
    // The mandated single member-opportunity strip (postedByUserId dropped,
    // externalLink re-validated as http(s), effectiveStatus derived).
    opportunity: mapMemberOpportunity(row.opportunity, viewerUserId, now),
  };
}
