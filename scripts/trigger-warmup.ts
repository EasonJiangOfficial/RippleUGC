/**
 * One-off: enqueue a manual warmup job for the most recently linked eligible
 * account. Bypasses /api/engagement/warmup auth — run with .env.local so it
 * connects to prod Redis + DB.
 *
 * Usage: npx dotenv -e .env.local -- npx tsx scripts/trigger-warmup.ts
 */
import { prisma } from "../lib/prisma";
import { warmupQueue, WarmupJobData } from "../lib/queue";

async function main() {
  const eligible = await prisma.connectedAccount.findMany({
    where: {
      autoWarmup: true,
      browserCookies: { not: null },
      disconnectedAt: null,
      OR: [{ cookieExpiresAt: null }, { cookieExpiresAt: { gt: new Date() } }],
    },
    select: {
      id: true,
      platform: true,
      username: true,
      proxyUrl: true,
      fingerprintSeed: true,
    },
    orderBy: { cookieLinkedAt: "desc" },
  });

  if (eligible.length === 0) {
    console.error("❌ No eligible accounts. Need autoWarmup=true + valid cookies.");
    process.exit(1);
  }

  console.log(`\nFound ${eligible.length} eligible account(s):\n`);
  eligible.forEach((a, i) => {
    console.log(
      `  ${i + 1}. @${a.username} (${a.platform})  proxy=${a.proxyUrl ? "yes" : "no"}  seed=${a.fingerprintSeed ? "yes" : "no"}`
    );
  });

  const pick = eligible[0];
  console.log(`\n▶ Starting manual warmup for @${pick.username} (${pick.platform})...`);

  const session = await prisma.engagementSession.create({
    data: {
      connectedAccountId: pick.id,
      platform: pick.platform,
      sessionType: "pre-post",
      status: "PENDING",
    },
  });

  const jobData: WarmupJobData = {
    connectedAccountId: pick.id,
    platform: pick.platform as "INSTAGRAM" | "TIKTOK",
    username: pick.username,
    sessionType: "pre-post",
    recordVideo: true,
  };

  await warmupQueue.add(`warmup-${pick.id}`, jobData, {
    jobId: `warmup-${session.id}`,
  });

  console.log(`\n✓ Enqueued.`);
  console.log(`  sessionId: ${session.id}`);
  console.log(`  live view: /engagement  (click the session row to watch)\n`);

  await prisma.$disconnect();
  await warmupQueue.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
