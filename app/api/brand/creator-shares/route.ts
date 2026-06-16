/**
 * GET /api/brand/creator-shares
 *
 * All-time, per-CREATOR rollups for the brand dashboard's creator-share donut
 * band ("Top 10 Creators + Others"): de-duped video counts + total views,
 * raw engagement (likes + comments), and RAW per-platform views — Instagram,
 * TikTok, YouTube AND Facebook. The client ranks Top 10 + Others per metric
 * and hides a platform's card when `postsByPlatform` reads 0 for it.
 *
 * Query params mirror the Overview selector:
 *   - `range`: "all" | "day" | "week" | "month" | "cycle" | "custom"
 *   - `start`/`end`: required for a valid custom window.
 *   - `cycleId`: required for a cycle window.
 * No params stays all-time for back-compat.
 *
 * Brand scope (#244 leak guard): every post is sourced ONLY from accounts on
 * THIS brand's campaigns (`connectedAccount.campaign.brandId ===
 * brand.brandId`), so a creator shared with another brand never exposes that
 * brand's posts here.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org
 * is rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { aggregateCreatorShares } from "@/lib/community/dashboard/creator-shares";
import { resolveBrandOverviewWindow } from "@/lib/brand/overview-window";
import type { CreatorSharesData } from "@/lib/community/dashboard-types";

/** The serialized creator-shares response. */
export type BrandCreatorSharesApiResponse = CreatorSharesData;

export async function GET(req?: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Re-verify the org sub-type from the DB (the JWT `orgType` may be stale). A
  // COMMUNITY org has its own dashboard; reject it so this stays brand-only.
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }

  const params = req?.nextUrl.searchParams;
  const resolved = await resolveBrandOverviewWindow({
    brandId: brand.brandId,
    rangeParam: params?.get("range") ?? null,
    start: params?.get("start") ?? null,
    end: params?.get("end") ?? null,
    cycleId: params?.get("cycleId") ?? null,
  });
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status },
    );
  }

  const memberIds = await getCommunityMemberIds(brand.brandId);

  if (memberIds.length === 0) {
    const empty: CreatorSharesData = {
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    };
    return NextResponse.json(empty);
  }

  // Identity lookup for the legend labels (name only — the donut legend
  // doesn't render avatars or emails).
  const users = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true },
  });
  const identities = users.map((u) => ({ creatorId: u.id, name: u.name }));

  const data = await aggregateCreatorShares(
    memberIds,
    identities,
    // BRAND scope: pin every post to THIS brand's campaign accounts (#244).
    brand.brandId,
    resolved.window,
  );

  return NextResponse.json(data);
}
