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
 * The community org's Opportunities master toggle, read fail-CLOSED. A missing
 * row (or a null flag) → `false`, so a data anomaly never leaves the feature
 * silently reachable. Used by the member guard and as a defensive re-check.
 */
export async function getOpportunitiesEnabled(
  communityId: string,
): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: communityId },
    select: { opportunitiesEnabled: true },
  });
  return row?.opportunitiesEnabled ?? false;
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
