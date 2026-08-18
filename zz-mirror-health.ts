/** TEMP — how often does the inspiration video mirror actually succeed?
 *  A row that was ATTEMPTED (videoMirrorAttemptedAt set) but has no
 *  mirroredVideoKey is a failure the user saw as "couldn't be downloaded".
 *  READ-ONLY. */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function report(label: string, delegate: any, platformPath: "direct" | "creator") {
  const where = (extra: any) =>
    platformPath === "direct" ? extra : { ...extra };
  const rows = await delegate.findMany({
    where: where({}),
    select: {
      mirroredVideoKey: true,
      videoMirrorAttemptedAt: true,
      mirroredVideoAt: true,
      ...(platformPath === "direct"
        ? { platform: true }
        : { creator: { select: { platform: true } } }),
    },
  });
  const byPlatform = new Map<string, { total: number; attempted: number; mirrored: number; failed: number }>();
  for (const r of rows) {
    const p = platformPath === "direct" ? r.platform : r.creator?.platform;
    if (!p) continue;
    const e = byPlatform.get(p) ?? { total: 0, attempted: 0, mirrored: 0, failed: 0 };
    e.total++;
    if (r.mirroredVideoKey) e.mirrored++;
    if (r.videoMirrorAttemptedAt) e.attempted++;
    // Attempted, still no key => the user hit a failure.
    if (r.videoMirrorAttemptedAt && !r.mirroredVideoKey) e.failed++;
    byPlatform.set(p, e);
  }
  console.log(`\n${label}`);
  for (const [p, e] of [...byPlatform.entries()].sort()) {
    const rate = e.attempted ? ((e.failed / e.attempted) * 100).toFixed(1) : "—";
    console.log(
      `  ${p.padEnd(10)} total=${String(e.total).padStart(6)}  mirrored=${String(e.mirrored).padStart(5)}  ` +
        `attempted=${String(e.attempted).padStart(5)}  FAILED=${String(e.failed).padStart(5)}  (${rate}% of attempts)`,
    );
  }
}

async function main() {
  await report("TrendVideo", prisma.trendVideo, "direct");
  await report("PublicCreatorVideo", prisma.publicCreatorVideo, "creator");
  console.log();
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
