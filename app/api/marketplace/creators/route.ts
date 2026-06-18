/**
 * GET /api/marketplace/creators — PUBLIC creator discovery directory.
 *
 * No auth: anyone (logged out) can browse. Returns ranked, public-safe cards
 * (no PII/money/tokens) with text/tag/platform filtering, sorting, pagination.
 * Query params:
 *   q        — free-text (matches display name / headline / tags)
 *   tags     — comma-separated tag filter (array overlap)
 *   platform — INSTAGRAM | TIKTOK | YOUTUBE | FACEBOOK
 *   sort     — views | followers | videos | newest (default newest)
 *   page     — 1-based (default 1)
 *   limit    — page size (default 24, max 60)
 *
 * Cached at the edge (public, short s-maxage + SWR) since the payload is public.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getMarketplaceDirectory } from "@/lib/marketplace/directory";
import type { MarketplacePlatform, MarketplaceSort } from "@/lib/marketplace/types";

const PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const;
const SORTS = ["views", "followers", "videos", "newest"] as const;

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  tags: z
    .string()
    .max(400)
    .optional()
    .transform((s) =>
      (s ?? "")
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 10),
    ),
  platform: z.enum(PLATFORMS).optional(),
  sort: z.enum(SORTS).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
});

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const parsed = querySchema.safeParse({
    q: sp.get("q") ?? undefined,
    tags: sp.get("tags") ?? undefined,
    platform: sp.get("platform") ?? undefined,
    sort: sp.get("sort") ?? undefined,
    page: sp.get("page") ?? undefined,
    limit: sp.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid query." }, { status: 400 });
  }

  const result = await getMarketplaceDirectory({
    q: parsed.data.q,
    tags: parsed.data.tags,
    platform: parsed.data.platform as MarketplacePlatform | undefined,
    sort: parsed.data.sort as MarketplaceSort | undefined,
    page: parsed.data.page,
    limit: parsed.data.limit,
  });

  return NextResponse.json(result, {
    headers: {
      "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600",
    },
  });
}
