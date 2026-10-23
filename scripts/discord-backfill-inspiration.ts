/**
 * One-off: post every past published viral FORMAT and every past viral VIDEO
 * into the platform trending feed's Discord channel (#viral-formats).
 * Source set, ordering and ledgers: lib/discord/trending/backfill.ts.
 *
 * Usage
 *   # DRY RUN (default) — counts, time and ASR cost; posts and writes nothing:
 *   npx dotenv -e .env.local -- npx tsx scripts/discord-backfill-inspiration.ts
 *
 *   # Post. Refuses unless the platform feed row exists, is enabled and
 *   # unblocked, and SiteSettings.trendingDropsEnabled is true:
 *   npx dotenv -e .env.local -- npx tsx scripts/discord-backfill-inspiration.ts --execute --no-transcripts
 *
 * Flags
 *   --execute          Actually post. Without it nothing is written or sent.
 *   --no-transcripts   Embed only: no script thread and no ASR. Rows are
 *                      claimed with trigger BACKFILL_NO_TRANSCRIPT, so the
 *                      worker's resume cron also completes them without ASR.
 *   --limit N          At most N videos, best-first (viewCount desc).
 *
 * Idempotent and resumable: Ctrl-C and re-run any time. Every posted item is
 * in DiscordTrendDelivery / DiscordFormatDigest, which this run, a re-run and
 * the daily 15:00 UTC drop all read.
 */
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/email/app-url";
import { getTrendingDropsEnabled } from "@/lib/site-settings";
import { getDiscordMembershipConfig } from "@/lib/discord/community-config";
import { postChannelEmbed } from "@/lib/discord/rest";
import { listPublishedTrendingFormats } from "@/lib/inspiration/trending-formats";
import { popularCreatorExistsSql } from "@/lib/inspiration/trending-creator-filter";
import { mediaKeyFromUrl } from "@/lib/inspiration/media-key";
import { resolvedDailyLimitMinutes } from "@/lib/inspiration/asr-budget";
import { claimTrendDelivery, mintNonce } from "@/lib/discord/trending/deliver";
import { runInspirationBackfill, type VideoCandidate } from "@/lib/discord/trending/backfill";
import { runDeliveryLoop } from "@/worker/trending-drops";
import { Prisma } from "@prisma/client";

function parseArgs(argv: string[]) {
  const i = argv.indexOf("--limit");
  const limit = i >= 0 ? Number(argv[i + 1]) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit < 0)) throw new Error("--limit needs a whole number");
  return { execute: argv.includes("--execute"), noTranscripts: argv.includes("--no-transcripts"), limit };
}

type Row = { id: string; postUrl: string; viewCount: number; tlen: number | null };

async function listVideoCandidates(): Promise<VideoCandidate[]> {
  const [trend, pcv, cache] = await Promise.all([
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT tv."id", tv."postUrl", tv."viewCount", length(tv."transcript")::int AS tlen
      FROM "TrendVideo" tv
      WHERE tv."thumbnailDeadAt" IS NULL AND ${popularCreatorExistsSql("tv")}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT v."id", v."postUrl", v."viewCount", length(v."transcript")::int AS tlen
      FROM "PublicCreatorVideo" v JOIN "PublicCreator" c ON c."id" = v."creatorId"
      WHERE c."isPopular" = true AND v."thumbnailDeadAt" IS NULL`),
    prisma.$queryRaw<{ mediaKey: string; tlen: number }[]>(Prisma.sql`
      SELECT "mediaKey", length("transcript")::int AS tlen FROM "TranscriptCache"`),
  ]);
  const cached = new Map(cache.map((c) => [c.mediaKey, c.tlen]));
  const toCandidate = (sourceType: VideoCandidate["sourceType"]) => (r: Row): VideoCandidate => {
    const key = mediaKeyFromUrl(r.postUrl)?.key;
    const tlen = r.tlen && r.tlen > 0 ? r.tlen : key ? cached.get(key) ?? null : null;
    return { sourceType, sourceId: r.id, postUrl: r.postUrl, viewCount: r.viewCount, transcriptChars: tlen };
  };
  return [...trend.map(toCandidate("TREND_VIDEO")), ...pcv.map(toCandidate("PUBLIC_CREATOR_VIDEO"))];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const membership = getDiscordMembershipConfig();
  const report = await runInspirationBackfill(
    { ...opts, inspirationUrl: `${appUrl()}/inspiration` },
    {
      trendingDropsEnabled: () => getTrendingDropsEnabled({ fresh: true }),
      platformFeeds: () =>
        prisma.discordTrendingFeedConfig.findMany({
          where: { brandId: null },
          select: { id: true, channelId: true, enabled: true, blockedAt: true },
        }),
      botToken: () => (membership.configured ? membership.value.botToken : null),
      listFormats: () => listPublishedTrendingFormats(),
      formatLedger: {
        list: (feedConfigId) =>
          prisma.discordFormatDigest.findMany({
            where: { feedConfigId },
            select: { id: true, day: true, status: true, formatIds: true },
          }),
        create: (data) => prisma.discordFormatDigest.create({ data, select: { id: true } }),
        update: async (id, data) => {
          await prisma.discordFormatDigest.update({ where: { id }, data });
        },
      },
      postEmbed: (token, channelId, embed) => postChannelEmbed(token, channelId, embed, mintNonce(), { silent: true }),
      listVideoCandidates,
      findDeliveredMediaIdentities: async (feedConfigId, keys) => {
        const rows = await prisma.discordTrendDelivery.findMany({
          where: { feedConfigId, mediaIdentity: { in: keys } },
          select: { mediaIdentity: true },
        });
        return new Set(rows.map((r) => r.mediaIdentity));
      },
      claimVideo: async (input) => {
        const claim = await claimTrendDelivery(prisma, input);
        return claim.claimed ? { claimed: true, deliveryId: claim.delivery.id } : { claimed: false };
      },
      deliver: async (deliveryId) => {
        await runDeliveryLoop(deliveryId, new Date());
        const row = await prisma.discordTrendDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
        return {
          status: row.status,
          nextAttemptAt: row.nextAttemptAt,
          messagesSent: (row.discordMessageId ? 1 : 0) + (row.threadId ? 1 : 0) + row.chunksSent,
        };
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => new Date(),
      log: (line) => console.log(line),
    },
  );

  const asrDays = Math.ceil(report.estimatedAsrMinutes / resolvedDailyLimitMinutes());
  console.log(`\n${opts.execute ? "EXECUTE" : "DRY RUN"}${opts.noTranscripts ? " --no-transcripts" : ""}`);
  console.log(`formats to post:      ${report.formats} (${report.formatMessages} messages)`);
  console.log(`videos to post:       ${report.videos} (${report.videosWithTranscript} already have a transcript)`);
  console.log(`discord calls:        ~${report.estimatedMessages}`);
  console.log(`estimated time:       ~${report.estimatedMinutes} min at one call / 2s`);
  console.log(
    `estimated ASR:        ${report.videosNeedingAsr} videos × ~1 min = ${report.estimatedAsrMinutes} min ≈ $${report.estimatedAsrUsd} (Groq $0.04/audio-hour); ~${asrDays} day(s) of the ${resolvedDailyLimitMinutes()} min/day ASR cap`,
  );
  if (report.refused.length > 0) {
    console.log(`\n${opts.execute ? "REFUSED" : "WOULD REFUSE --execute"}:`);
    for (const r of report.refused) console.log(`  - ${r}`);
  }
  if (opts.execute) console.log(`\nposted: ${report.formatsPosted} formats, ${report.videosPosted} videos`);
  if (report.stoppedEarly) console.log(`stopped early: ${report.stoppedEarly}`);
  return opts.execute && report.refused.length > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
