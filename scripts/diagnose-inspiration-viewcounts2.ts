/**
 * Deeper diagnostic — break down the 83 zero-view PublicCreatorVideo rows by
 * platform + creator, and pull a sample to see what they look like.
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main() {
  // Pull all zero-view rows
  const zeroRows = await prisma.publicCreatorVideo.findMany({
    where: { viewCount: 0 },
    include: {
      creator: {
        select: { platform: true, username: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  console.log(`Found ${zeroRows.length} PublicCreatorVideo rows with viewCount=0`);

  // Group by platform + creator
  const byKey = new Map<string, number>();
  for (const r of zeroRows) {
    const key = `${r.creator.platform}:@${r.creator.username}`;
    byKey.set(key, (byKey.get(key) ?? 0) + 1);
  }
  console.log("\nZero-view rows by (platform, creator):");
  const sorted = [...byKey.entries()].sort((a, b) => b[1] - a[1]);
  for (const [key, count] of sorted) {
    console.log(`  ${key.padEnd(40)} ${count}`);
  }

  console.log("\nSample zero-view rows (first 10):");
  for (const r of zeroRows.slice(0, 10)) {
    console.log(
      `  ${r.creator.platform.padEnd(10)} @${r.creator.username.padEnd(20).slice(0, 20)} ` +
        `pid=${r.platformVideoId.slice(0, 20).padEnd(20)} ` +
        `views=${r.viewCount} likes=${r.likeCount} comments=${r.commentCount} ` +
        `created=${r.createdAt.toISOString().slice(0, 19)} ` +
        `posted=${r.postedAt.toISOString().slice(0, 19)}`,
    );
    console.log(`     postUrl: ${r.postUrl}`);
  }

  // Look at @eason.lifts specifically — user might have flagged this
  console.log("\n@eason.lifts videos (TikTok):");
  const easonLifts = await prisma.publicCreatorVideo.findMany({
    where: { creator: { username: "eason.lifts", platform: "TIKTOK" } },
    orderBy: { postedAt: "desc" },
    take: 10,
    select: {
      platformVideoId: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postUrl: true,
      postedAt: true,
    },
  });
  for (const r of easonLifts) {
    console.log(
      `  views=${String(r.viewCount).padStart(7)} likes=${String(r.likeCount).padStart(5)} ` +
        `posted=${r.postedAt.toISOString().slice(0, 10)} ${r.postUrl}`,
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
