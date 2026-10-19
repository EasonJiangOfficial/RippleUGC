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
 * SAFE TO RE-RUN. Two bounds keep a second run from re-boosting a deal the
 * creator later switched to normal on purpose:
 *   · Only the OLD sweep's notices count (title "Boosting stopped on ..."). The
 *     new sweep writes the same notification type with a different title.
 *   · The deal must be untouched since its last old notice (`updatedAt` within
 *     a few minutes of it: the old sweep flipped the row and wrote the notice in
 *     the same pass). A restore, or any later switch or edit, moves `updatedAt`
 *     past that, so the deal is left alone and printed as changed since.
 *
 * DRY RUN by default (prints what it would change). `--apply` writes.
 *   npx tsx scripts/restore-lapsed-boosted-deals.ts [--apply]
 */
import { PrismaClient } from "@prisma/client";

const APPLY = process.argv.includes("--apply");
/** The old (pre-2026-10-19) sweep's notice title. The new sweep never writes it. */
const OLD_SWEEP_TITLE = "Boosting stopped on ";
/** How far after its last old notice a row may have been written by that same sweep pass. */
const UNTOUCHED_SLACK_MS = 10 * 60_000;
const prisma = new PrismaClient();

async function main() {
  const notices = await prisma.notification.findMany({
    where: {
      type: "BOOSTED_CAMPAIGN_SUSPENDED",
      title: { startsWith: OLD_SWEEP_TITLE },
      linkUrl: { startsWith: "/campaigns/" },
    },
    select: { userId: true, linkUrl: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const byDeal = new Map<string, { userId: string; at: Date; last: Date }>();
  for (const n of notices) {
    const id = n.linkUrl!.slice("/campaigns/".length);
    const seen = byDeal.get(id);
    if (!seen) byDeal.set(id, { userId: n.userId, at: n.createdAt, last: n.createdAt });
    else seen.last = n.createdAt;
  }
  let restored = 0;
  for (const [id, { userId, at, last }] of byDeal) {
    const untouchedUntil = new Date(last.getTime() + UNTOUCHED_SLACK_MS);
    const where = {
      id,
      userId,
      fulfilment: "NORMAL" as const,
      boostedAt: null,
      archivedAt: null,
      updatedAt: { lte: untouchedUntil },
    };
    const match = await prisma.campaign.count({ where });
    console.log(`${id}: ${match ? (APPLY ? "restoring to BOOSTED" : "would restore to BOOSTED") : "left alone (not NORMAL, archived, or changed since)"}`);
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
