/**
 * TEMP (not committed) — verify the #1049 float64 fix the moment production
 * scrapes again.
 *
 * #1049 merged 2026-07-25T05:49:22Z. The newest Instagram row at the time of
 * writing was 04:54:16Z — 55 minutes EARLIER — so the fix has never been
 * exercised and its lossy rate is unmeasurable. This prints one line only when
 * rows newer than the deploy exist, so it can be polled without noise.
 *
 * Exit 0 = nothing new yet (silent). Exit 0 with output = verdict available.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx zz-watch-postfix-scrape.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** Stored digits are exactly what JS prints for the float64 -> it went through a number. */
function wentThroughFloat64(id: string): boolean {
  if (!/^[0-9]+$/.test(id)) return false;
  if (id.length < 17) return false;
  return String(Number(id)) === id;
}

/** #1049 (float64 ids) merged here. */
const FIX_1049_AT = new Date("2026-07-25T05:49:22Z");
/** #1059 (PublicCreator.followerCount/profilePicUrl) merged here. */
const FIX_1059_AT = new Date("2026-07-25T07:31:20Z");

async function main() {
  // ── #1049: are newly-scraped Instagram ids still float64-lossy? ──────────
  const rows = await prisma.publicCreatorVideo.findMany({
    where: {
      createdAt: { gt: FIX_1049_AT },
      creator: { platform: "INSTAGRAM" },
    },
    select: { platformVideoId: true, createdAt: true },
  });

  if (rows.length > 0) {
    const lossy = rows.filter((r) => wentThroughFloat64(r.platformVideoId)).length;
    const pct = ((lossy / rows.length) * 100).toFixed(1);
    const newest = rows.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).createdAt;
    const verdict =
      lossy === 0
        ? "PASS — #1049 confirmed fixed in production"
        : `FAIL — scraper STILL minting lossy ids (${pct}%)`;
    console.log(
      `[postfix-scrape] #1049: ${rows.length} Instagram rows since the fix; ` +
        `lossy=${lossy} (${pct}%); newest=${newest.toISOString()} :: ${verdict}`,
    );
  }

  // ── #1059: has any creator profile sync landed since that fix deployed? ──
  const synced = await prisma.publicCreator.count({
    where: { profileSyncedAt: { not: null } },
  });
  if (synced > 0) {
    const withPic = await prisma.publicCreator.count({
      where: { profilePicUrl: { not: null } },
    });
    const withFollowers = await prisma.publicCreator.count({
      where: { followerCount: { gt: 0 } },
    });
    const total = await prisma.publicCreator.count();
    console.log(
      `[postfix-scrape] #1059: profileSyncedAt set on ${synced}/${total}; ` +
        `profilePicUrl=${withPic}; followerCount>0=${withFollowers} :: ` +
        (withPic > 0 || withFollowers > 0
          ? "PASS — #1059 populating fields in production"
          : "ATTENTION — sync ran but wrote neither field; investigate"),
    );
  }

  // Nothing printed at all => neither fix has been exercised yet (silent).
  void FIX_1059_AT;
}

main()
  .catch((e) => {
    console.log(`[postfix-scrape] query error: ${(e as Error).message.slice(0, 120)}`);
  })
  .finally(() => prisma.$disconnect());
