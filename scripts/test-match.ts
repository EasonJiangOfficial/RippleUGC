/**
 * Test the cross-platform matcher end-to-end and print every pair it
 * produces, plus what's left unlinked.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/test-match.ts <email>
 *
 * Runs generateHashes → matchByHash → matchByCaption against the real DB
 * (matching is reversible via manual unmatch, so this is safe to run).
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import { generateHashes } from "@/lib/matching/hash";
import { matchByHash } from "@/lib/matching/match";
import { matchByCaption } from "@/lib/matching/caption-match";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

function short(s: string | null, n = 50): string {
  if (!s) return "(no caption)";
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length <= n ? oneLine : oneLine.slice(0, n) + "…";
}

async function main(): Promise<void> {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/test-match.ts <email>");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });
  if (!user) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }

  console.log(`\nMatching for ${user.email}\n${"═".repeat(64)}`);

  const before = await prisma.unifiedVideo.count({ where: { userId: user.id } });

  console.log("Step 1: generateHashes …");
  const h = await generateHashes(user.id, {});
  console.log(`  hashed=${h.hashed} failed=${h.failed}\n`);

  console.log("Step 2: matchByHash …");
  const m = await matchByHash(user.id);
  console.log(`  groups +${m.groupsCreated}  links +${m.linksCreated}\n`);

  console.log("Step 3: matchByCaption (3-way OR, strongest-first) …");
  const c = await matchByCaption(user.id);
  console.log(`  groups +${c.groupsCreated}  links +${c.linksCreated}\n`);

  // ── Show every unified group ──
  const groups = await prisma.unifiedVideo.findMany({
    where: { userId: user.id },
    include: {
      links: {
        include: {
          platformPost: {
            select: {
              platform: true,
              caption: true,
              postedAt: true,
              viewCount: true,
              connectedAccount: { select: { username: true } },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  console.log(`${"═".repeat(64)}`);
  console.log(`MATCHED GROUPS: ${groups.length} total (${before} before this run)\n`);

  for (const g of groups) {
    const posts = g.links
      .map((l) => l.platformPost)
      .sort((a, b) => a.platform.localeCompare(b.platform));
    const line = posts
      .map(
        (p) =>
          `${p.platform.padEnd(9)} @${p.connectedAccount.username} · ` +
          `${p.postedAt.toISOString().slice(0, 16).replace("T", " ")} · ` +
          `${p.viewCount} views · "${short(p.caption, 40)}"`,
      )
      .join("\n    ↔ ");
    console.log(`  ${line}\n`);
  }

  // ── What's still unlinked ──
  const unlinked = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      unifiedVideoLink: null,
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
    },
    select: {
      platform: true,
      caption: true,
      postedAt: true,
      connectedAccount: { select: { username: true } },
    },
    orderBy: { postedAt: "desc" },
  });

  console.log(`${"═".repeat(64)}`);
  console.log(`STILL UNLINKED: ${unlinked.length} video posts\n`);
  for (const p of unlinked) {
    console.log(
      `  ${p.platform.padEnd(9)} @${p.connectedAccount.username} · ` +
        `${p.postedAt.toISOString().slice(0, 16).replace("T", " ")} · ` +
        `"${short(p.caption, 45)}"`,
    );
  }
  console.log("");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
