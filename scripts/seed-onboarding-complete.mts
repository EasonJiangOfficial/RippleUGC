/**
 * Push LOCAL test accounts through the creator onboarding roadmap.
 *
 * ═══ WHY A SEED AND NOT A FLAG ═════════════════════════════════════════════
 * `User.onboardingCompleted = true` does NOT clear the sidebar padlocks, and
 * that is deliberate: a creator roadmap step is a PREDICATE OVER LIVE STATE,
 * not a checkbox (see lib/creator/onboarding-roadmap-overrides.ts's header).
 * `applyOnboardingLock` in components/layout/Sidebar.tsx reads
 * `buildCreatorOnboardingRoadmap`, whose six steps are computed by
 * `loadCreatorOnboardingSignals` from real rows. So the only way to open
 * Inspiration / Analytics / Portfolio / Finances is to CREATE THE ROWS.
 *
 * Rows written per account (all three keyed on a literal "seed:onboarding"
 * so a re-run finds its own work and `grep -r "seed:onboarding"` finds it too):
 *
 *   1. Campaign   name "seed:onboarding deal", fulfilment NORMAL
 *                 ⇒ "campaign" step, and NORMAL keeps "partner-call" absent.
 *   2. ConnectedAccount  platformUserId "seed:onboarding", INSTAGRAM,
 *                 attached to that campaign  ⇒ "accounts" step.
 *                 ⚠️ SEE THE SAFETY NOTE BELOW.
 *   3. ScheduledPost  description "seed:onboarding published post",
 *                 status PUBLISHED  ⇒ "publish" step AND "plan", because
 *                 `plannedPostCount` counts PUBLISHED too (roadmap.ts). One
 *                 row, two steps — no second post is needed.
 *
 * "discord" needs a CONFIRMED guild membership we cannot fake from here
 * (`assertCreatorDiscordJoin` calls Discord). It does not need faking: with
 * DISCORD_COMMUNITY_GUILD_ID unset locally the step is `skipped`, and
 * `stepSatisfied` treats skipped as satisfied, so it gates nothing.
 *
 * ═══ ⚠️ THE SEEDED ACCOUNT CANNOT POST ANYWHERE, BY CONSTRUCTION ═══════════
 * It is written in the shape `lib/connected-account/rails.ts` already defines
 * as "no API rail": `accessToken: ""` and `provider: "PARTNER"`. Both halves
 * are load-bearing and both fail CLOSED:
 *   · `hasApiRail()` is false for an empty token, so `assertApiRail` throws
 *     `NoApiRailError` at every publish edge before anything reaches a
 *     platform — including `lib/providers/post-for-me.ts`, the one publisher
 *     that never reads `accessToken` at all.
 *   · "PARTNER" is not in `PROVIDER_NAMES`, so `castProviderName`
 *     (lib/providers/index.ts) throws rather than guessing a provider.
 * Nothing here is encrypted with lib/encrypt.ts because there is nothing to
 * encrypt: the row carries a handle and no credential. It is also given NO
 * `PostTarget` and NO `PlatformPost`, so no worker sweep ever selects it.
 *
 * Local database only — refuses any non-localhost DATABASE_URL, because
 * `.env.local` in this repo normally points at PRODUCTION.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-onboarding-complete.mts
 *
 * Options (env):
 *   EMAILS=a@b.com,c@d.com   accounts to seed (default: the local test logins)
 */
import { Platform, PostStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadCreatorOnboardingSignals } from "@/lib/creator/onboarding-roadmap";
// Straight from the shared module, not through onboarding-roadmap.ts's
// `export *` — Node's ESM named-export analysis does not see through a
// star re-export of a TS module under tsx.
import {
  buildCreatorOnboardingRoadmap,
  type CreatorOnboardingStepId,
} from "@/lib/creator/onboarding-roadmap-shared";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}

/** The one literal every seeded row is keyed on. Grep it to find this seed. */
const SEED = "seed:onboarding";

/**
 * ⚠️ NOT "PARTNER". The seed used to write that because a PARTNER row has no
 * API rail and so cannot post — the safety property it wanted. But PARTNER is
 * ALSO how the product marks a Swello-managed BOOSTED account
 * (`partnerManaged = provider === "PARTNER"`, app/api/accounts/route.ts), so a
 * seeded account rendered "Managed by the Ripple team" on a NORMAL deal. The
 * owner spotted it on 2026-08-26. Test data that lies about the product is
 * worse than no test data.
 *
 * POST_FOR_ME with an EMPTY `accessToken` keeps the property that mattered —
 * `hasApiRail` is false, so `assertApiRail` throws before any platform call —
 * without claiming a rail the deal is not on.
 */
const SEED_PROVIDER = "POST_FOR_ME";
const CAMPAIGN_NAME = `${SEED} deal`;
const POST_DESCRIPTION = `${SEED} published post`;
/** Synthetic. Namespaced so it can never collide with a real platform id. */
const PLATFORM_USER_ID = SEED;

const DEFAULT_EMAILS = [
  "free@ripple.local",
  "lite@ripple.local",
  "pro@ripple.local",
  "max@ripple.local",
  "admin@ripple.local",
  "editor@ripple.local",
  "easonjiangabc@gmail.com",
  "katiechen2004@gmail.com",
];

const emails = (process.env.EMAILS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const targets = emails.length > 0 ? emails : DEFAULT_EMAILS;

const STEP_IDS: CreatorOnboardingStepId[] = [
  "discord",
  "campaign",
  "partner-call",
  "accounts",
  "plan",
  "publish",
];

type Row = Record<string, string>;
const rows: Row[] = [];
let changedTotal = 0;

for (const email of targets) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!user) {
    rows.push({ email, wrote: "NO SUCH USER" });
    continue;
  }

  const wrote: string[] = [];

  // 1. The deal. `archivedAt: null` is what `campaignCount` filters on.
  let campaign = await prisma.campaign.findFirst({
    where: { userId: user.id, name: CAMPAIGN_NAME },
    select: { id: true, archivedAt: true, fulfilment: true },
  });
  if (!campaign) {
    campaign = await prisma.campaign.create({
      data: {
        userId: user.id,
        name: CAMPAIGN_NAME,
        description: "Seeded so the onboarding roadmap's campaign step passes.",
        // NORMAL, explicitly: a BOOSTED campaign would summon the
        // partner-call step and lock the accounts modal instead.
        fulfilment: "NORMAL",
      },
      select: { id: true, archivedAt: true, fulfilment: true },
    });
    wrote.push("campaign");
  } else if (campaign.archivedAt !== null || campaign.fulfilment !== "NORMAL") {
    // Self-heal a seed row someone archived or boosted; both would un-tick a step.
    campaign = await prisma.campaign.update({
      where: { id: campaign.id },
      data: { archivedAt: null, fulfilment: "NORMAL" },
      select: { id: true, archivedAt: true, fulfilment: true },
    });
    wrote.push("campaign(fix)");
  }

  // 2. The handle-only account. See the safety note in the module header.
  const accountKey = {
    userId_platform_platformUserId: {
      userId: user.id,
      platform: Platform.INSTAGRAM,
      platformUserId: PLATFORM_USER_ID,
    },
  };
  const existingAccount = await prisma.connectedAccount.findUnique({
    where: accountKey,
    select: {
      id: true,
      accessToken: true,
      provider: true,
      disconnectedAt: true,
      campaignId: true,
    },
  });
  if (existingAccount && existingAccount.accessToken.trim().length > 0) {
    // Never blank a token this seed did not write — that row can post, so it
    // is somebody's real connection sitting on our synthetic key. Refuse.
    console.error(
      `REFUSING: ${email} already has a ConnectedAccount at "${PLATFORM_USER_ID}" ` +
        "holding a non-empty accessToken. That is not this seed's row.",
    );
    process.exit(1);
  }
  const username = `seed_onboarding_${email.split("@")[0]}`;
  if (!existingAccount) {
    await prisma.connectedAccount.create({
      data: {
        userId: user.id,
        campaignId: campaign.id,
        platform: Platform.INSTAGRAM,
        platformUserId: PLATFORM_USER_ID,
        username,
        // ⚠️ The two fields that make this row unable to reach a platform.
        accessToken: "",
        provider: SEED_PROVIDER,
      },
    });
    wrote.push("account");
  } else if (
    existingAccount.disconnectedAt !== null ||
    existingAccount.provider !== SEED_PROVIDER ||
    existingAccount.campaignId !== campaign.id
  ) {
    await prisma.connectedAccount.update({
      where: { id: existingAccount.id },
      data: {
        disconnectedAt: null,
        provider: SEED_PROVIDER,
        campaignId: campaign.id,
        accessToken: "",
      },
    });
    wrote.push("account(fix)");
  }

  // 3. One PUBLISHED post — it satisfies "publish" AND "plan" (see header).
  const existingPost = await prisma.scheduledPost.findFirst({
    where: { userId: user.id, description: POST_DESCRIPTION },
    select: { id: true, status: true },
  });
  if (!existingPost) {
    await prisma.scheduledPost.create({
      data: {
        userId: user.id,
        campaignId: campaign.id,
        description: POST_DESCRIPTION,
        // In the past, so no scheduler ever considers it pending. It has no
        // PostTarget either, so there is nothing for a worker to publish.
        scheduledAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        status: PostStatus.PUBLISHED,
      },
    });
    wrote.push("post");
  } else if (existingPost.status !== PostStatus.PUBLISHED) {
    await prisma.scheduledPost.update({
      where: { id: existingPost.id },
      data: { status: PostStatus.PUBLISHED },
    });
    wrote.push("post(fix)");
  }

  // Report the SIX STEPS from the product's own code, never from a copy of
  // its predicates — a table that agrees with itself but not with the sidebar
  // is worse than no table.
  const loaded = await loadCreatorOnboardingSignals(user.id);
  const { effectivePlan, isTrialing: _t, ...signals } = loaded;
  const roadmap = buildCreatorOnboardingRoadmap(signals, effectivePlan);

  const row: Row = { email };
  for (const id of STEP_IDS) {
    const step = roadmap.steps.find((s) => s.id === id);
    row[id] = !step
      ? "absent"
      : step.completed
        ? "yes"
        : step.skipped
          ? "yes (n/a here)"
          : step.optional
            ? "yes (optional)"
            : "NO";
  }
  row.wrote = wrote.length > 0 ? wrote.join("+") : "-";
  rows.push(row);
  changedTotal += wrote.length;
}

console.table(rows);
console.log(
  changedTotal === 0
    ? "\nNo changes — every seeded row already existed."
    : `\n${changedTotal} row(s) written.`,
);
console.log(
  `Seeded accounts carry accessToken "" + provider "${SEED_PROVIDER}": no API rail, ` +
    `no PostTarget, so they cannot post to any real platform.`,
);

await prisma.$disconnect();
