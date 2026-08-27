/**
 * Remove everything `seed-onboarding-complete.mts` created, in FK-safe order.
 *
 * LOCAL DATABASE ONLY — refuses any non-localhost `DATABASE_URL`.
 *
 * ─── WHY THIS EXISTS ───────────────────────────────────────────────────────
 * The onboarding seed writes a campaign, a connected account and a published
 * post per creator so the roadmap's live-data predicates pass. Once the owner
 * has their REAL production data locally, those rows are clutter — and worse,
 * they cannot be removed through the UI: the deal refuses to delete while it
 * holds an active post ("Cannot delete UGC deal with 1 active post(s)"), which
 * is correct product behaviour and exactly what blocks the cleanup.
 *
 * They also mislead. The seeded account is written with `provider: "PARTNER"`
 * so it has no API rail and cannot post — but PARTNER is ALSO how the product
 * marks a Swello-managed boosted account, so the UI labels it "Managed by the
 * Ripple team" on a NORMAL deal. The seed was lying about the product. That is
 * fixed at the source in the seed script; this removes the rows already written.
 *
 * ⚠️ AFTER RUNNING THIS, ONBOARDING WILL RE-GATE unless the account has real
 * campaigns/accounts/posts of its own — the roadmap reads live data, not a
 * flag. Run `pull-prod-data-local.mts` first if you want the real rows to take
 * over.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/clear-onboarding-seed.mts
 *
 * Options (env):
 *   EMAILS=a@b.com,c@d.com   only these creators (default: every seeded row)
 */
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}

const SEED = "seed:onboarding";

const emails = (process.env.EMAILS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let userIds: string[] | null = null;
if (emails.length) {
  const users = await db.user.findMany({
    where: { email: { in: emails } },
    select: { id: true },
  });
  userIds = users.map((u) => u.id);
  console.log(`scoped to ${userIds.length} creator(s)`);
}
const scope = userIds ? { userId: { in: userIds } } : {};

// Posts first: a campaign refuses to delete while it holds an active post, and
// an account cannot be detached from a post that still points at it.
const posts = await db.scheduledPost.deleteMany({
  where: { ...scope, description: { startsWith: SEED } },
});
const accounts = await db.connectedAccount.deleteMany({
  where: { ...scope, platformUserId: SEED },
});
const campaigns = await db.campaign.deleteMany({
  where: { ...scope, name: { startsWith: SEED } },
});

console.log(
  `deleted — posts ${posts.count}, accounts ${accounts.count}, campaigns ${campaigns.count}`,
);
console.log(
  "Onboarding now reads live data again. If the roadmap re-gates, this account\n" +
    "has no real campaign/account/post yet — import production data, or re-run\n" +
    "scripts/seed-onboarding-complete.mts to put the fixtures back.",
);

await db.$disconnect();
