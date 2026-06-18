/**
 * GET /api/community/creators
 *
 * Full member list for the community LEADER, mirroring
 * `app/api/brand/creators/route.ts` but aggregating each member's activity
 * across ALL their campaigns/brands (group by member userId, NOT a single
 * campaignId — the "layer above brands" model / BUG A fix).
 *
 * Each row carries: cross-brand views + videos, connected platforms, the
 * distinct brands the member works with, and read-only earnings METRICS (leader
 * only — never the member-facing path). Guarded by `requireCommunityLeader()`.
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import type { CommunityMemberRowWithEarnings } from "@/lib/community/types";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import {
  getCommunityMemberIds,
  aggregateMembers,
  aggregateMemberEarnings,
} from "../dashboard/aggregate";

/**
 * Leader-facing member row: the money-free cross-brand rollup plus read-only
 * earnings and the member's connected social platforms.
 */
export interface CommunityCreatorRow extends CommunityMemberRowWithEarnings {
  /** Distinct connected platforms (e.g. INSTAGRAM, TIKTOK), sorted. */
  platforms: string[];
  connectedAccountCount: number;
  /** Public marketplace profile link, or null when the member isn't listed. */
  publicProfileUrl: string | null;
}

export interface CommunityCreatorsResponse {
  communityName: string;
  creators: CommunityCreatorRow[];
}

export async function GET() {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const communityName = leader.communityName ?? "Community";
  const memberIds = await getCommunityMemberIds(leader.communityId);

  if (memberIds.length === 0) {
    const empty: CommunityCreatorsResponse = { communityName, creators: [] };
    return NextResponse.json(empty);
  }

  const [rows, earningsByMember, connectedAccounts, profileUrls] = await Promise.all([
    aggregateMembers(memberIds, "all", leader.communityId),
    aggregateMemberEarnings(memberIds),
    prisma.connectedAccount.findMany({
      where: { userId: { in: memberIds }, disconnectedAt: null },
      select: { userId: true, platform: true },
    }),
    getPublicProfileUrls(memberIds),
  ]);

  // Connected platforms + account counts per member.
  const platformsByMember = new Map<
    string,
    { platforms: Set<string>; count: number }
  >();
  for (const acc of connectedAccounts) {
    const entry = platformsByMember.get(acc.userId) ?? {
      platforms: new Set<string>(),
      count: 0,
    };
    entry.platforms.add(acc.platform);
    entry.count += 1;
    platformsByMember.set(acc.userId, entry);
  }

  const creators: CommunityCreatorRow[] = rows.map((row) => {
    const acc = platformsByMember.get(row.creatorId);
    return {
      ...row,
      totalEarnings: earningsByMember.get(row.creatorId) ?? 0,
      platforms: acc ? Array.from(acc.platforms).sort() : [],
      connectedAccountCount: acc?.count ?? 0,
      publicProfileUrl: profileUrls.get(row.creatorId) ?? null,
    };
  });

  const response: CommunityCreatorsResponse = { communityName, creators };
  return NextResponse.json(response);
}
