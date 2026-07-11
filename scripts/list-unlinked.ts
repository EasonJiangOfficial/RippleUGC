/**
 * List PlatformPosts not yet in a UnifiedVideo, grouped by platform.
 * Shows captions side-by-side so we can spot manual pairs the matcher missed.
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/list-unlinked.ts <email>");
    process.exit(1);
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }

  const unlinked = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      unifiedVideoLink: null,
    },
    select: {
      platform: true,
      postedAt: true,
      caption: true,
      platformPostId: true,
    },
    orderBy: { postedAt: "desc" },
  });

  const ig = unlinked.filter((p) => p.platform === "INSTAGRAM");
  const tt = unlinked.filter((p) => p.platform === "TIKTOK");

  console.log(`\nUnlinked totals: ${unlinked.length}  (IG=${ig.length}, TT=${tt.length})\n`);

  // Show side by side ordered by postedAt
  const maxLen = Math.max(ig.length, tt.length);
  console.log(`${"INSTAGRAM".padEnd(70)} | ${"TIKTOK".padEnd(70)}`);
  console.log("-".repeat(143));
  for (let i = 0; i < maxLen; i++) {
    const a = ig[i];
    const b = tt[i];
    const aStr = a
      ? `${a.postedAt.toISOString().slice(0, 16)}  "${(a.caption ?? "").slice(0, 45)}"`
      : "";
    const bStr = b
      ? `${b.postedAt.toISOString().slice(0, 16)}  "${(b.caption ?? "").slice(0, 45)}"`
      : "";
    console.log(`${aStr.padEnd(70)} | ${bStr.padEnd(70)}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
