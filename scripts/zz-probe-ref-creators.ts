/**
 * READ-ONLY production probe — `ref:` placeholder PublicCreator rows.
 * SELECT / findMany only. Delete after use.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { writeFileSync } from "node:fs";

function igShortcodeFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  return m?.[1] ?? null;
}

async function main() {
  const refs = await prisma.publicCreator.findMany({
    where: { username: { startsWith: "ref:", mode: "insensitive" } },
    select: {
      id: true,
      platform: true,
      username: true,
      displayName: true,
      profilePicUrl: true,
      followerCount: true,
      source: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
      popularNicheId: true,
      maxVideoViews: true,
      igUserId: true,
      profileSyncedAt: true,
      lastScrapedAt: true,
      createdAt: true,
      updatedAt: true,
      videos: {
        select: {
          id: true,
          platformVideoId: true,
          postUrl: true,
          caption: true,
          viewCount: true,
          thumbnailUrl: true,
          thumbnailDeadAt: true,
          retiredAt: true,
          createdAt: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const totalCreators = await prisma.publicCreator.count();
  const totalPopular = await prisma.publicCreator.count({
    where: { isPopular: true },
  });

  // ── Aggregates ────────────────────────────────────────────────────────────
  const by = (f: (r: (typeof refs)[number]) => string) => {
    const m = new Map<string, number>();
    for (const r of refs) m.set(f(r), (m.get(f(r)) ?? 0) + 1);
    return Object.fromEntries([...m.entries()].sort());
  };

  const videoCount = refs.reduce((n, r) => n + r.videos.length, 0);

  console.log("═══ REF: PLACEHOLDER PublicCreator ROWS ═══");
  console.log("total PublicCreator rows in prod :", totalCreators);
  console.log("total isPopular=true rows        :", totalPopular);
  console.log("ref: rows                        :", refs.length);
  console.log("attached PublicCreatorVideo rows :", videoCount);
  console.log("");
  console.log("by platform        :", by((r) => r.platform));
  console.log("by source          :", by((r) => r.source));
  console.log("by isPopular       :", by((r) => String(r.isPopular)));
  console.log("by promotedByAdmin :", by((r) => String(r.promotedByAdmin)));
  console.log("by excludedByAdmin :", by((r) => String(r.excludedByAdmin)));
  console.log("by autoActive      :", by((r) => String(r.autoActive)));
  console.log(
    "platform x isPopular:",
    by((r) => `${r.platform}/isPopular=${r.isPopular}`),
  );
  console.log("videos per ref row :", by((r) => `${r.videos.length} videos`));
  console.log(
    "displayName set    :",
    by((r) => (r.displayName ? "has displayName" : "NULL displayName")),
  );
  console.log(
    "profilePicUrl set  :",
    by((r) => (r.profilePicUrl ? "has avatar" : "NULL avatar")),
  );
  console.log(
    "igUserId set       :",
    by((r) => (r.igUserId ? "has igUserId" : "NULL igUserId")),
  );

  // ── Timeline: is the bleed ongoing? ───────────────────────────────────────
  console.log("");
  console.log("═══ TIMELINE (createdAt, by day — FULL, untruncated) ═══");
  const byDay = new Map<string, number>();
  for (const r of refs) {
    const d = r.createdAt.toISOString().slice(0, 10);
    byDay.set(d, (byDay.get(d) ?? 0) + 1);
  }
  for (const [d, n] of [...byDay.entries()].sort()) {
    console.log(`  ${d}  ${String(n).padStart(4)} created`);
  }
  const newest = refs.at(-1);
  const oldest = refs.at(0);
  console.log("oldest createdAt:", oldest?.createdAt?.toISOString());
  console.log("newest createdAt:", newest?.createdAt?.toISOString());
  console.log("now             :", new Date().toISOString());
  if (newest) {
    const hrs =
      (Date.now() - newest.createdAt.getTime()) / 3_600_000;
    console.log("newest row age  :", hrs.toFixed(1), "hours");
  }
  console.log("");
  console.log("═══ VIDEO createdAt by day (ingest activity) ═══");
  const vByDay = new Map<string, number>();
  for (const r of refs)
    for (const v of r.videos) {
      const d = v.createdAt.toISOString().slice(0, 10);
      vByDay.set(d, (vByDay.get(d) ?? 0) + 1);
    }
  for (const [d, n] of [...vByDay.entries()].sort())
    console.log(`  ${d}  ${String(n).padStart(4)} videos`);

  // ── Duplicate analysis ────────────────────────────────────────────────────
  const refVideoIds = refs.flatMap((r) => r.videos.map((v) => v.platformVideoId));
  const refShortcodes = refs.flatMap((r) =>
    r.videos.map((v) => igShortcodeFromUrl(v.postUrl)).filter(Boolean),
  ) as string[];
  const refPostUrls = refs.flatMap((r) =>
    r.videos.map((v) => v.postUrl).filter(Boolean),
  );

  // Same platformVideoId under a NON-ref creator
  const twinsById = refVideoIds.length
    ? await prisma.publicCreatorVideo.findMany({
        where: {
          platformVideoId: { in: refVideoIds },
          creator: { username: { not: { startsWith: "ref:" } } },
        },
        select: {
          id: true,
          platformVideoId: true,
          postUrl: true,
          viewCount: true,
          creator: {
            select: {
              id: true,
              username: true,
              platform: true,
              isPopular: true,
              igUserId: true,
            },
          },
        },
      })
    : [];

  // Same postUrl under a NON-ref creator
  const twinsByUrl = refPostUrls.length
    ? await prisma.publicCreatorVideo.findMany({
        where: {
          postUrl: { in: refPostUrls },
          creator: { username: { not: { startsWith: "ref:" } } },
        },
        select: {
          id: true,
          platformVideoId: true,
          postUrl: true,
          creator: {
            select: { id: true, username: true, platform: true, isPopular: true },
          },
        },
      })
    : [];

  // TrendVideo overlap (a trend row may know the real author of the same clip)
  const trendById = refVideoIds.length
    ? await prisma.trendVideo.findMany({
        where: { platformVideoId: { in: refVideoIds } },
        select: {
          id: true,
          platform: true,
          platformVideoId: true,
          creatorHandle: true,
          postUrl: true,
        },
      })
    : [];
  const trendByUrl = refPostUrls.length
    ? await prisma.trendVideo.findMany({
        where: { postUrl: { in: refPostUrls } },
        select: {
          id: true,
          platform: true,
          platformVideoId: true,
          creatorHandle: true,
          postUrl: true,
        },
      })
    : [];

  const twinByVid = new Map(twinsById.map((t) => [t.platformVideoId, t]));
  const twinByUrlMap = new Map(twinsByUrl.map((t) => [t.postUrl, t]));
  const trendByVid = new Map(trendById.map((t) => [t.platformVideoId, t]));
  const trendByUrlMap = new Map(trendByUrl.map((t) => [t.postUrl, t]));

  console.log("");
  console.log("═══ DUPLICATE / RESOLVABILITY ANALYSIS ═══");
  console.log("ref videos total                    :", refVideoIds.length);
  console.log("IG shortcodes recoverable from URL  :", refShortcodes.length);
  console.log("twin PublicCreatorVideo by video id :", twinsById.length);
  console.log("twin PublicCreatorVideo by postUrl  :", twinsByUrl.length);
  console.log("TrendVideo match by video id        :", trendById.length);
  console.log("TrendVideo match by postUrl         :", trendByUrl.length);

  let dupes = 0;
  let resolvableNoTwin = 0;
  let orphans = 0;
  const rows: Record<string, unknown>[] = [];

  console.log("");
  console.log("═══ FULL ENUMERATION (every ref: row, untruncated) ═══");
  for (const r of refs) {
    const vids = r.videos;
    let twinUser: string | null = null;
    let twinCreatorId: string | null = null;
    let twinPopular: boolean | null = null;
    let via = "";
    for (const v of vids) {
      const t = twinByVid.get(v.platformVideoId) ?? twinByUrlMap.get(v.postUrl);
      if (t) {
        twinUser = t.creator.username;
        twinCreatorId = t.creator.id;
        twinPopular = t.creator.isPopular;
        via = twinByVid.has(v.platformVideoId) ? "pcv:videoId" : "pcv:postUrl";
        break;
      }
      const tr =
        trendByVid.get(v.platformVideoId) ?? trendByUrlMap.get(v.postUrl);
      if (tr?.creatorHandle) {
        twinUser = tr.creatorHandle;
        via = "trendVideo.creatorHandle";
        break;
      }
    }
    const resolvable = Boolean(twinUser) || Boolean(r.igUserId);
    if (twinCreatorId) dupes += 1;
    else if (resolvable) resolvableNoTwin += 1;
    else orphans += 1;

    const line = {
      id: r.id,
      username: r.username,
      platform: r.platform,
      source: r.source,
      isPopular: r.isPopular,
      promotedByAdmin: r.promotedByAdmin,
      excludedByAdmin: r.excludedByAdmin,
      maxVideoViews: r.maxVideoViews,
      igUserId: r.igUserId,
      displayName: r.displayName,
      videos: vids.length,
      topViews: Math.max(0, ...vids.map((v) => v.viewCount)),
      postUrls: vids.map((v) => v.postUrl),
      shortcodes: vids.map((v) => igShortcodeFromUrl(v.postUrl)),
      captionHead: vids[0]?.caption?.slice(0, 60) ?? null,
      twinUser,
      twinCreatorId,
      twinPopular,
      via,
      createdAt: r.createdAt.toISOString(),
    };
    rows.push(line);
    console.log(
      [
        r.createdAt.toISOString().slice(0, 16),
        r.platform.padEnd(9),
        r.username.padEnd(34),
        `pop=${String(r.isPopular).padEnd(5)}`,
        `src=${r.source.padEnd(8)}`,
        `promo=${String(r.promotedByAdmin).padEnd(5)}`,
        `excl=${String(r.excludedByAdmin).padEnd(5)}`,
        `vids=${String(vids.length).padStart(2)}`,
        `maxViews=${String(r.maxVideoViews).padStart(9)}`,
        `topViews=${String(Math.max(0, ...vids.map((v) => v.viewCount))).padStart(9)}`,
        `igUserId=${r.igUserId ?? "-"}`,
        `twin=${twinUser ?? "-"}${via ? `(${via})` : ""}`,
        `url=${vids[0]?.postUrl ?? "-"}`,
      ].join(" "),
    );
  }

  console.log("");
  console.log("═══ VERDICT ═══");
  console.log("genuine duplicates (twin PublicCreator exists):", dupes);
  console.log("resolvable but no twin row                   :", resolvableNoTwin);
  console.log("orphans (no resolution path)                 :", orphans);
  console.log(
    "ref rows currently ON Popular Creators        :",
    refs.filter((r) => r.isPopular).length,
  );

  // What share of the Popular surface is polluted?
  console.log("");
  console.log(
    "Popular surface pollution: %d of %d popular rows are ref: stubs (%s%%)",
    refs.filter((r) => r.isPopular).length,
    totalPopular,
    ((refs.filter((r) => r.isPopular).length / Math.max(1, totalPopular)) * 100).toFixed(1),
  );

  writeFileSync(
    process.env.PROBE_OUT ?? "/tmp/ref-probe.json",
    JSON.stringify({ rows, twinsById, twinsByUrl, trendById, trendByUrl }, null, 2),
  );
  console.log("full JSON →", process.env.PROBE_OUT ?? "/tmp/ref-probe.json");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
