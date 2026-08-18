/** TEMP — exactly which rows attempted a mirror and failed, so the Railway logs
 *  can be grepped for the real yt-dlp error. READ-ONLY. */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  const tv = await prisma.trendVideo.findMany({
    where: { videoMirrorAttemptedAt: { not: null }, mirroredVideoKey: null },
    select: { id: true, platform: true, creatorHandle: true, postUrl: true, videoMirrorAttemptedAt: true, mediaUrl: true },
  });
  console.log(`\nTrendVideo failed mirrors: ${tv.length}`);
  for (const r of tv) {
    console.log(`  ${r.platform}  @${r.creatorHandle}  attempted=${r.videoMirrorAttemptedAt?.toISOString()}`);
    console.log(`     postUrl=${r.postUrl}`);
    console.log(`     mediaUrl stored? ${r.mediaUrl ? "yes" : "NO"}`);
  }
  const pcv = await prisma.publicCreatorVideo.findMany({
    where: { videoMirrorAttemptedAt: { not: null }, mirroredVideoKey: null },
    select: { id: true, postUrl: true, videoMirrorAttemptedAt: true, creator: { select: { username: true, platform: true } } },
  });
  console.log(`\nPublicCreatorVideo failed mirrors: ${pcv.length}`);
  for (const r of pcv) {
    console.log(`  ${r.creator.platform}  @${r.creator.username}  attempted=${r.videoMirrorAttemptedAt?.toISOString()}  ${r.postUrl}`);
  }
  console.log();
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
