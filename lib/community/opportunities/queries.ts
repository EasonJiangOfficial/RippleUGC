/**
 * lib/community/opportunities/queries.ts — small read helpers for the
 * Opportunities routes (plan §2.7).
 */
import { prisma } from "@/lib/prisma";
import {
  LEADER_OPPORTUNITY_SELECT,
  type LeaderOpportunityRow,
} from "./dto";

/**
 * The community org's Opportunities master toggle. A missing org row →
 * `false` (no community, nothing to show). A missing/null flag on an
 * existing row → `true` (fail OPEN — only an explicit false hides).
 */
export async function getOpportunitiesEnabled(
  communityId: string,
): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: communityId },
    select: { opportunitiesEnabled: true },
  });
  if (!row) return false;
  return row.opportunitiesEnabled !== false;
}

/**
 * Fetch a single opportunity SCOPED to the leader's community — a cross-tenant
 * id (or a genuinely missing row) yields `null`, which the route maps to 404.
 * `communityId` MUST be the session-resolved leader community, never a client
 * value (IDOR, plan §3.3).
 */
export async function findOwnedOpportunity(
  communityId: string,
  opportunityId: string,
): Promise<LeaderOpportunityRow | null> {
  return prisma.communityOpportunity.findFirst({
    where: { id: opportunityId, communityId },
    select: LEADER_OPPORTUNITY_SELECT,
  });
}
