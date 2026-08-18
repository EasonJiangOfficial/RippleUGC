/**
 * TEMP (not committed) — re-measure the open data tasks AFTER the PublicCreatorVideo
 * dedupe deleted 5,916 rows. The existing task briefs quote pre-dedupe counts.
 *
 * READ-ONLY. Covers:
 *   #58  TrendVideo float64 duplicate disease
 *   #50  raw-S3 thumbnail URLs still needing a rewrite to media.rippleugc.com
 *   #27  PublicCreator profile fields never written (profilePicUrl / followerCount)
 *   outage: rows still carrying the "[SENSITIVE]" prefix
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx zz-remaining-data-tasks.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** The stored digits are exactly what JS prints for the float64 -> it went through a number. */
function wentThroughFloat64(id: string): boolean {
  if (!/^[0-9]+$/.test(id)) return false;
  if (id.length < 17) return false;
  return String(Number(id)) === id;
}

const shortcodeOf = (url: string): string | null =>
  url.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

async function main() {
  // ---- #58 TrendVideo duplicates -------------------------------------------
  const tv = await prisma.trendVideo.findMany({
    select: { id: true, platformVideoId: true, postUrl: true, platform: true },
  });
  const igTv = tv.filter((r) => r.platform === "INSTAGRAM");
  const tvGroups = new Map<string, number>();
  let tvLossy = 0;
  for (const r of igTv) {
    if (wentThroughFloat64(r.platformVideoId)) tvLossy++;
    const sc = r.postUrl ? shortcodeOf(r.postUrl) : null;
    if (!sc) continue;
    tvGroups.set(sc, (tvGroups.get(sc) ?? 0) + 1);
  }
  const tvDup = [...tvGroups.values()].filter((n) => n > 1);
  console.log(`\n#58  TrendVideo`);
  console.log(`     total rows: ${tv.length}   Instagram: ${igTv.length}`);
  console.log(`     float64-lossy ids: ${tvLossy}`);
  console.log(
    `     duplicate shortcode groups: ${tvDup.length}  surplus rows: ${tvDup.reduce((a, b) => a + b, 0) - tvDup.length}`,
  );

  // ---- #50 thumbnail URL hosts (post-dedupe) --------------------------------
  console.log(`\n#50  thumbnailUrl hosts still needing rewrite`);
  for (const [name, delegate] of [
    ["PublicCreatorVideo", prisma.publicCreatorVideo],
    ["TrendVideo", prisma.trendVideo],
    ["TrendingFormatExampleVideo", prisma.trendingFormatExampleVideo],
  ] as const) {
    const rows: { thumbnailUrl: string | null }[] = await (delegate as any).findMany({
      where: { thumbnailUrl: { not: null } },
      select: { thumbnailUrl: true },
    });
    const buckets = new Map<string, number>();
    for (const r of rows) {
      const u = r.thumbnailUrl!;
      let key: string;
      if (u.startsWith("[SENSITIVE]")) key = "POISONED (literal placeholder)";
      else {
        try {
          const h = new URL(u).hostname;
          key = h.endsWith(".amazonaws.com")
            ? "raw S3 (needs rewrite)"
            : h === "media.rippleugc.com"
              ? "media.rippleugc.com (good)"
              : h;
        } catch {
          key = "UNPARSEABLE";
        }
      }
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
    }
    console.log(`     ${name}: ${rows.length} rows with a thumbnailUrl`);
    for (const [k, c] of [...buckets.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`       ${String(c).padStart(6)}  ${k}`);
    }
  }

  // ---- #27 PublicCreator profile fields --------------------------------------
  const totalCreators = await prisma.publicCreator.count();
  const withPic = await prisma.publicCreator.count({ where: { profilePicUrl: { not: null } } });
  const withFollowers = await prisma.publicCreator.count({ where: { followerCount: { gt: 0 } } });
  console.log(`\n#27  PublicCreator profile fields`);
  console.log(`     total creators: ${totalCreators}`);
  console.log(`     profilePicUrl set: ${withPic}`);
  console.log(`     followerCount > 0: ${withFollowers}\n`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
