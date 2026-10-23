/**
 * scripts/seed-trial-owner-testing.mts — PREPARE ONE LOCAL TRIAL ACCOUNT THAT
 * LANDS STRAIGHT IN THE APP.
 *
 * Owner, 2026-08-31: *"For the trial user, complete the onboarding. Just mark
 * everything as completed because for the trial I just care about testing the
 * actual trial itself and making sure all the functionality is there."*
 *
 * ═══ THERE IS NO "MARK COMPLETED" ═════════════════════════════════════════
 * A creator roadmap step is a PREDICATE OVER LIVE STATE (see
 * lib/creator/onboarding-roadmap-overrides.ts's header). `completed` is
 * computed by `buildCreatorOnboardingRoadmap` and an admin override can only
 * ADD `optional`/`hidden` — it can never tick a step. `User.onboardingCompleted`
 * is explicitly NOT an input to `creatorOnboardingUnfinished`. So the only
 * honest way to finish onboarding is to MAKE EACH PREDICATE TRUE, which is
 * what this script does. Nothing here changes trial behaviour or product code.
 *
 * ═══ THE STEPS AND WHAT THIS WRITES FOR EACH ══════════════════════════════
 *   discord      `assertCreatorDiscordJoin(user).allowed` — a LIVE guild
 *                membership check against Discord's API. Needs a real
 *                snowflake that is really in the guild; see THE DISCORD
 *                COMPROMISE below. Nothing is created in Discord.
 *   campaign     `campaignCount > 0` — one converted boosted deal: NORMAL
 *                with boostedAt kept (Boosted posting ended 2026-10-21).
 *   partner-call `boostedCampaignsMissingAccountCount === 0` — satisfied by
 *                the escape hatch ("accounts-already-attached"), because the
 *                boosted deal below is created WITH its accounts attached.
 *                A booking URL IS configured locally, so the step is required
 *                the moment a boosted campaign exists; without the attached
 *                accounts the account would sit on /roadmap forever.
 *   accounts     `accountCount > 0` — three handle-only rows (IG/TikTok/YT)
 *                so "5 posts x 3 platforms" is actually exercisable.
 *   inspiration  `inspirationVisitedAt != null` — stamped via the product's
 *                own `markInspirationVisited`.
 *   publish      `publishedPostCount > 0` — OPTIONAL, so it never blocks, and
 *                deliberately NOT seeded: the trial's five free posts are
 *                DERIVED by counting ScheduledPost rows, so seeding one would
 *                spend a fifth of the budget the owner wants to test.
 *
 * ═══ ⚠️ THE DISCORD COMPROMISE — READ THIS ════════════════════════════════
 * `User.discordUserId` is `@unique`, so max@/editor@'s snowflakes CANNOT be
 * copied. There is no way to make a live guild-membership check pass for a new
 * account except by pointing it at a snowflake that is genuinely in the guild.
 * So this script BORROWS one: an already-provisioned member of
 * DISCORD_COMMUNITY_GUILD_ID that no Ripple account claims. That costs nothing
 * in Discord — this path only ever READS (`assertCreatorDiscordJoin` never
 * writes, and channel provisioning is a Railway-worker cron that does not run
 * against this local database), and the borrowed member's channels already
 * exist, so nothing is created. It is still a borrowed identity on a LOCAL
 * TEST ROW: set `TRIAL_DISCORD_USER_ID` to your own snowflake to override, or
 * `TRIAL_SKIP_DISCORD=1` to leave the step outstanding.
 *
 * LOCAL DATABASE ONLY — refuses any non-localhost DATABASE_URL, because
 * `.env.local` in this repo pairs a LIVE Stripe key with the local database.
 *
 * IDEMPOTENT. Every row is keyed on the literal `seed:trial` and re-running
 * re-arms the 7-day clock and self-heals a row somebody archived,
 * disconnected, or un-boosted. It never deletes the owner's posts — the post
 * budget is theirs to spend.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-trial-owner-testing.mts
 *
 * Options (env):
 *   TRIAL_EMAIL=trial@ripple.local   the account to prepare
 *   TRIAL_PASSWORD=ripple123         its password
 *   TRIAL_DISCORD_USER_ID=<snowflake>  link this snowflake instead of borrowing
 *   TRIAL_SKIP_DISCORD=1             do not touch Discord at all
 */
import { Platform } from "@prisma/client";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { TRIAL_DURATION_MS } from "@/lib/stripe";
import { markInspirationVisited } from "@/lib/creator/inspiration-visit";
import { assertCreatorDiscordJoin } from "@/lib/discord/creator-join-gate";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { getCreditBalance } from "@/lib/credits/account";
import {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORM_POSTS,
  TRIAL_GRANT_PLATFORMS_PER_VIDEO,
  TRIAL_GRANT_VIDEOS,
} from "@/lib/credits/trial-grant";
import { CREDIT_RATE_VERSION, priceCredits } from "@/lib/credits/rates";
import { loadCreatorOnboardingSignals } from "@/lib/creator/onboarding-roadmap";
// Straight from the shared module, not through onboarding-roadmap.ts's
// `export *` — Node's ESM named-export analysis does not see through a star
// re-export of a TS module under tsx.
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}

/** The one literal every seeded row is keyed on. `grep -r "seed:trial"`. */
const SEED = "seed:trial";
const CAMPAIGN_NAME = `${SEED} boosted deal`;
/**
 * ⚠️ "PARTNER", NOT "POST_FOR_ME" — the OPPOSITE choice from
 * scripts/seed-onboarding-complete.mts, and for the same reason that script
 * made the other one. `partnerManaged = provider === "PARTNER"`
 * (app/api/accounts/route.ts) renders "Managed by the Ripple team". On that
 * script's NORMAL deal that was a lie; on THIS BOOSTED deal it is the truth —
 * a boosted account IS admin-set and partner-run.
 *
 * The safety property is unchanged and is carried by `accessToken: ""`:
 * `hasApiRail()` is false, so `assertApiRail` throws `NoApiRailError` at every
 * publish edge before anything reaches a platform. "PARTNER" is also not in
 * `PROVIDER_NAMES`, so `castProviderName` throws rather than guessing. No
 * credential is stored because there is none — a handle, and nothing else.
 */
const SEED_PROVIDER = "PARTNER";
/** Three platforms, because the trial grant funds 3 platforms per video. */
const SEED_PLATFORMS = [Platform.INSTAGRAM, Platform.TIKTOK, Platform.YOUTUBE] as const;
/** The idempotency namespace for the credit grant (UNIQUE on CreditCycleEvent). */
const CREDIT_CYCLE_KEY = SEED;

const email = process.env.TRIAL_EMAIL ?? "trial@ripple.local";
const password = process.env.TRIAL_PASSWORD ?? "ripple123";
const wrote: string[] = [];

// ── 1. THE ACCOUNT ────────────────────────────────────────────────────────
// `trialEndsAt` is a MARKER, not an expiry (lib/trial-gate.ts) — but it is the
// marker the owner reads, so re-arm it from the canonical constant rather than
// a hand-typed "7 days".
const now = new Date();
const trialFields = {
  plan: "MAX" as const,
  role: "CREATOR" as const,
  adminRole: "USER" as const,
  emailVerified: true,
  trialEndsAt: new Date(now.getTime() + TRIAL_DURATION_MS),
  trialDecisionMade: false,
  creatorTrialGrantedAt: now,
  stripeSubscriptionId: null,
  stripeCustomerId: null,
  onboardingCompleted: true,
};
const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
const user = await prisma.user.upsert({
  where: { email },
  update: { ...trialFields, passwordHash: await bcrypt.hash(password, 10) },
  create: {
    email,
    name: "Trial Tester",
    passwordHash: await bcrypt.hash(password, 10),
    ...trialFields,
  },
  select: { id: true, discordUserId: true, trialEndsAt: true },
});
wrote.push(existing ? "user(reset)" : "user(created)");

// ── 2. DISCORD ────────────────────────────────────────────────────────────
// See THE DISCORD COMPROMISE in the header. Read-only against Discord.
let discordNote: string;
if (process.env.TRIAL_SKIP_DISCORD === "1") {
  discordNote = "skipped (TRIAL_SKIP_DISCORD=1)";
} else if (user.discordUserId) {
  discordNote = `already linked to ${user.discordUserId}`;
} else {
  const guildId = process.env.DISCORD_COMMUNITY_GUILD_ID ?? "";
  const forced = process.env.TRIAL_DISCORD_USER_ID?.trim();
  let snowflake = forced ?? null;
  if (!snowflake && guildId) {
    // A member the provisioning sweep confirmed IS in the guild AND whose
    // channels already exist — so linking creates nothing — and whom no Ripple
    // account claims, because `User.discordUserId` is @unique.
    const claimed = await prisma.user.findMany({
      where: { discordUserId: { not: null } },
      select: { discordUserId: true },
    });
    const taken = new Set(claimed.map((c) => c.discordUserId!));
    const candidates = await prisma.discordMemberProvision.findMany({
      where: { guildId, leftAt: null, provisionedAt: { not: null } },
      orderBy: { firstSeenAt: "asc" },
      select: { discordUserId: true },
    });
    snowflake = candidates.find((c) => !taken.has(c.discordUserId))?.discordUserId ?? null;
  }
  if (!snowflake) {
    discordNote = "OUTSTANDING — no unclaimed guild member to link";
  } else {
    await prisma.user.update({
      where: { id: user.id },
      data: { discordUserId: snowflake, discordLinkedAt: new Date() },
    });
    wrote.push("discord");
    const gate = await assertCreatorDiscordJoin(user.id);
    discordNote = gate.allowed
      ? `${forced ? "linked" : "BORROWED"} ${snowflake} (member, channels ${gate.channels})`
      : `linked ${snowflake} but the live check says ${gate.reason}`;
  }
}

// ── 3. THE CONVERTED BOOSTED DEAL ─────────────────────────────────────────
// Boosted posting ended 2026-10-21 (owner: "revert all boosted camapigns to
// normal"), so this seeds NORMAL, never BOOSTED. boostedAt stays set: it is the
// converted-deal marker (20261022100000_boosted_retirement_data keeps it), so
// the deal shows the "Boosted posting has ended" prompt. A re-run repairs an
// older seed that still says BOOSTED.
const wantCampaign = {
  fulfilment: "NORMAL" as const,
  archivedAt: null,
  boostedAt: now,
  // The escape hatch this deal relies on is "accounts-already-attached", NOT
  // a self-attested booking — leaving this null keeps the *other* branch of
  // `resolvePartnerCallState` honestly untested rather than faked.
  partnerCallBookedAt: null,
  // ⛔ NO DESCRIPTION. Owner, 2026-08-31, screenshotting the deal card:
  // *"remove the subtext"*. That subtext was never a component string, it was
  // THIS seeded value reaching the UI, which also means a seeded description
  // is subject to `__tests__/copy/no-emdash-ui.test.ts` (the old value,
  // "Seeded boosted deal <em dash> the one the MAX trial includes.", carried
  // one). It lives in `wantCampaign` and not just in the create branch so a
  // re-run REPAIRS the campaign the owner is already testing against, instead
  // of only helping a fresh seed.
  description: "",
};
const foundCampaign = await prisma.campaign.findFirst({
  where: { userId: user.id, name: CAMPAIGN_NAME },
  select: { id: true, fulfilment: true, archivedAt: true, description: true },
});
let campaignId: string;
if (!foundCampaign) {
  campaignId = (
    await prisma.campaign.create({
      data: {
        userId: user.id,
        name: CAMPAIGN_NAME,
        ...wantCampaign,
      },
      select: { id: true },
    })
  ).id;
  wrote.push("campaign");
} else {
  campaignId = foundCampaign.id;
  if (
    foundCampaign.fulfilment !== "NORMAL" ||
    foundCampaign.archivedAt !== null ||
    (foundCampaign.description ?? "") !== ""
  ) {
    await prisma.campaign.update({ where: { id: campaignId }, data: wantCampaign });
    wrote.push("campaign(fix)");
  }
}

// ── 4. THE THREE HANDLES ──────────────────────────────────────────────────
for (const platform of SEED_PLATFORMS) {
  const platformUserId = `${SEED}:${platform.toLowerCase()}`;
  const found = await prisma.connectedAccount.findUnique({
    where: {
      userId_platform_platformUserId: { userId: user.id, platform, platformUserId },
    },
    select: {
      id: true,
      accessToken: true,
      provider: true,
      campaignId: true,
      disconnectedAt: true,
    },
  });
  if (found && found.accessToken.trim().length > 0) {
    // Never blank a token this seed did not write — that row can post, so it
    // is somebody's real connection sitting on our synthetic key.
    console.error(
      `REFUSING: ${email} already has a ConnectedAccount at "${platformUserId}" ` +
        "holding a non-empty accessToken. That is not this seed's row.",
    );
    process.exit(1);
  }
  const want = {
    campaignId,
    provider: SEED_PROVIDER,
    // The field that makes the row unable to reach a platform. No credential
    // is stored, so there is nothing for lib/encrypt.ts to encrypt.
    accessToken: "",
    disconnectedAt: null,
  };
  if (!found) {
    await prisma.connectedAccount.create({
      data: {
        userId: user.id,
        platform,
        platformUserId,
        username: `ripple_trial_${platform.toLowerCase()}`,
        ...want,
      },
    });
    wrote.push(`account:${platform.toLowerCase()}`);
  } else if (
    found.disconnectedAt !== null ||
    found.provider !== SEED_PROVIDER ||
    found.campaignId !== campaignId
  ) {
    await prisma.connectedAccount.update({ where: { id: found.id }, data: want });
    wrote.push(`account:${platform.toLowerCase()}(fix)`);
  }
}

// ── 5. THE INSPIRATION VISIT ──────────────────────────────────────────────
// The product's own stamper, which is first-wins and never throws.
await markInspirationVisited(user.id);

// ── 6. THE CREDITS ────────────────────────────────────────────────────────
// DERIVED from lib/credits/rates.ts at the CURRENT rate version, never typed
// out: 5 edits + (5 videos x 3 platforms) boosted platform-posts.
const editCost = priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION);
const postCost = priceCredits("PREMIUM_POST", TRIAL_GRANT_PLATFORM_POSTS, CREDIT_RATE_VERSION);
const grant = await grantCycleCredits({
  userId: user.id,
  plan: "MAX",
  credits: TRIAL_CREDIT_GRANT,
  cycleKey: CREDIT_CYCLE_KEY,
  memo: `${SEED} — MAX trial funding`,
});
if (!grant.duplicate && !grant.skipped) wrote.push("credits");
const balance = await getCreditBalance(user.id);

// ── 7. WHAT THE PRODUCT ITSELF NOW SAYS ───────────────────────────────────
// Reported from the product's own builder, never from a copy of its
// predicates: a table that agrees with itself but not with the sidebar is
// worse than no table.
const loaded = await loadCreatorOnboardingSignals(user.id);
const { effectivePlan, isTrialing: _t, display: _d, ...signals } = loaded;
const roadmap = buildCreatorOnboardingRoadmap(signals, effectivePlan);

console.log(`\n${email}  (password: ${password})`);
console.log(`  trialEndsAt:  ${user.trialEndsAt?.toISOString()}  (now + TRIAL_DURATION_MS)`);
console.log(`  discord:      ${discordNote}`);
console.log(`  wrote:        ${wrote.join(", ") || "-"}`);
console.table(
  roadmap.steps.map((s) => ({
    step: s.id,
    completed: s.completed,
    skipped: s.skipped,
    optional: s.optional === true,
  })),
);
console.log(
  `  ${roadmap.done}/${roadmap.total} steps (${roadmap.pct}%)  nextStep: ` +
    `${roadmap.nextStep?.id ?? "null  <- lands in the app, no /roadmap bounce"}`,
);
console.log(
  `\n  credits: ${TRIAL_GRANT_EDITS} edits x ${editCost / TRIAL_GRANT_EDITS} = ${editCost}` +
    `  +  ${TRIAL_GRANT_VIDEOS} videos x ${TRIAL_GRANT_PLATFORMS_PER_VIDEO} platforms` +
    ` x ${postCost / TRIAL_GRANT_PLATFORM_POSTS} = ${postCost}` +
    `  =  ${TRIAL_CREDIT_GRANT} (rate table v${CREDIT_RATE_VERSION})`,
);
console.log(`  balance now: ${balance.balanceCredits}`);

await prisma.$disconnect();
