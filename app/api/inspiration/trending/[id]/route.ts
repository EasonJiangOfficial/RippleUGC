/**
 * GET /api/inspiration/trending/:id — one Trending Now item by TrendVideo or
 * PublicCreatorVideo id. Backs the `/inspiration?video=<id>` deep link the
 * Discord trending drop posts, so the slide-out opens even when the video is
 * not on the grid's first page. 404 when the id matches neither table; the
 * page then falls back to the plain library. Pro-gated like the feed.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { getTrendingFeedItemById } from "@/lib/inspiration/trending-feed";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireInspirationUser();
  if (error) return error;

  const { id } = await params;
  const item = await getTrendingFeedItemById(id);
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ item });
}
