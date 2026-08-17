/**
 * GET /api/community/dashboard
 *
 * Community LEADER dashboard — the redesigned, design-forward payload powering
 * the 16 visuals. Aggregated across ALL member campaigns/brands (the "layer
 * above brands" model — group by member `userId`, never a single `campaignId`;
 * this is the BUG A fix). Views/videos source from `PlatformPost` (every synced
 * post across each member's CONNECTED ACCOUNTS), NOT just Ripple-posted
 * `ScheduledPost`.
 *
 * The aggregation core is the org-agnostic {@link buildOrgDashboard} — the SAME
 * builder the brand analytics dashboard uses (a community is a BRAND-role org
 * with `orgType === "COMMUNITY"`; both own creators via `BrandMembership`). This
 * route owns ONLY the community auth + the COMMUNITY orgType assertion; the data
 * path is shared. See `lib/dashboard/org-dashboard.ts`.
 *
 * Guarded by `requireCommunityLeader()` — a brand-session user whose org
 * `orgType === "COMMUNITY"`. Earnings are read-only METRICS (no payout
 * processing) and NEVER reach the member-facing path. See
 * docs/plans/community-dashboard.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { resolveHiddenDashboardCards } from "@/lib/org/member-blocks";
import { applyStaffDashboardCardHides } from "@/lib/org/staff-role-visibility";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import {
  buildOrgDashboard,
  type OrgDashboardPayload,
} from "@/lib/dashboard/org-dashboard";

/**
 * Trends/hero window. The hero deltas are fixed at 30d-vs-prior-30d internally;
 * `?window` only widens the trend series (30d default, 90d for the longer view).
 * Unknown values fall back to the 30d default.
 */
const windowSchema = z.enum(["30d", "90d"]).catch("30d");

/**
 * Full serialized response — the org-agnostic {@link OrgDashboardPayload} (the
 * foundation `CommunityDashboardData` plus the legacy flat counts + `timeSeries`
 * retained for back-compat with the current page and the existing route tests).
 */
export type CommunityDashboardApiResponse = OrgDashboardPayload;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const window: DashboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );

  const response = await buildOrgDashboard(
    leader.communityId,
    leader.communityName ?? "Community",
    window,
  );

  const [org, seat] = await Promise.all([
    prisma.user.findUnique({
      where: { id: leader.communityId },
      select: { hiddenMemberBlocks: true, hiddenNavItems: true },
    }),
    prisma.brandTeamMember.findUnique({
      where: {
        brandId_userId: {
          brandId: leader.communityId,
          userId: leader.userId,
        },
      },
      select: { role: true },
    }),
  ]);
  const hidden = applyStaffDashboardCardHides(
    resolveHiddenDashboardCards(org ?? {}),
    org?.hiddenNavItems,
    leader.userId === leader.communityId ? "OWNER" : seat?.role,
  );
  const named = [
    "cadence",
    "moneyTrend",
    "engagement",
    "joins",
    "trends",
    "hero",
    "content",
    "leaderboard",
    "ownStats",
    "course",
  ] as const;
  return NextResponse.json({
    ...response,
    hiddenBlocks: [...hidden].filter((key) =>
      (named as readonly string[]).includes(key),
    ),
  });
}
