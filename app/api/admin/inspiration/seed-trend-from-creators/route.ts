/**
 * Admin corpus tool — seed TrendVideo from PublicCreatorVideo.
 *
 * Promotes curated popular-creator content into the niche-wide trending index
 * so it gets vector-indexed and reachable through the Inspiration Ask agent's
 * primary retrieval path. Upserts by `@@unique([platform, platformVideoId])`
 * so re-running is idempotent — the unique constraint dedups silently.
 *
 * POST /api/admin/inspiration/seed-trend-from-creators?nicheId=<id>
 *
 * Required query param `nicheId`. We scope the seed to one niche per call so
 * an admin can grow each niche's index deliberately rather than dumping the
 * entire popular-creator catalog in one shot.
 *
 * Returns { seeded: <upserts>, skipped: <missing-niche-on-creator>, nicheId }.
 *
 * Admin-only via requireAdmin("page:inspiration-content"). Rate-limited to 1 call/min per admin.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { trendEnrichQueue } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const rl = await checkRateLimit(`admin-seed-trend-from-creators:${userId}`, {
    maxRequests: 1,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Wait a minute and try again." },
      { status: 429 },
    );
  }

  const nicheId = req.nextUrl.searchParams.get("nicheId")?.trim();
  if (!nicheId) {
    return NextResponse.json(
      { error: "nicheId query param is required" },
      { status: 400 },
    );
  }

  // Confirm the niche exists so we don't silently dump rows pointing at a
  // dangling foreign key.
  const niche = await prisma.niche.findUnique({ where: { id: nicheId } });
  if (!niche) {
    return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  try {
    // Pull every popular-creator video in this niche. Creators without a
    // popularNicheId are excluded by the WHERE filter directly so we don't
    // need to filter again in code.
    const videos = await prisma.publicCreatorVideo.findMany({
      where: {
        creator: {
          isPopular: true,
          popularNicheId: nicheId,
        },
      },
      select: {
        platformVideoId: true,
        caption: true,
        thumbnailUrl: true,
        mediaUrl: true,
        postUrl: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
        postedAt: true,
        creator: {
          select: {
            platform: true,
            username: true,
            popularNicheId: true,
          },
        },
      },
    });

    // Mirror each source video's thumbnail to durable storage BEFORE the
    // upsert loop — same bounded-concurrency batch pattern as
    // lib/popular-creator-sync.ts / lib/inspiration/ingest.ts. In the common
    // case the source PublicCreatorVideo.thumbnailUrl is ALREADY a durable
    // media.rippleugc.com/S3 url (mirrored at its own scrape/refresh time),
    // so mirrorThumbnails' isDurableThumbnailUrl guard skips it with zero
    // network calls — this only does real work for the rarer row whose
    // source mirror never landed. Without this, a raw ephemeral CDN url gets
    // copied straight into TrendVideo, and TrendVideo is the corpus the
    // Inspiration Ask agent's citation carousel retrieves from — the root
    // cause of blank citation-card thumbnails after a seed run. Best-effort:
    // mirrorThumbnails never throws, falling back to the original url on any
    // failure, so a storage hiccup can never block seeding.
    const mirroredThumbnails = await mirrorThumbnails(
      videos.map((v) => ({
        key: `trend-${v.creator.platform}-${v.platformVideoId}`,
        url: v.thumbnailUrl,
      })),
    );

    let seeded = 0;
    let skipped = 0;

    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      // Defensive: drop any row whose creator lost their niche between the
      // query and the loop. The WHERE filter above should already exclude
      // these, but reading-twice keeps the contract explicit.
      if (!v.creator.popularNicheId) {
        skipped++;
        continue;
      }

      try {
        await prisma.trendVideo.upsert({
          where: {
            platform_platformVideoId: {
              platform: v.creator.platform,
              platformVideoId: v.platformVideoId,
            },
          },
          create: {
            nicheId: v.creator.popularNicheId,
            platform: v.creator.platform,
            platformVideoId: v.platformVideoId,
            creatorHandle: v.creator.username,
            caption: v.caption,
            ...thumbnailMirrorFields(mirroredThumbnails[i]),
            mediaUrl: v.mediaUrl,
            postUrl: v.postUrl,
            viewCount: v.viewCount,
            likeCount: v.likeCount,
            commentCount: v.commentCount,
            postedAt: v.postedAt,
          },
          // No-op update — we only want the create side. Touching the niche
          // is the mildest mutation that keeps the row idempotent in practice
          // and lets the unique constraint dedup silently.
          update: {
            nicheId: v.creator.popularNicheId,
          },
        });
        seeded++;
      } catch (err) {
        console.error(
          `[admin seed-trend-from-creators] Failed to upsert ${v.creator.platform}/${v.platformVideoId}:`,
          err,
        );
        skipped++;
      }
    }

    // Nudge the enrichment worker so the newly-seeded rows get vector-indexed
    // promptly instead of waiting for the next 15-min repeatable tick.
    if (seeded > 0) {
      try {
        await trendEnrichQueue.add(
          "seed-trend-from-creators",
          {},
          { jobId: `seed-trend-from-creators:${userId}:${Date.now()}` },
        );
      } catch (err) {
        // Enqueue failure is non-fatal — the repeatable tick will pick the
        // un-enriched rows up on its next run.
        console.error(
          "[admin seed-trend-from-creators] Failed to nudge enrich queue:",
          err,
        );
      }
    }

    return NextResponse.json({ seeded, skipped, nicheId });
  } catch (err) {
    console.error("[admin seed-trend-from-creators] Failed:", err);
    const message =
      err instanceof Error ? err.message : "Failed to seed trend videos";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
