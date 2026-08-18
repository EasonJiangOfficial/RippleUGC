/**
 * TEMP (not committed) — the owner's exact words were: "literally every video that
 * you can actually VIEW IN THE SLIDE OUT does not have a thumbnail".
 *
 * That is a much narrower population than "all rows". A row is viewable in the
 * slide-out only once its video bytes are mirrored to S3 (`mirroredVideoKey`).
 * The mirror is performed by the Railway Inspiration-Scraper — the SAME service
 * whose MEDIA_CDN_URL is the literal "[SENSITIVE]" placeholder. So the rows that
 * are playable should be exactly the rows whose thumbnails got poisoned, which
 * would explain a symptom that looks universal while only 8% of the table is bad.
 *
 * This cross-tabs thumbnail health against playability to confirm or refute that.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx zz-playable-thumbs.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

type Bucket = "cdn" | "rawS3" | "poisoned" | "foreign" | "none";

function bucketOf(u: string | null): Bucket {
  if (!u) return "none";
  if (u.startsWith("[SENSITIVE]")) return "poisoned";
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (h === "media.rippleugc.com") return "cdn";
    if (h.endsWith(".amazonaws.com")) return "rawS3";
    return "foreign";
  } catch {
    return "poisoned";
  }
}

async function main() {
  const rows = await prisma.publicCreatorVideo.findMany({
    select: { thumbnailUrl: true, mirroredVideoKey: true },
  });

  const playable = rows.filter((r) => r.mirroredVideoKey != null);
  const notPlayable = rows.filter((r) => r.mirroredVideoKey == null);

  const tally = (set: typeof rows) => {
    const m = new Map<Bucket, number>();
    for (const r of set) m.set(bucketOf(r.thumbnailUrl), (m.get(bucketOf(r.thumbnailUrl)) ?? 0) + 1);
    return m;
  };

  const order: Bucket[] = ["poisoned", "rawS3", "cdn", "foreign", "none"];
  const render = (label: string, set: typeof rows) => {
    const m = tally(set);
    console.log(`\n  ${label} — ${set.length} rows`);
    for (const b of order) {
      const n = m.get(b) ?? 0;
      if (!n) continue;
      const pct = ((n / set.length) * 100).toFixed(1);
      const verdict =
        b === "poisoned" ? "  <-- BLANK TILE" : b === "cdn" ? "  (renders directly)" : "";
      console.log(`      ${String(n).padStart(6)}  ${pct.padStart(5)}%  ${b}${verdict}`);
    }
  };

  console.log(`\nPublicCreatorVideo — thumbnail health vs. slide-out playability`);
  render("PLAYABLE in the slide-out (mirroredVideoKey set)", playable);
  render("not yet mirrored", notPlayable);
  console.log();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
