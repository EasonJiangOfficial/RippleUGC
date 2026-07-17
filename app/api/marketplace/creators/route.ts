/**
 * GET /api/marketplace/creators — DISABLED (owner directive 2026-07-17).
 *
 * The public creator discovery directory (/marketplace) has been taken down.
 * This handler now returns 404 so the directory data is not queryable. The
 * original implementation is preserved (commented) below — restore by deleting
 * the disabled GET and un-commenting the block (strip the leading "// ").
 */
import { NextResponse } from "next/server";

export function GET(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

// ----------------------------------------------------------------------------
// ORIGINAL IMPLEMENTATION (disabled — restore by un-commenting) ---------------
// ----------------------------------------------------------------------------
// import { NextRequest, NextResponse } from "next/server";
// import { z } from "zod";
// import { getMarketplaceDirectory } from "@/lib/marketplace/directory";
// import type { MarketplacePlatform, MarketplaceSort } from "@/lib/marketplace/types";
//
// const PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const;
// const SORTS = ["views", "followers", "videos", "newest"] as const;
//
// const querySchema = z.object({
//   q: z.string().trim().max(120).optional(),
//   tags: z
//     .string()
//     .max(400)
//     .optional()
//     .transform((s) =>
//       (s ?? "")
//         .split(",")
//         .map((t) => t.trim().toLowerCase())
//         .filter(Boolean)
//         .slice(0, 10),
//     ),
//   platform: z.enum(PLATFORMS).optional(),
//   sort: z.enum(SORTS).optional(),
//   page: z.coerce.number().int().min(1).max(10_000).optional(),
//   limit: z.coerce.number().int().min(1).max(60).optional(),
// });
//
// export async function GET(req: NextRequest) {
//   const sp = req.nextUrl.searchParams;
//   const parsed = querySchema.safeParse({
//     q: sp.get("q") ?? undefined,
//     tags: sp.get("tags") ?? undefined,
//     platform: sp.get("platform") ?? undefined,
//     sort: sp.get("sort") ?? undefined,
//     page: sp.get("page") ?? undefined,
//     limit: sp.get("limit") ?? undefined,
//   });
//   if (!parsed.success) {
//     return NextResponse.json({ error: "Invalid query." }, { status: 400 });
//   }
//
//   const result = await getMarketplaceDirectory({
//     q: parsed.data.q,
//     tags: parsed.data.tags,
//     platform: parsed.data.platform as MarketplacePlatform | undefined,
//     sort: parsed.data.sort as MarketplaceSort | undefined,
//     page: parsed.data.page,
//     limit: parsed.data.limit,
//   });
//
//   return NextResponse.json(result, {
//     headers: {
//       "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600",
//     },
//   });
// }
