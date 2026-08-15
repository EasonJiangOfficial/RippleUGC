/**
 * Server-side creator onboarding roadmap loaders.
 */
import { prisma } from "@/lib/prisma";
import { getPlanStatus, type Plan } from "@/lib/plan";
import {
  buildCreatorOnboardingRoadmap,
  requiresDriveForPlan,
  type CreatorOnboardingRoadmap,
} from "@/lib/creator/onboarding-roadmap-shared";
import { isDiscordLinkConfigured } from "@/lib/discord/community-config";
import { getPartnerCallBookingUrl } from "@/lib/site-settings";
import { resolvePartnerCallState } from "@/lib/creator/partner-call";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";

export * from "@/lib/creator/onboarding-roadmap-shared";

export async function loadCreatorOnboardingSignals(userId: string) {
  const status = await getPlanStatus(userId);
  const plan = (status?.plan ?? "FREE") as Plan;
  const isTrialing = Boolean(status?.trial?.isTrialing);
  const requiresDrive = requiresDriveForPlan(plan, isTrialing);

  const [
    campaignCount,
    boostedCampaignCount,
    boostedCampaignsMissingAccountCount,
    linkedDriveCount,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    onboardingUser,
    partnerCallBookingUrl,
  ] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      // ⚠️ FAILS CLOSED TO ZERO ⇒ NOT REQUIRED. `BOOSTED_CAMPAIGN_WHERE` selects
      // `fulfilment`, which is a WRITTEN-BUT-UNAPPLIED migration in every
      // environment today (prisma/migrations/20260809120000_v2_pricing_ladder)
      // — selecting it throws P2022 at the database. The `.catch` — not a
      // narrow P2022 check — is deliberate: this signal only ever LOOSENS the
      // gate (see the module header's 2026-08-14 note), so treating an
      // ARBITRARY failure the same as "column missing" cannot lock anyone out;
      // it can only, in the worst case, skip a call that should have fired.
      // That is the same fail-open direction `resolveCampaignConnectMode` and
      // `creatorBindableCampaignId` already use for the CONNECT action (never
      // the CONNECT REFUSAL's own database read, which fails closed the other
      // way because a false ADMIN_CONTROLLED would block a paying creator).
      //
      // ⚠️ THIS FAIL DIRECTION IS SAFE PRECISELY BECAUSE IT NEVER REACHES REAL
      // ENFORCEMENT. `hasBoostedCampaign` (derived below) only ever gates a UX
      // NUDGE — the roadmap card and the accounts-modal nav lock. The ACTUAL
      // per-campaign refusal (a creator's own OAuth bind refused on a
      // genuinely boosted campaign) lives entirely in
      // `isAdminControlledConnect` / `campaignConnectMode`
      // (lib/connected-account/admin-connect-policy.ts), which independently
      // re-reads `Campaign.fulfilment` at CONNECT time and has its OWN
      // fail-closed-to-CREATOR_CONNECTED catch. A false `hasBoostedCampaign
      // === false` here can only skip a nudge; it can never let a self-serve
      // bind land on a campaign that is actually boosted. See
      // partner-call.ts's `resolvePartnerCallState` docblock for the
      // side-by-side contrast with the OPPOSITE fail direction just below.
      prisma.campaign.count({ where: { userId, ...BOOSTED_CAMPAIGN_WHERE } }).catch(() => 0),
      // ⚠️⚠️⚠️ THE ESCAPE HATCH, CORRECTED 2026-08-14 SECOND PASS. Counts
      // boosted campaigns MISSING a live account — NOT accounts present (that
      // was the FIRST correction, and it was STILL wrong: "any boosted
      // campaign of mine has an account" let a brand-new boosted campaign
      // borrow an ALREADY-SET-UP campaign's account as false evidence it too
      // was done). See partner-call.ts's `resolvePartnerCallState` docblock
      // for the full two-bug history and the owner quote this now honours
      // ("the one they choose they'll need to reset up the account
      // connections on the call").
      //
      // ⚠️ `.catch(() => 1)` — NOT `0` — AND THAT DIRECTION IS LOAD-BEARING.
      // `0` is the value that GRANTS the escape hatch (nothing missing ⇒
      // satisfied), so it is the one value a failure must never silently
      // produce. `1` says "assume at least one boosted campaign is still
      // unset up", which can only make the gate MORE likely to hold — the
      // OPPOSITE fail direction from `hasBoostedCampaign` just above, and
      // correctly so: that signal's `0`/`false` SKIPS the whole gate (safe,
      // because skipping never bypasses real enforcement), while THIS
      // signal's `0` would falsely SATISFY an already-active gate.
      prisma.campaign
        .count({
          where: {
            userId,
            ...BOOSTED_CAMPAIGN_WHERE,
            connectedAccounts: { none: { disconnectedAt: null } },
          },
        })
        .catch(() => 1),
      prisma.driveWatchFolder.count({ where: { userId, driveTokenExpiry: { not: null } } }),
      // A DISCONNECTED account (disconnectedAt set) no longer backs a live
      // platform connection — only a live one should satisfy the "accounts"
      // step, which gates /finances. Matches the `disconnectedAt: null`
      // convention used everywhere else a "live account" is counted (e.g.
      // lib/brand-inspiration.ts, lib/token-refresh.ts).
      //
      // ⚠️ THIS IS THE GLOBAL COUNT, DELIBERATELY UNSCOPED — it feeds the
      // "accounts" roadmap step (any live account, any campaign) and is a
      // DIFFERENT question from the partner-call gate's
      // `boostedCampaignsMissingAccountCount` above. Do not fold these back
      // into one variable; that fold is exactly the 2026-08-14 bug this fixes.
      prisma.connectedAccount.count({ where: { userId, disconnectedAt: null } }),
      prisma.scheduledPost.count({
        where: {
          userId,
          // PARTIALLY_PUBLISHED belongs here, not in publishedPostCount: it
          // sits between PUBLISHING and its terminal states (PUBLISHED /
          // FAILED) in the worker's state machine (lib/posts/status-transitions.ts),
          // and both of ITS neighbors (PUBLISHING, FAILED) are already counted
          // as "planned" here — a mixed-result publish attempt is exactly as
          // much "planned" as an in-flight or fully-failed one. It's
          // deliberately excluded from publishedPostCount below, which means
          // "every target succeeded" for the "publish" step's "your first
          // post goes live" copy — a partial success isn't that yet.
          status: {
            in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED"],
          },
        },
      }),
      prisma.scheduledPost.count({ where: { userId, status: "PUBLISHED" } }),
      // The two 2026-08-08 onboarding gates. One row, two columns — both are
      // plain nullable fields on User, so this is a single indexed lookup
      // rather than two more counts.
      prisma.user.findUnique({
        where: { id: userId },
        select: { discordUserId: true, partnerCallBookedAt: true },
      }),
      // Cached 30s in lib/site-settings.ts, so this is not a per-request query
      // in practice. Null (unset/blank/non-http) ⇒ the partner-call step is
      // skipped, never blocked.
      getPartnerCallBookingUrl(),
    ]);

  const partnerCall = resolvePartnerCallState({
    // Re-keyed 2026-08-14: was `plan: planTierFromDb(plan)`. See
    // lib/creator/partner-call.ts's module header for why plan tier was the
    // wrong signal and boosted-campaign existence is the right one.
    hasBoostedCampaign: boostedCampaignCount > 0,
    bookingUrlConfigured: partnerCallBookingUrl !== null,
    selfAttestedBooked: onboardingUser?.partnerCallBookedAt != null,
    // The already-set-up escape hatch — counts MISSING boosted campaigns, not
    // present accounts. See the query's own comment for the two-bug history.
    boostedCampaignsMissingAccountCount,
  });

  return {
    campaignCount,
    driveLinked: linkedDriveCount > 0,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    requiresDrive,
    // ⚠️ Reads process.env, NOT the database. False on every environment today
    // (no DISCORD_CLIENT_ID), which is exactly the state that must SKIP the
    // Discord step rather than block on it.
    discordLinkConfigured: isDiscordLinkConfigured(),
    discordLinked: onboardingUser?.discordUserId != null,
    partnerCallRequired: partnerCall.required,
    partnerCallSatisfied: partnerCall.satisfied,
    effectivePlan: plan,
    isTrialing,
  };
}

export async function getCreatorOnboardingRoadmap(userId: string): Promise<CreatorOnboardingRoadmap> {
  const loaded = await loadCreatorOnboardingSignals(userId);
  const { effectivePlan, isTrialing: _t, ...signals } = loaded;
  return buildCreatorOnboardingRoadmap(signals, effectivePlan);
}
