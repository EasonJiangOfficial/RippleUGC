/**
 * Per-video view-history write path — shared by every place that updates
 * PlatformPost.viewCount (the worker's periodic syncs AND the app's
 * user-triggered refresh routes import this SAME function; see
 * lib/sync/tiktok-sync.ts, lib/sync/instagram-sync.ts, lib/sync/youtube-sync.ts,
 * lib/providers/post-for-me.ts, worker/facebook-metrics-refresh.ts).
 *
 * Call this in the SAME operation that just wrote a fresh viewCount, right
 * after the write, passing the post's CURRENT (post-write) view/like/comment
 * counts. It appends a PostViewSnapshot row so the counter series can be
 * graphed — without this call site's history, that entity's views-over-time
 * graph stays empty forever (no other code path ever inserts a row).
 *
 * Growth control (v1 has no retention cap, so this is the only throttle):
 *   - Skip the insert when the view count is UNCHANGED from the latest
 *     stored snapshot AND that snapshot is <20h old — keeps at most one row
 *     per post per sync pass and collapses rapid re-syncs (OAuth reconnect,
 *     a manual "Sync & Refresh" click seconds after a cron tick) into a
 *     single row instead of one per call.
 *   - Still insert on an UNCHANGED value once the latest snapshot has aged
 *     past 20h — a ~daily heartbeat so a genuinely flat post still shows a
 *     point most days, instead of one dot from weeks ago.
 *   - Seeding: when this post has NO snapshot yet (brand-new post, or an
 *     existing post's first sync after this feature deployed), always
 *     insert — that first row is the graph's starting point.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** ~Daily heartbeat window for an unchanged view count. */
export const VIEW_SNAPSHOT_HEARTBEAT_MS = 20 * 60 * 60 * 1000;

/** Accepts either the default client or an active `prisma.$transaction` tx. */
type PrismaLike = typeof prisma | Prisma.TransactionClient;

export interface ViewSnapshotMetrics {
  views: number;
  /** Included only when the same sync pass already fetched it (cheap). */
  likes?: number | null;
  /** Included only when the same sync pass already fetched it (cheap). */
  comments?: number | null;
}

export async function appendViewSnapshot(
  platformPostId: string,
  metrics: ViewSnapshotMetrics,
  client: PrismaLike = prisma,
  recovery?: { id: string; observedAt: Date },
): Promise<void> {
  if (recovery) {
    // The retry item transaction owns the post row lock. This primary-key
    // receipt survives a process crash after commit but before queue checkpoint.
    await client.postViewSnapshot.upsert({
      where: { id: recovery.id }, update: {},
      create: { id: recovery.id, platformPostId, views: metrics.views,
        likes: metrics.likes ?? null, comments: metrics.comments ?? null,
        capturedAt: recovery.observedAt },
    });
    return;
  }
  const latest = await client.postViewSnapshot.findFirst({
    where: { platformPostId },
    orderBy: { capturedAt: "desc" },
    select: { views: true, capturedAt: true },
  });

  if (latest) {
    const unchanged = latest.views === metrics.views;
    const latestIsFresh =
      Date.now() - latest.capturedAt.getTime() < VIEW_SNAPSHOT_HEARTBEAT_MS;
    if (unchanged && latestIsFresh) return;
  }

  await client.postViewSnapshot.create({
    data: {
      platformPostId,
      views: metrics.views,
      likes: metrics.likes ?? null,
      comments: metrics.comments ?? null,
    },
  });
}
