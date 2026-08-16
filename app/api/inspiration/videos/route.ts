/**
 * GET /api/inspiration/videos
 *
 * Cursor-paginated listing of inspiration videos (TrendVideo +
 * PublicCreatorVideo) for the planner's reference-video picker.
 *
 * Query params:
 *   * cursor — opaque pagination token from a prior response (optional)
 *   * limit  — page size (1..100, default 24)
 *   * type   — "all" | "trend" | "public_creator" (default "all")
 *
 * Pro-gated — non-Pro users get 403.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import {
  listInspirationVideos,
  type InspirationVideoFilter,
} from "@/lib/inspiration/videos-list";

function parseType(raw: string | null): InspirationVideoFilter {
  if (raw === "trend") return "trend";
  if (raw === "public_creator") return "public_creator";
  return "all";
}

function parseLimit(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

export async function GET(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const params = req.nextUrl.searchParams;
  const cursor = params.get("cursor");
  const limit = parseLimit(params.get("limit"));
  const type = parseType(params.get("type"));

  try {
    const page = await listInspirationVideos({ cursor, limit, type });
    return NextResponse.json(page);
  } catch (err) {
    console.error("[inspiration/videos] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load inspiration videos." },
      { status: 500 },
    );
  }
}
