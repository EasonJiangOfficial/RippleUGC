/**
 * Retire the three live ConnectedAccount rows that can never work.
 *
 * Measured read-only on production 2026-08-26, all three carrying ZERO
 * PlatformPost rows, so retiring them orphans nothing:
 *
 *   META_DIRECT / FACEBOOK   ripple.qa.facebook   QA fixture, 0 posts, no PFM twin
 *   META_DIRECT / TIKTOK     ripple.qa.tiktok     QA fixture, 0 posts, no PFM twin
 *   OUTSTAND    / INSTAGRAM  quadtradewayz        0 posts, and the creator already
 *                                                 has a LIVE Post-for-Me Instagram
 *                                                 account (@quadri.builds), so this
 *                                                 row is pure dead weight
 *
 * The first two are on provider/platform pairs `lib/providers/platform-support.ts`
 * forbids (META_DIRECT serves INSTAGRAM only), so every attempt throws
 * PROVIDER_PLATFORM_MISMATCH — silently. The third is on a provider the owner
 * cancelled. Disconnecting, rather than repointing, because none of the three has
 * anything to preserve.
 *
 * Owner authorised this write on 2026-08-26. It is idempotent: the update is
 * scoped to `disconnectedAt: null`, so a second run reports 0 and changes nothing.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/retire-invalid-live-accounts.mts
 *
 * ⚠️ .env.local points at PRODUCTION.
 */
import { PrismaClient } from "@prisma/client";

const p = new PrismaClient();

const IDS = [
  "cmrplxk5f0001xs5wvig17rch", // META_DIRECT / FACEBOOK  — ripple.qa.facebook
  "cmrplxkpe0003xs5w76agaylv", // META_DIRECT / TIKTOK    — ripple.qa.tiktok
  "cmt2ar8bj0001l704oisil0s0", // OUTSTAND   / INSTAGRAM  — quadtradewayz
];

const before = await p.connectedAccount.findMany({
  where: { id: { in: IDS } },
  select: {
    id: true,
    provider: true,
    platform: true,
    username: true,
    disconnectedAt: true,
  },
});
console.log("BEFORE:", JSON.stringify(before, null, 1));

// Belt and braces: refuse to touch a row that turns out to own posts, even
// though all three measured zero. A row with history is a different decision.
const withPosts = await p.platformPost.count({
  where: { connectedAccountId: { in: IDS } },
});
if (withPosts > 0) {
  console.log(`ABORT: ${withPosts} PlatformPost rows reference these accounts.`);
  await p.$disconnect();
  process.exit(1);
}

const res = await p.connectedAccount.updateMany({
  where: { id: { in: IDS }, disconnectedAt: null },
  data: { disconnectedAt: new Date() },
});
console.log("UPDATED:", res.count);

const after = await p.connectedAccount.findMany({
  where: { id: { in: IDS } },
  select: {
    id: true,
    provider: true,
    platform: true,
    username: true,
    disconnectedAt: true,
  },
});
console.log("AFTER:", JSON.stringify(after, null, 1));

const stillLive = await p.connectedAccount.count({
  where: {
    disconnectedAt: null,
    OR: [
      { provider: "META_DIRECT", platform: { in: ["FACEBOOK", "TIKTOK"] } },
      { provider: "OUTSTAND" },
    ],
  },
});
console.log("LIVE INVALID ROWS REMAINING:", stillLive, "(expected 0)");

await p.$disconnect();
