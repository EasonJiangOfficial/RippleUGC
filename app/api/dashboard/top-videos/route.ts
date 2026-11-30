/**
 * GET /api/dashboard/top-videos
 *
 * Focused, paginated, range-filtered TOP VIDEOS for the CREATOR dashboard —
 * the creator port of `GET /api/brand/top-videos` / `GET
 * /api/community/top-videos`. Powers the SHARED `BrandTopVideos` card mounted
 * on /dashboard (owner correction 2026-07-20: reuse the brand/community
 * sections, rerouted to the signed-in creator): the Day / Week / Month / All /
 * Custom range tabs, the views/recent sort and the "Show more" pagination.
 *
 * Query params (identical to the brand/community routes):
 *   - `range`  : "day" | "week" | "month" | "all" | "custom"  (default "all")
 *   - `start`  : ISO date — only read when range==="custom"
 *   - `end`    : ISO date — only read when range==="custom" (inclusive of its day)
 *   - `offset` : 0-based cursor into the ranked, de-duped list (default 0)
 *   - `limit`  : page size, clamped to [1, TOP_VIDEOS_MAX_LIMIT] (default 12)
 *   - `sort`   : "views" | "recent" (default "views")
 *   - `campaignId` : optional — list only videos with a copy on this deal (applied after grouping)
 *
 * Creator scope: memberIds = [the acting user] — their OWN accounts only.
 * Under a leader "View as" session the read is TENANT-BOUND exactly like the
 * rest of /api/dashboard: accounts are admitted only when their CURRENT
 * campaign is owned by the org the session is bound to
 * (`connectedAccountScopeWhere` — atomic relation predicate, the same F3-r4
 * discipline the main dashboard route uses). NO brand lens: marked-irrelevant
 * posts KEEP counting here — the creator's own dashboard keeps the post's
 * views; only earnings drop it (see the main /api/dashboard route).
 *
 * Reuses `aggregateTopVideos` — the SAME query/grouping/serializer the brand +
 * community routes use (one video per `groupSameVideo` group, the coach card's grouper), so thumbnails go through `selfHealingThumbUrl` (the
 * raw `mediaUrl` the removed /api/dashboard `topPosts` payload exposed
 * expires on IG/TikTok → the broken thumbnails this route replaces).
 * `creatorEmail` rides as null: the members list deliberately omits the email
 * (creator-facing surface — mirrors the per-campaign creator analytics
 * payload, which strips the key).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import {
  aggregateTopVideos,
  TOP_VIDEOS_DEFAULT_LIMIT,
  TOP_VIDEOS_MAX_LIMIT,
} from "@/lib/community/dashboard/content";
import type { TopVideosPage } from "@/lib/community/dashboard-types";
import { readCampaignIdParam } from "@/lib/community/dashboard/campaign-filter";

/** Range preset; unknown values fall back to the all-time default. */
const rangeSchema = z
  .enum(["day", "week", "month", "all", "custom"])
  .catch("all");

/** Sort order; unknown values fall back to the views default (no 500). */
const sortSchema = z.enum(["views", "recent"]).catch("views");

/** The serialized paginated top-videos response. */
export type CreatorTopVideosApiResponse = TopVideosPage;

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const sort = sortSchema.parse(params.get("sort") ?? "views");
  const start = params.get("start");
  const end = params.get("end");
  const campaignId = readCampaignIdParam(params);

  // Custom range MUST carry a well-formed, non-inverted window (same guard as
  // the brand/community routes): reject with 400 BEFORE aggregating. A
  // same-day pick (start === end) is VALID — the resolver extends `end` to
  // end-of-day.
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
  // through `Number(null) === 0` (→ clamped to 1).
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(TOP_VIDEOS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : TOP_VIDEOS_DEFAULT_LIMIT;

  // View-as tenant scope (F3-r4): accounts admitted only when their CURRENT
  // campaign is owned by the bound org — atomic relation predicate, no
  // materialized snapshot. `undefined` for a normal self-session → the
  // aggregate query is byte-identical to a plain creator read.
  const accountWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : undefined;

  // Identity for the row serializer — the creator's own display name. Email
  // is DELIBERATELY omitted (creator-facing surface).
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { name: true },
  });

  const page = await aggregateTopVideos(
    [userId!],
    [{ creatorId: userId!, name: user?.name ?? null }],
    // `campaignId` narrows AFTER grouping (a video lists when any copy is on the
    // deal), so a cross-post's identity never depends on the deal filter.
    { range, start, end, offset, limit, sort, campaignId },
    // No scopeBrandId: the creator lens has no brand pin and KEEPS
    // marked-irrelevant posts (only earnings drop them).
    undefined,
    accountWhere,
  );

  return NextResponse.json(page);
}
