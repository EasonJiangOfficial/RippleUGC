/** TEMP — does the RapidAPI TikTok scraper already store a PLAYABLE mediaUrl?
 *  If yes, yt-dlp (and its 402-ing proxy) is unnecessary for TikTok. READ-ONLY. */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const rows = await prisma.publicCreatorVideo.findMany({
    where: { creator: { platform: "TIKTOK" }, mediaUrl: { not: null } },
    select: { id: true, mediaUrl: true, postUrl: true, updatedAt: true, creator: { select: { username: true } } },
    orderBy: { updatedAt: "desc" },
    take: 5,
  });
  const total = await prisma.publicCreatorVideo.count({ where: { creator: { platform: "TIKTOK" } } });
  const withMedia = await prisma.publicCreatorVideo.count({
    where: { creator: { platform: "TIKTOK" }, mediaUrl: { not: null } },
  });
  console.log(`\nTikTok PublicCreatorVideo rows: ${total}; with a stored mediaUrl: ${withMedia}\n`);

  for (const r of rows) {
    let host = "?";
    try { host = new URL(r.mediaUrl!).hostname; } catch { host = "UNPARSEABLE"; }
    process.stdout.write(`  @${r.creator.username.padEnd(20)} host=${host.padEnd(34)} `);
    // Fetch WITHOUT any proxy — exactly what the mirror worker would do.
    try {
      const res = await fetch(r.mediaUrl!, {
        headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" },
      });
      const ct = res.headers.get("content-type") ?? "";
      if (!res.ok) { console.log(`HTTP ${res.status}`); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      const isMp4 = buf.length > 12 && buf.subarray(4, 8).toString() === "ftyp";
      console.log(`HTTP 200  ${ct}  ${buf.length}B  ${isMp4 ? "REAL MP4 ✓" : "not-mp4"}`);
    } catch (e) {
      console.log(`FAIL ${(e as Error).message.slice(0, 40)}`);
    }
  }
  console.log();
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
