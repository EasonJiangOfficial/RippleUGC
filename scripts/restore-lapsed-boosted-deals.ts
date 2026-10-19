/**
 * Restore the boosted UGC deals the old daily charge sweep switched to NORMAL.
 *
 * Owner, 2026-10-19: "naw it'll just be there but u cant post more vids unless u
 * switch it back to normal campaign". Until that ruling, the sweep rewrote a
 * lapsed or unpaid deal to `fulfilment: NORMAL, boostedAt: null` and sent a
 * BOOSTED_CAMPAIGN_SUSPENDED notice. Production read 2026-10-19: 4 such deals,
 * all unarchived; 2 owners are MAX again and still stuck on NORMAL, and 3 deals
 * still hold only partner-run accounts, so they cannot post at all.
 *
 * This puts each one back to BOOSTED. `boostedAt` becomes the FIRST suspension
 * notice, so a restored deal joins the back of the included-slot queue and never
 * takes a free slot from a deal that kept its boost. From then on the deal
 * follows the new rule: covered deals post; uncovered ones are blocked with the
 * switch-to-normal option. A deal that was archived, re-boosted, or changed owner
 * since is left alone.
 *
 * DRY RUN by default (prints what it would change). `--apply` writes.
 *   npx tsx scripts/restore-lapsed-boosted-deals.ts [--apply]
 */
import { PrismaClient } from "@prisma/client";

const APPLY = process.argv.includes("--apply");
const prisma = new PrismaClient();

async function main() {
  const notices = await prisma.notification.findMany({
    where: { type: "BOOSTED_CAMPAIGN_SUSPENDED", linkUrl: { startsWith: "/campaigns/" } },
    select: { userId: true, linkUrl: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const firstNotice = new Map<string, { userId: string; at: Date }>();
  for (const n of notices) {
    const id = n.linkUrl!.slice("/campaigns/".length);
    if (!firstNotice.has(id)) firstNotice.set(id, { userId: n.userId, at: n.createdAt });
  }
  let restored = 0;
  for (const [id, { userId, at }] of firstNotice) {
    const where = { id, userId, fulfilment: "NORMAL" as const, boostedAt: null, archivedAt: null };
    const match = await prisma.campaign.count({ where });
    console.log(`${id}: ${match ? (APPLY ? "restoring to BOOSTED" : "would restore to BOOSTED") : "left alone"}`);
    if (match && APPLY) {
      restored += (await prisma.campaign.updateMany({ where, data: { fulfilment: "BOOSTED", boostedAt: at } })).count;
    }
  }
  console.log(APPLY ? `restored ${restored}` : "dry run: nothing written (pass --apply)");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
