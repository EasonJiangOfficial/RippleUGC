/**
 * scripts/seed-inspiration-from-production.mts — FILL A LOCAL DATABASE WITH
 * REAL INSPIRATION DATA COPIED FROM PRODUCTION.
 *
 * ═══ WHY THIS EXISTS ══════════════════════════════════════════════════════
 * Owner, 2026-09-03, screenshotting the Inspiration page's "Trending now"
 * empty state (*"Still gathering trends…"*): *"make sure this is working on
 * local"*. It was not broken code. `getTrendingFeed`
 * (lib/inspiration/trending-feed.ts) unions two pools, BOTH gated on current
 * popularity:
 *   - `TrendVideo` rows whose `creatorHandle` semi-joins back onto a POPULAR
 *     `PublicCreator` (lib/inspiration/trending-creator-filter.ts), and
 *   - `PublicCreatorVideo` rows whose `creator.isPopular` is true,
 * each additionally filtered on `postedAt >= now - recencyDays` and
 * `thumbnailDeadAt IS NULL`.
 *
 * Measured 2026-09-03 — the local database is a THIN copy: it has the creator
 * rows but not their videos.
 *
 *   table / query                     LOCAL      PRODUCTION
 *   PublicCreator                       458             673
 *   …of which isPopular                  86             170
 *   PublicCreatorVideo                    1          26,644
 *   …popular + last 7d + not dead         0             887
 *   TrendVideo                        6,493           7,254
 *   …last 7d                              0             683
 *
 * Both pools are therefore empty in every recency window the section offers,
 * so the section renders its empty state. Copying the videos fixes it; no
 * product code needs to change.
 *
 * ═══ TABLES THIS TOUCHES ══════════════════════════════════════════════════
 * READS (production, in a server-enforced READ ONLY transaction — see
 * `prodSelect`):  "PublicCreator", "PublicCreatorVideo".
 * WRITES (local only): "PublicCreator" (popularity/profile columns of rows
 * that ALREADY exist locally — never creates or deletes a creator) and
 * "PublicCreatorVideo" (upsert).
 *
 * Nothing user-specific, financial or credential-shaped is read or written.
 * This is public-creator research data only.
 *
 * ═══ SAFETY RAILS ═════════════════════════════════════════════════════════
 *  1. The production connection is opened by a client that is ONLY ever
 *     reached through `prodSelect`, which wraps every statement in
 *     `SET TRANSACTION READ ONLY`. A write is refused by POSTGRES, not by
 *     our own good intentions.
 *  2. `assertLocalSeedTarget` refuses to run unless the TARGET url is
 *     loopback AND its host differs from the SOURCE host. Mirrors the
 *     integration harness's rail (integration/db.ts::assertSafeTestDatabaseUrl).
 *     ⚠️ The repo-root `.env.local` on this machine points at PRODUCTION;
 *     the local database lives in the dev worktree's `.env.local`. The rail is
 *     what makes that mix-up loud instead of catastrophic.
 *  3. No database URL is ever printed — only the target HOST and DB NAME.
 *
 * ═══ WHAT IT COPIES ═══════════════════════════════════════════════════════
 * For every LOCAL `PublicCreator` that also exists on production (matched on
 * platform + canonical username, the same `lower(btrim(...))` fold
 * lib/inspiration/creator-identity.ts uses):
 *   - popularity + profile columns, so "popular" means the same thing locally;
 *   - their `PublicCreatorVideo` rows from the last `--days` days.
 *
 * Only rows with a MIRRORED thumbnail (`thumbnailMirroredAt` set → the URL
 * points at our own media host) and no `thumbnailDeadAt` are copied: a raw
 * IG/TikTok CDN URL is signed and expires within hours, so copying one gives
 * a local grid of broken tiles. Measured 2026-09-03: all 4,150 production
 * popular-creator videos in the last 30 days are mirrored, so this filter
 * costs nothing today.
 *
 * IDEMPOTENT — every video is upserted on `(creatorId, platformVideoId)`, so
 * a re-run refreshes counts instead of duplicating. BOUNDED — `--limit`.
 *
 * Run:
 *   node --env-file=.env.local --import tsx \
 *     scripts/seed-inspiration-from-production.mts [--days 30] [--limit 5000]
 *
 * `--days`  lookback window for videos (default 30 — wider than the feed's
 *           own 14-day default so the "All" tab has depth).
 * `--limit` max videos copied per run (default 5000).
 */
import { PrismaClient, Prisma } from "@prisma/client";
import { execFileSync } from "node:child_process";

/** Hosts we accept as "unmistakably this developer's machine". */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

/**
 * Throw unless `targetUrl` is a loopback database that is NOT the same host as
 * `sourceUrl`. Pure — opens no connection, so the refusal happens before
 * anything can be written. Returns what is safe to print.
 */
export function assertLocalSeedTarget(
  targetUrl: string,
  sourceUrl: string,
): { host: string; database: string } {
  const parse = (raw: string, label: string): URL => {
    try {
      return new URL(raw);
    } catch {
      throw new Error(`[seed-inspiration] ${label} is not a valid URL — refusing to run.`);
    }
  };
  // `URL.hostname` keeps the brackets on an IPv6 literal (`[::1]`), which
  // would otherwise miss the loopback set and refuse a perfectly local target.
  const hostOf = (u: URL) => u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const target = parse(targetUrl, "target DATABASE_URL");
  const source = parse(sourceUrl, "source DATABASE_URL");
  const host = hostOf(target);
  const sourceHost = hostOf(source);
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `[seed-inspiration] refusing to write to non-loopback DB host "${host}". ` +
        "This script only ever seeds a local database.",
    );
  }
  if (host === sourceHost) {
    throw new Error(
      "[seed-inspiration] refusing to run: the target and the source are the same host. " +
        "That would mean reading and writing the same database.",
    );
  }
  return { host, database: decodeURIComponent(target.pathname.replace(/^\//, "")) };
}

/** The same fold lib/inspiration/creator-identity.ts applies to handles. */
function canonical(username: string): string {
  return username.replace(/^@+/, "").trim().toLowerCase();
}

/** `${platform}:${canonical(username)}` — the cross-database creator identity. */
function creatorKey(platform: string, username: string): string {
  return `${platform}:${canonical(username)}`;
}

/** Production's DATABASE_URL, from the Railway worker service. Never printed. */
function readProductionUrl(): string {
  const raw = execFileSync(
    "railway",
    ["variables", "--service", "Scheduler-Poster", "--json"],
    { encoding: "utf8" },
  );
  const url = (JSON.parse(raw) as Record<string, string>).DATABASE_URL;
  if (!url) {
    throw new Error(
      "[seed-inspiration] Railway service Scheduler-Poster has no DATABASE_URL. " +
        "Is `railway link` pointed at the right project?",
    );
  }
  return url;
}

interface ProdCreator {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  isPopular: boolean;
  popularNicheId: string | null;
  popularRank: number;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  maxVideoViews: number;
}

interface ProdVideo {
  creatorId: string;
  platformVideoId: string;
  caption: string | null;
  thumbnailUrl: string | null;
  thumbnailMirroredAt: Date | null;
  mediaUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  hook: string | null;
  format: string | null;
  transcript: string | null;
}

async function main() {
  const arg = (flag: string, fallback: number): number => {
    const i = process.argv.indexOf(flag);
    if (i === -1) return fallback;
    const n = Number(process.argv[i + 1]);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`[seed-inspiration] ${flag} needs a positive number`);
    return Math.floor(n);
  };
  const days = arg("--days", 30);
  const limit = arg("--limit", 5000);

  const targetUrl = process.env.DATABASE_URL;
  if (!targetUrl) throw new Error("[seed-inspiration] DATABASE_URL is not set (use --env-file=.env.local).");
  const sourceUrl = readProductionUrl();
  const target = assertLocalSeedTarget(targetUrl, sourceUrl);
  console.log(`[seed-inspiration] target → host ${target.host}, database "${target.database}"`);
  console.log(`[seed-inspiration] window ${days}d, limit ${limit} videos`);

  const local = new PrismaClient({ datasources: { db: { url: targetUrl } } });
  const prod = new PrismaClient({ datasources: { db: { url: sourceUrl } } });

  /**
   * THE READ-ONLY RAIL. The production client is never used anywhere else, and
   * every statement it runs is inside a transaction Postgres itself has been
   * told is READ ONLY — an accidental INSERT/UPDATE aborts server-side.
   */
  // The trailing comma on `<T,>` is required: in a .mts file a bare `<T>` in
  // an arrow function is reserved syntax (TS7060).
  const prodSelect = <T,>(sql: Prisma.Sql): Promise<T[]> =>
    prod.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      return tx.$queryRaw<T[]>(sql);
    });

  try {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const before = await countLocal(local, since);
    console.log("[seed-inspiration] before:", before);

    // ── 1. Which local creators exist on production? ──────────────────────
    const localCreators = await local.publicCreator.findMany({
      select: { id: true, platform: true, username: true },
    });
    const localByKey = new Map(localCreators.map((c) => [creatorKey(c.platform, c.username), c.id]));
    const keys = [...localByKey.keys()];

    // DISTINCT ON collapses production's case-variant duplicate rows (the
    // case-insensitive unique index is partial — see the PublicCreator model's
    // note), preferring the popular / most-viewed row of a collision group.
    const prodCreators = await prodSelect<ProdCreator>(Prisma.sql`
      SELECT DISTINCT ON (c.platform, lower(btrim(c.username)))
             c.id, c.platform::text AS platform, c.username,
             c."displayName", c."profilePicUrl", c."followerCount",
             c."isPopular", c."popularNicheId", c."popularRank",
             c."promotedByAdmin", c."excludedByAdmin", c."maxVideoViews"
        FROM "PublicCreator" c
       WHERE (c.platform::text || ':' || lower(btrim(c.username))) IN (${Prisma.join(keys)})
       ORDER BY c.platform, lower(btrim(c.username)),
                c."isPopular" DESC, c."maxVideoViews" DESC
    `);
    console.log(`[seed-inspiration] ${localCreators.length} local creators, ${prodCreators.length} matched on production`);

    // ── 2. Mirror popularity + profile onto the local creator rows ────────
    // popularNicheId is only carried across when the niche exists locally —
    // a dangling FK would fail the update for the whole creator.
    const localNicheIds = new Set(
      (await local.niche.findMany({ select: { id: true } })).map((n) => n.id),
    );
    const prodIdToLocalId = new Map<string, string>();
    let creatorsUpdated = 0;
    for (const c of prodCreators) {
      const localId = localByKey.get(creatorKey(c.platform, c.username));
      if (!localId) continue;
      prodIdToLocalId.set(c.id, localId);
      await local.publicCreator.update({
        where: { id: localId },
        data: {
          displayName: c.displayName,
          profilePicUrl: c.profilePicUrl,
          followerCount: c.followerCount,
          isPopular: c.isPopular,
          popularNicheId:
            c.popularNicheId && localNicheIds.has(c.popularNicheId) ? c.popularNicheId : null,
          popularRank: c.popularRank,
          promotedByAdmin: c.promotedByAdmin,
          excludedByAdmin: c.excludedByAdmin,
          maxVideoViews: c.maxVideoViews,
        },
      });
      creatorsUpdated++;
    }
    console.log(`[seed-inspiration] creators updated: ${creatorsUpdated}`);

    // ── 3. Copy their recent videos ───────────────────────────────────────
    const prodCreatorIds = [...prodIdToLocalId.keys()];
    if (prodCreatorIds.length === 0) {
      console.log("[seed-inspiration] no matching creators — nothing to copy.");
      return;
    }
    const videos = await prodSelect<ProdVideo>(Prisma.sql`
      SELECT v."creatorId", v."platformVideoId", v.caption, v."thumbnailUrl",
             v."thumbnailMirroredAt", v."mediaUrl", v."postUrl",
             v."viewCount", v."likeCount", v."commentCount", v."postedAt",
             v.hook, v.format, v.transcript
        FROM "PublicCreatorVideo" v
       WHERE v."creatorId" IN (${Prisma.join(prodCreatorIds)})
         AND v."postedAt" >= ${since}
         AND v."thumbnailDeadAt" IS NULL
         AND v."thumbnailMirroredAt" IS NOT NULL
       ORDER BY v."postedAt" DESC
       LIMIT ${limit}
    `);
    console.log(`[seed-inspiration] ${videos.length} production videos to upsert`);

    let upserted = 0;
    for (const v of videos) {
      const creatorId = prodIdToLocalId.get(v.creatorId);
      if (!creatorId) continue;
      const data = {
        caption: v.caption,
        thumbnailUrl: v.thumbnailUrl,
        thumbnailMirroredAt: v.thumbnailMirroredAt,
        mediaUrl: v.mediaUrl,
        postUrl: v.postUrl,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
        postedAt: v.postedAt,
        hook: v.hook,
        format: v.format,
        transcript: v.transcript,
      };
      await local.publicCreatorVideo.upsert({
        where: {
          creatorId_platformVideoId: { creatorId, platformVideoId: v.platformVideoId },
        },
        create: { creatorId, platformVideoId: v.platformVideoId, ...data },
        update: data,
      });
      upserted++;
      if (upserted % 500 === 0) console.log(`[seed-inspiration]   …${upserted}`);
    }
    console.log(`[seed-inspiration] videos upserted: ${upserted}`);
    console.log("[seed-inspiration] after:", await countLocal(local, since));
  } finally {
    await Promise.all([local.$disconnect(), prod.$disconnect()]);
  }
}

/** The counts that decide whether "Trending now" can render anything. */
async function countLocal(db: PrismaClient, since: Date) {
  const d7 = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [popularCreators, videos, popular7d, popularWindow] = await Promise.all([
    db.publicCreator.count({ where: { isPopular: true } }),
    db.publicCreatorVideo.count(),
    db.publicCreatorVideo.count({
      where: { postedAt: { gte: d7 }, creator: { isPopular: true }, thumbnailDeadAt: null },
    }),
    db.publicCreatorVideo.count({
      where: { postedAt: { gte: since }, creator: { isPopular: true }, thumbnailDeadAt: null },
    }),
  ]);
  return { popularCreators, videos, popular7d, popularWindow };
}

if (process.argv[1]?.includes("seed-inspiration-from-production")) {
  await main();
}
