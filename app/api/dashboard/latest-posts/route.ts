/**
 * GET /api/dashboard/latest-posts
 *
 * Paginated LATEST POSTS for the CREATOR dashboard — the creator port of
 * `GET /api/brand/latest-posts` / `GET /api/community/latest-posts`: the
 * signed-in creator's PlatformPosts newest-first (`postedAt` desc, `id`
 * tiebreak), NOT de-duped per UnifiedVideo (a video cross-posted to IG +
 * TikTok is two rows by design; the de-duped ranking lives at
 * `/api/dashboard/top-videos`). Powers the SHARED `LatestPostsSection` card
 * mounted on /dashboard (owner correction 2026-07-20: reuse the
 * brand/community sections, rerouted to the signed-in creator) — its first
 * page + "View All" / "Show more" cursor.
 *
 * Query params:
 *   - `offset` : 0-based cursor into the newest-first list (default 0)
 *   - `limit`  : page size, clamped to [1, LATEST_POSTS_MAX_LIMIT] (default 10)
 *
 * Creator scope: memberIds = [the acting user] — their OWN accounts only.
 * Under a leader "View as" session the read is TENANT-BOUND exactly like the
 * rest of /api/dashboard (`connectedAccountScopeWhere` — atomic relation
 * predicate). Reuses `aggregateLatestPosts`, so thumbnails go through
 * `selfHealingThumbUrl` exactly like the brand/community feeds.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import {
  aggregateLatestPosts,
  LATEST_POSTS_DEFAULT_LIMIT,
  LATEST_POSTS_MAX_LIMIT,
} from "@/lib/community/dashboard/latest-posts";
import {
  readCampaignIdParam,
  withOptionalCampaignId,
} from "@/lib/community/dashboard/campaign-filter";
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

/** The serialized paginated latest-posts response. */
export type CreatorLatestPostsApiResponse = LatestPostsPage;

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  // Parse + clamp pagination (missing/NaN → defaults; out-of-range → bounds).
  // A MISSING/empty `limit` must coerce to NaN (→ the default page size), not
  // through `Number(null) === 0` (→ clamped to 1).
  const params = req.nextUrl.searchParams;
  const campaignId = readCampaignIdParam(params);
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(LATEST_POSTS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : LATEST_POSTS_DEFAULT_LIMIT;

  // View-as tenant scope (F3-r4): accounts admitted only when their CURRENT
  // campaign is owned by the bound org. `undefined` for a normal self-session
  // → the aggregate query is byte-identical to a plain creator read.
  const accountWhere = withOptionalCampaignId(
    impersonating
      ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
      : undefined,
    campaignId,
  );

  // CREATOR scope: the acting user's own accounts; no scopeBrandId (no brand
  // pin, marked-irrelevant posts keep showing — creator lens).
  const page = await aggregateLatestPosts([userId!], { offset, limit }, undefined, accountWhere);

  return NextResponse.json(page);
}
