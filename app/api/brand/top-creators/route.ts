/**
 * GET /api/brand/top-creators
 *
 * Focused, paginated, range-filtered TOP CREATORS for the brand analytics
 * dashboard's "Top Creators" section — the creator-level companion to
 * `/api/brand/top-videos`. Ranks the brand's creators by in-range VIEWS for a
 * selectable Day / Week / Month / All / Custom range, mirroring the Top-Videos
 * controls (range tabs + custom date picker + "Show more" pagination), WITHOUT
 * re-aggregating the full dashboard on every tab click.
 *
 * Query params (identical contract to /api/brand/top-videos):
 *   - `range`  : "day" | "week" | "month" | "all" | "custom"  (default "all")
 *   - `start`  : ISO date — only read when range==="custom"
 *   - `end`    : ISO date — only read when range==="custom" (inclusive of its day)
 *   - `offset` : 0-based cursor into the ranked, de-duped list (default 0)
 *   - `limit`  : page size, clamped to [1, TOP_CREATORS_MAX_LIMIT] (default 12)
 *
 * Brand scope (#244 leak guard): every post is sourced ONLY from accounts on THIS
 * brand's campaigns (`connectedAccount.campaign.brandId === brand.brandId`), so a
 * creator shared with another brand never exposes that brand's views here. Views
 * are de-duped per UnifiedVideo.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org is
 * rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import {
  aggregateTopCreators,
  TOP_CREATORS_DEFAULT_LIMIT,
  TOP_CREATORS_MAX_LIMIT,
} from "@/lib/community/dashboard/top-creators";
import type { TopCreatorsPage } from "@/lib/community/dashboard-types";

/** Range preset; unknown values fall back to the all-time default. */
const rangeSchema = z
  .enum(["day", "week", "month", "all", "custom"])
  .catch("all");

/** The serialized paginated top-creators response. */
export type BrandTopCreatorsApiResponse = TopCreatorsPage;

export async function GET(req: NextRequest) {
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

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const start = params.get("start");
  const end = params.get("end");

  // Custom range MUST carry a well-formed, non-inverted window — identical guard
  // to /api/brand/top-videos. A missing/non-ISO/NaN or inverted bound would
  // silently degrade to a one-sided or all-time broad scan, so reject with 400
  // BEFORE aggregating. A same-day pick (start === end) is VALID (the resolver
  // extends end to end-of-day, a real one-day window).
  if (range === "custom") {
    const startMs = start ? Date.parse(start) : NaN;
    const endMs = end ? Date.parse(end) : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      return NextResponse.json(
        {
          error:
            "Custom range requires valid start and end dates with start on or before end",
        },
        { status: 400 },
      );
    }
  }

  // Parse + clamp pagination (missing/NaN → defaults; out-of-range → bounds).
  // A MISSING/empty `limit` must coerce to NaN (→ the default page size), not
  // through `Number(null) === 0` (→ clamped to 1) — the dashboard fetcher
  // omits `limit` and expects the documented default pages.
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(TOP_CREATORS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : TOP_CREATORS_DEFAULT_LIMIT;

  const memberIds = await getCommunityMemberIds(brand.brandId);

  if (memberIds.length === 0) {
    const empty: TopCreatorsPage = {
      creators: [],
      nextOffset: null,
      total: 0,
      range,
    };
    return NextResponse.json(empty);
  }

  // Identity lookup for name + email + avatar (image resolved inside the
  // aggregator; email renders under the name on the ranked row).
  const users = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true, email: true, image: true },
  });
  const identities = users.map((u) => ({
    creatorId: u.id,
    name: u.name,
    email: u.email,
    image: u.image,
  }));

  const page = await aggregateTopCreators(
    memberIds,
    identities,
    { range, start, end, offset, limit },
    // BRAND scope: pin every post to THIS brand's campaign accounts (#244).
    brand.brandId,
  );

  return NextResponse.json(page);
}
