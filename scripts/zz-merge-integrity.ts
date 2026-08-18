/**
 * READ-ONLY integrity check on the applied creator merges.
 * Confirms the survivor absorbed the loser's videos rather than losing them,
 * and that the loser row is gone. SELECTs only.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-merge-integrity.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// survivor, loser, expected survivor video count after merge (from the dry-run plan)
const MERGES: Array<[string, string, number | null]> = [
  ["talkswitnick", "nickdpredicts", 22],
  ["alex.sidehustles", "alex.sidehustles ", null],
  ["alexi.trades", "alexi.trades ", null],
  ["lokiemployed", "lokiemployed ", null],
];

async function main() {
  console.log("\n──── APPLIED MERGE INTEGRITY ────");
  for (const [survivor, loser, expected] of MERGES) {
    const s = await prisma.publicCreator.findFirst({
      where: { username: survivor },
      select: {
        id: true, username: true, platform: true, isPopular: true,
        excludedByAdmin: true, promotedByAdmin: true, igUserId: true,
        _count: { select: { videos: true } },
      },
    });
    const l = await prisma.publicCreator.findFirst({
      where: { username: loser },
      select: { id: true },
    });
    const okLoser = l === null;
    const okCount = expected === null || s?._count.videos === expected;
    console.log(
      `\n  [${survivor}]  survivor=${s ? "PRESENT" : "MISSING <-- PROBLEM"}  ` +
        `loser=${okLoser ? "gone (ok)" : "STILL PRESENT <-- PROBLEM"}`,
    );
    if (s) {
      console.log(
        `      videos=${s._count.videos}` +
          (expected !== null
            ? `  expected=${expected}  ${okCount ? "MATCH" : "<-- MISMATCH"}`
            : "") +
          `  popular=${s.isPopular}  excludedByAdmin=${s.excludedByAdmin}` +
          `  promotedByAdmin=${s.promotedByAdmin}  igUserId=${s.igUserId ?? "-"}`,
      );
    }
  }

  // Orphan check: any video pointing at a creator id that no longer exists?
  const orphans = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
    SELECT COUNT(*) AS n FROM "PublicCreatorVideo" v
    WHERE NOT EXISTS (SELECT 1 FROM "PublicCreator" c WHERE c."id" = v."creatorId")
  `);
  console.log(`\n  orphaned PublicCreatorVideo rows (no parent creator): ${orphans[0].n}`);

  // Duplicate (creatorId, platformVideoId) pairs — the merge must not create any.
  const dupPairs = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
    SELECT COUNT(*) AS n FROM (
      SELECT "creatorId", "platformVideoId"
      FROM "PublicCreatorVideo"
      GROUP BY "creatorId", "platformVideoId" HAVING COUNT(*) > 1
    ) d
  `);
  console.log(`  duplicate (creatorId, platformVideoId) groups: ${dupPairs[0].n}`);

  const total = await prisma.publicCreatorVideo.count();
  const creators = await prisma.publicCreator.count();
  console.log(`\n  PublicCreator=${creators}  PublicCreatorVideo=${total}\n`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
