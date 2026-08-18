/** READ-ONLY probe: (A) is publishing actually broken? (B) rotation starvation. */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const now = new Date();

  // ─────────────── A. PUBLISHING ───────────────
  console.log("\n============ A. PUBLISHING ============");
  const byStatus = await prisma.scheduledPost.groupBy({ by: ["status"], _count: { _all: true } });
  console.log("ScheduledPost by status (all time):");
  for (const r of byStatus.sort((a, b) => b._count._all - a._count._all)) console.log(`  ${r.status.padEnd(20)} ${r._count._all}`);

  const overdue = await prisma.scheduledPost.findMany({
    where: { status: { in: ["SCHEDULED", "PUBLISHING"] }, scheduledAt: { lt: now } },
    select: { id: true, status: true, scheduledAt: true, videoId: true, updatedAt: true, publishJobId: true, userId: true },
    orderBy: { scheduledAt: "asc" },
  });
  console.log(`\nOVERDUE (scheduledAt < now, still SCHEDULED/PUBLISHING): ${overdue.length}`);
  const buckets = new Map<string, number>();
  for (const p of overdue) {
    const days = Math.floor((now.getTime() - p.scheduledAt.getTime()) / 86400e3);
    const b = days === 0 ? "a_<1d" : days < 7 ? "b_1-7d" : days < 30 ? "c_7-30d" : "d_>30d";
    const k = `${b} ${p.status.padEnd(11)} ${p.videoId ? "hasVideo" : "noVideo "} ${p.publishJobId ? "hasJobId" : "noJobId"}`;
    buckets.set(k, (buckets.get(k) ?? 0) + 1);
  }
  for (const [k, v] of [...buckets.entries()].sort()) console.log(`  ${k}  ${v}`);

  const stuckPublishing = overdue.filter((p) => p.status === "PUBLISHING");
  console.log(`\n  ALL stuck in PUBLISHING (${stuckPublishing.length}):`);
  for (const p of stuckPublishing)
    console.log(`    ${p.id} due=${p.scheduledAt.toISOString()} upd=${p.updatedAt.toISOString()} job=${p.publishJobId ?? "-"} video=${p.videoId ? "y" : "n"}`);

  console.log(`\n  Overdue SCHEDULED **with a video** (real "not publishing" candidates), 20 oldest:`);
  const withVideo = overdue.filter((p) => p.status === "SCHEDULED" && p.videoId);
  console.log(`    count=${withVideo.length}`);
  for (const p of withVideo.slice(0, 20))
    console.log(`    ${p.id} due=${p.scheduledAt.toISOString()} upd=${p.updatedAt.toISOString()} job=${p.publishJobId ?? "-"}`);

  // Per-target outcomes, last 14d
  const since = new Date(now.getTime() - 14 * 86400e3);
  const tgt = await prisma.postTarget.groupBy({ by: ["status"], where: { updatedAt: { gte: since } }, _count: { _all: true } });
  console.log(`\nPostTarget by status (updated in last 14d):`);
  for (const r of tgt.sort((a, b) => b._count._all - a._count._all)) console.log(`  ${r.status.padEnd(20)} ${r._count._all}`);

  // Published throughput per day
  const pub = await prisma.postTarget.findMany({ where: { publishedAt: { gte: since } }, select: { publishedAt: true } });
  const perDay = new Map<string, number>();
  for (const p of pub) { const d = p.publishedAt!.toISOString().slice(0, 10); perDay.set(d, (perDay.get(d) ?? 0) + 1); }
  console.log(`\nPostTargets PUBLISHED per day (last 14d), total ${pub.length}:`);
  for (const [d, c] of [...perDay.entries()].sort()) console.log(`  ${d}  ${c}`);

  // Error logs on recent posts
  const errLogs = await prisma.postLog.findMany({
    where: { level: "ERROR", createdAt: { gte: since } },
    select: { message: true, createdAt: true }, orderBy: { createdAt: "desc" },
  });
  console.log(`\nPostLog ERROR rows last 14d: ${errLogs.length}`);
  const reasons = new Map<string, number>();
  for (const l of errLogs) { const k = l.message.slice(0, 120).replace(/\s+/g, " "); reasons.set(k, (reasons.get(k) ?? 0) + 1); }
  for (const [k, v] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(4)} x ${k}`);

  // ─────────────── B. ROTATION STARVATION ───────────────
  console.log("\n\n============ B. ROTATION ============");
  const nullsOrder = await prisma.$queryRawUnsafe<Array<{ username: string; lastscrapedat: Date | null }>>(
    `SELECT username, "lastScrapedAt" AS lastscrapedat FROM "PublicCreator" ORDER BY "lastScrapedAt" ASC LIMIT 5`,
  );
  const nullsOrderTail = await prisma.$queryRawUnsafe<Array<{ username: string; lastscrapedat: Date | null }>>(
    `SELECT username, "lastScrapedAt" AS lastscrapedat FROM "PublicCreator" ORDER BY "lastScrapedAt" ASC LIMIT 5 OFFSET (SELECT COUNT(*)-5 FROM "PublicCreator")`,
  );
  console.log("Postgres ORDER BY lastScrapedAt ASC — FIRST 5 rows:");
  for (const r of nullsOrder) console.log(`    ${String(r.lastscrapedat)}  ${r.username}`);
  console.log("Postgres ORDER BY lastScrapedAt ASC — LAST 5 rows:");
  for (const r of nullsOrderTail) console.log(`    ${String(r.lastscrapedat)}  ${r.username}`);

  const counts = await prisma.$queryRawUnsafe<Array<{ bucket: string; n: bigint }>>(`
    SELECT CASE WHEN "lastScrapedAt" IS NULL THEN 'NEVER scraped' ELSE 'has lastScrapedAt' END AS bucket,
           COUNT(*) AS n FROM "PublicCreator" GROUP BY 1`);
  console.log("\nPublicCreator (all 630):");
  for (const c of counts) console.log(`    ${c.bucket.padEnd(20)} ${c.n}`);

  console.log("\nAll never-scraped creators, by platform + isPopular:");
  const never = await prisma.publicCreator.findMany({
    where: { lastScrapedAt: null },
    select: { id: true, platform: true, username: true, isPopular: true, source: true, createdAt: true, _count: { select: { videos: true } } },
    orderBy: { createdAt: "asc" },
  });
  const grp = new Map<string, number>();
  for (const c of never) { const k = `${c.platform}/${c.isPopular ? "popular" : "stray  "}/${c.source}`; grp.set(k, (grp.get(k) ?? 0) + 1); }
  for (const [k, v] of [...grp.entries()].sort()) console.log(`    ${k.padEnd(32)} ${v}`);
  console.log(`    TOTAL never scraped: ${never.length}`);
  const neverScrapable = never.filter((c) => c.platform === "INSTAGRAM" || c.platform === "TIKTOK");
  console.log(`    of which on a SCRAPABLE platform (IG/TT): ${neverScrapable.length}`);
  console.log(`    oldest never-scraped createdAt: ${never[0]?.createdAt.toISOString()}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
