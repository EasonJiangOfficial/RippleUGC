/**
 * TEMP (not committed) — reproduce getTrendingFeed() EXACTLY and probe the
 * thumbnail of every tile it would render.
 *
 * The owner's screenshot is TrendingNowSection (rank badge + views/hr overlay +
 * Play-glyph fallback), which is fed by lib/inspiration/search.ts
 * getTrendingFeed() over TrendVideo — NOT the PublicCreatorVideo rows I had
 * been diagnosing. This re-runs the same query/scoring and HEAD-checks each
 * resulting thumbnailUrl so the blank tiles can be attributed to real data
 * rather than assumed.
 *
 * READ-ONLY.
 *   DOTENV_CONFIG_PATH=.env.local npx tsx zz-trending-feed-probe.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { engagementVelocity, trendScore } from "./lib/inspiration/trends";

const prisma = new PrismaClient();

/** Daily=1, Weekly=7, All=14 (the route's default) — RECENCY_DAYS in TrendingNowSection. */
const RECENCY_DAYS = Number(process.argv[2] ?? 14);
const LIMIT = 24;
const MAX_PER_CREATOR = 3;

function classify(u: string | null): string {
  if (!u) return "NULL-thumbnailUrl";
  if (u.startsWith("[SENSITIVE]")) return "POISONED";
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (h === "media.rippleugc.com") return "cdn";
    if (h.endsWith(".amazonaws.com")) return "rawS3";
    return `foreign:${h}`;
  } catch {
    return "UNPARSEABLE";
  }
}

async function probe(url: string | null): Promise<string> {
  if (!url || url.startsWith("[SENSITIVE]")) return "—";
  try {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) return `HTTP ${res.status}`;
    const n = (await res.arrayBuffer()).byteLength;
    return `200 ${n}B`;
  } catch (e) {
    return `FAIL ${(e as Error).message.slice(0, 30)}`;
  }
}

/** Same round-robin interleave as lib/inspiration/search.ts. */
function diversify<T extends { creatorHandle: string }>(rows: T[], cap: number): T[] {
  const buckets = new Map<string, T[]>();
  for (const r of rows) {
    const k = r.creatorHandle;
    const b = buckets.get(k) ?? [];
    if (b.length < cap) b.push(r);
    buckets.set(k, b);
  }
  const out: T[] = [];
  let i = 0;
  let added = true;
  while (added) {
    added = false;
    for (const b of buckets.values()) {
      if (b[i]) {
        out.push(b[i]);
        added = true;
      }
    }
    i++;
  }
  return out;
}

async function main() {
  const since = new Date(Date.now() - RECENCY_DAYS * 24 * 60 * 60 * 1000);
  const now = new Date();

  const videos = await prisma.trendVideo.findMany({
    where: { postedAt: { gte: since }, thumbnailDeadAt: null },
    orderBy: { postedAt: "desc" },
    take: 300,
    select: {
      id: true,
      creatorHandle: true,
      platform: true,
      thumbnailUrl: true,
      postUrl: true,
      viewCount: true,
      postedAt: true,
      thumbnailMirroredAt: true,
    },
  });

  console.log(
    `\ngetTrendingFeed candidate pool: ${videos.length} TrendVideo rows ` +
      `(postedAt >= ${since.toISOString().slice(0, 10)}, thumbnailDeadAt null)\n`,
  );

  const scored = videos
    .map((v) => ({
      ...v,
      velocity: engagementVelocity(v.viewCount, v.postedAt, now),
      score: trendScore(v.viewCount, v.postedAt, now),
    }))
    .sort((a, b) => b.score - a.score);

  const diversified = diversify(scored, MAX_PER_CREATOR);

  // ─── The FALLBACK the real feed uses when TrendVideo is thin ─────────────
  // Only 10 TrendVideo rows are in-window, so getTrendingFeed pads from
  // admin-marked popular creators' RECENT videos — that is where the owner's
  // @dailymochibreakdown / @studyingwkristen / @raga_here5 tiles come from.
  const exclude = new Set(diversified.map((s) => s.postUrl));
  const fbLimit = LIMIT - diversified.length;
  const fbRows =
    fbLimit > 0
      ? await prisma.publicCreatorVideo.findMany({
          where: {
            postedAt: { gte: since },
            creator: { isPopular: true },
            thumbnailDeadAt: null,
          },
          include: { creator: { select: { platform: true, username: true } } },
          orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
          take: Math.min(fbLimit * 5, 300),
        })
      : [];
  const fallback = fbRows
    .filter((r) => !exclude.has(r.postUrl))
    .map((r) => ({
      id: r.id,
      creatorHandle: r.creator.username,
      platform: r.creator.platform,
      thumbnailUrl: r.thumbnailUrl,
      viewCount: r.viewCount,
      postedAt: r.postedAt,
      thumbnailMirroredAt: r.thumbnailMirroredAt,
      velocity: engagementVelocity(r.viewCount, r.postedAt, now),
      score: trendScore(r.viewCount, r.postedAt, now),
      src: "PUBLIC_CREATOR",
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, fbLimit);

  const feed = [
    ...diversified.map((v) => ({ ...v, src: "TREND_VIDEO" })),
    ...diversify(fallback, MAX_PER_CREATOR),
  ].slice(0, LIMIT);

  console.log(`Feed tiles (what the grid renders, in rank order):\n`);
  let rank = 0;
  for (const v of feed) {
    rank++;
    const kind = classify(v.thumbnailUrl);
    const live = await probe(v.thumbnailUrl);
    console.log(
      `  #${String(rank).padStart(2)}  ${String(v.src).padEnd(15)} @${v.creatorHandle.padEnd(22)} ` +
        `${String(Math.round(v.viewCount / 1000)).padStart(6)}K  ` +
        `${String(Math.round(v.velocity)).padStart(6)}/hr  ` +
        `${kind.padEnd(20)} mirrored=${v.thumbnailMirroredAt ? "Y" : "n"}  ${live}`,
    );
  }

  // Pool-wide health, so the tile sample isn't mistaken for the whole story.
  console.log(`\nCandidate-pool thumbnail buckets (all ${videos.length}):`);
  const tally = new Map<string, number>();
  for (const v of videos) {
    const k = classify(v.thumbnailUrl);
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  for (const [k, c] of [...tally.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(c).padStart(5)}  ${k}`);
  }
  console.log();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
