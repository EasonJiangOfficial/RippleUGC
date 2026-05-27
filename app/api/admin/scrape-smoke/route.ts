/**
 * GET /api/admin/scrape-smoke?platform=tiktok|instagram&username=<handle>&limit=<n>
 *
 * Admin-only diagnostic endpoint. Runs the same scraper code paths the
 * worker uses (yt-dlp / RapidAPI / HTML / web API for TikTok; looter2
 * /reels + /user-feeds for Instagram) on a single account and reports
 * what worked, sample metadata, and timing. Useful for confirming
 * production env vars (RAPIDAPI_KEY etc.) are wired correctly on the
 * Vercel + Railway environments without dropping into the worker logs.
 *
 * Safe-by-default:
 *   - Admin-only (requireAdmin throws 403 for non-ADMIN sessions).
 *   - Read-only — no DB writes, no posting, no rate-limit bypass.
 *   - 60-second timeout on each scrape call to keep the route lambda
 *     within reasonable bounds.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";
import { scrapeInstagramViaRapidApi } from "@/lib/scrape/instagram-inspiration";

const querySchema = z.object({
  platform: z.enum(["tiktok", "instagram"]),
  username: z
    .string()
    .min(1, "username required")
    .max(64, "username too long")
    .regex(/^@?[A-Za-z0-9._]+$/, "invalid handle"),
  limit: z.coerce.number().int().min(1).max(20).optional().default(5),
});

interface VideoSample {
  readonly id: string;
  readonly views: number;
  readonly likes: number;
  readonly comments: number;
  readonly postedAt: string;
  readonly captionExcerpt: string;
}

interface SmokeResult {
  readonly ok: boolean;
  readonly platform: "tiktok" | "instagram";
  readonly username: string;
  readonly durationMs: number;
  readonly videoCount: number;
  readonly samples: ReadonlyArray<VideoSample>;
  readonly error?: string;
  readonly envHints: {
    readonly hasRapidApiKey: boolean;
    readonly hasLooter2Key: boolean;
    readonly hasScrapeProxy: boolean;
  };
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { error: authError } = await requireAdmin();
  if (authError) return authError;

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    platform: url.searchParams.get("platform"),
    username: url.searchParams.get("username"),
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    );
  }

  const { platform, username, limit } = parsed.data;
  const handle = username.replace(/^@/, "");

  const envHints = {
    hasRapidApiKey: Boolean(process.env.RAPIDAPI_KEY),
    hasLooter2Key: Boolean(process.env.LOOTER2_RAPIDAPI_KEY),
    hasScrapeProxy: Boolean(
      process.env.SCRAPE_PROXY_URL || process.env.SCRAPE_PROXY_URLS,
    ),
  };

  const start = Date.now();
  try {
    const videos =
      platform === "tiktok"
        ? await scrapeTikTokInspiration(handle, limit)
        : await scrapeInstagramViaRapidApi(handle, limit);
    const durationMs = Date.now() - start;
    const samples: VideoSample[] = videos.slice(0, 3).map((v) => ({
      id: v.platformVideoId,
      views: v.viewCount,
      likes: v.likeCount,
      comments: v.commentCount,
      postedAt: v.postedAt.toISOString(),
      captionExcerpt: (v.caption ?? "").slice(0, 80),
    }));
    const result: SmokeResult = {
      ok: videos.length > 0,
      platform,
      username: handle,
      durationMs,
      videoCount: videos.length,
      samples,
      envHints,
    };
    return NextResponse.json(result, {
      status: videos.length > 0 ? 200 : 502,
    });
  } catch (err) {
    const durationMs = Date.now() - start;
    const result: SmokeResult = {
      ok: false,
      platform,
      username: handle,
      durationMs,
      videoCount: 0,
      samples: [],
      error: err instanceof Error ? err.message : String(err),
      envHints,
    };
    return NextResponse.json(result, { status: 502 });
  }
}
