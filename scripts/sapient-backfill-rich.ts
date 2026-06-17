/**
 * Backfill the rich payload (manipulation, buyMoments + refresh timeline/moments)
 * on already-COMPLETE SapientScan rows that predate those columns. settle no-ops
 * on terminal scans, so this re-fetches + writes directly.
 * Usage: tsx scripts/sapient-backfill-rich.ts   (needs SAPIENT_API_KEY + DATABASE_URL)
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getScan } from "@/lib/sapient/client";

const asJson = (v: unknown): Prisma.InputJsonValue =>
  (v ?? Prisma.JsonNull) as Prisma.InputJsonValue;

async function main(): Promise<void> {
  const rows = await prisma.sapientScan.findMany({
    where: { status: "COMPLETE", scanId: { not: null } },
    select: { id: true, scanId: true },
  });
  console.log(`backfilling ${rows.length} complete scan(s)…`);
  for (const r of rows) {
    if (!r.scanId) continue;
    try {
      const scan = await getScan(r.scanId);
      await prisma.sapientScan.update({
        where: { id: r.id },
        data: {
          timeline: asJson(scan.timeline),
          moments: asJson(scan.moments),
          manipulation: asJson(scan.manipulation),
          buyMoments: asJson(scan.buy_moments),
        },
      });
      console.log(`  ${r.scanId} ✓`);
    } catch (e) {
      console.error(`  ${r.scanId} ✗`, e instanceof Error ? e.message : e);
    }
  }
}

void main().then(() => process.exit(0));
