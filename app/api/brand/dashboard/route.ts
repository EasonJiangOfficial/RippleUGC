/**
 * GET /api/brand/dashboard
 *
 * Brand ANALYTICS dashboard — the full, design-forward analytics payload powering
 * the same rich 16-visual surface the community-leader dashboard renders (hero
 * KPIs · trends · creators · campaigns · content), scoped to THIS brand's
 * creators and INCLUDING money (the brand's accrued spend on its creators).
 *
 * A community IS a brand with `orgType === "COMMUNITY"`; a brand has
 * `orgType === "BRAND"`. Both own creators via `BrandMembership` (where
 * `brandId === org.id`). The aggregation core — {@link buildOrgDashboard} — is
 * therefore shared verbatim with `app/api/community/dashboard/route.ts`; this
 * route owns ONLY the brand auth + the BRAND orgType assertion, then points the
 * shared builder at the brand's id + its member creators.
 *
 * Money: the payload includes earnings/spend (hero "Spent" KPI, the earnings
 * trend, per-campaign + per-brand earnings, and each creator's accrued
 * earnings). Unlike the community member-view (metrics-only), a brand pays its
 * creators, so surfacing spend here is correct and intended. Earnings compute on
 * the SAME current-campaign-rate basis as the creator dashboard, so the numbers
 * reconcile with the existing `/brand/payments` payouts surface.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org is
 * rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { resolveHiddenDashboardCards } from "@/lib/org/member-blocks";
import { applyStaffDashboardCardHides } from "@/lib/org/staff-role-visibility";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import {
  buildOrgDashboard,
  type OrgDashboardPayload,
} from "@/lib/dashboard/org-dashboard";

/**
 * Trends/hero window. Hero deltas are fixed at 30d-vs-prior-30d internally;
 * `?window` only widens the trend series (30d default, 90d for the longer view).
 * Unknown values fall back to the 30d default.
 */
const windowSchema = z.enum(["30d", "90d"]).catch("30d");

/** The brand analytics dashboard response (identical shape to the community one). */
export type BrandDashboardApiResponse = OrgDashboardPayload;

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const window: DashboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );

  // Re-verify the org sub-type from the DB (the JWT `orgType` may be stale — see
  // lib/community/auth.ts). A COMMUNITY org has its own dashboard; reject it
  // here so the brand analytics surface stays brand-only.
  const [org, seat] = await Promise.all([
    prisma.user.findUnique({
      where: { id: brand.brandId },
      select: {
        orgType: true,
        brandName: true,
        name: true,
        hiddenMemberBlocks: true,
        hiddenNavItems: true,
      },
    }),
    prisma.brandTeamMember.findUnique({
      where: {
        brandId_userId: {
          brandId: brand.brandId,
          userId: brand.userId,
        },
      },
      select: { role: true },
    }),
  ]);

  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }

  const orgName = org?.brandName ?? org?.name ?? "Brand";

  // BRAND scope: every campaign/post/account/earnings lane is filtered to this
  // brand's OWN campaigns (`Campaign.brandId === brand.brandId`). A creator who
  // belongs to multiple brands only ever exposes THIS brand's data here — never
  // another brand's campaign names, posts, views, or earnings.
  const response = await buildOrgDashboard(brand.brandId, orgName, window, {
    scope: "brand",
  });

  const hidden = applyStaffDashboardCardHides(
    resolveHiddenDashboardCards(org ?? {}),
    org?.hiddenNavItems,
    brand.userId === brand.brandId ? "OWNER" : seat?.role,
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
