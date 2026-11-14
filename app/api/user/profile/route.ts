/**
 * PATCH /api/user/profile
 * Update the current user's name.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { sessionIsEditor } from "@/lib/editor/session";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";
import { prisma } from "@/lib/prisma";
import { getMarketplaceAbout } from "@/lib/marketplace/public-about";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan";
import { hasInspirationAccess } from "@/lib/inspiration/ugm-access";
import {
  isProTierFeatureEligible,
  isResearchAgentEligible,
  isSoftwareFeatureEligible,
} from "@/lib/plan-entitlement";
import { V1_MIGRATION_NOTICE_SELECT } from "@/lib/plan/v1-migration-notice";
import { discordCommunityInviteUrl } from "@/lib/discord/community-config";
import { creatorDiscordSupportChannelUrl } from "@/lib/creator/onboarding-roadmap";
import { z } from "zod";
import { isValidTimeZone } from "@/lib/targets/daily-target";

/**
 * Normalize a nullable string field to a persisted value: an empty/blank string
 * (or explicit null) becomes `null`, so the About fields never store `""` — the
 * community creator-list treats a blank About as "no About", so persisting an
 * empty string would masquerade as content (CR-6 "add real blankToNull").
 */
function blankToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// All fields are optional — the client may PATCH `{ name }`, just the email
// prefs, the creator About, or any combination. `.refine` rejects an empty body
// so a bug on the client doesn't silently no-op without surfacing.
//
// `creatorHeadline`/`creatorBio` are CREATOR-OWNED (self-scoped, edited only by
// the account owner — a leader can NEVER write a member's About). Length caps
// mirror the DB columns (VarChar 160 / 1000); `.nullable()` lets the client
// clear a field to null.
const updateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    creatorHeadline: z.string().trim().max(160).nullable().optional(),
    creatorBio: z.string().trim().max(1000).nullable().optional(),
    emailOnPostSuccess: z.boolean().optional(),
    emailOnPostFailure: z.boolean().optional(),
    emailOnPostReminder: z.boolean().optional(),
    emailOnCreatorAlerts: z.boolean().optional(),
    emailOnPerformance: z.boolean().optional(),
    emailOnDailyTarget: z.boolean().optional(),
    // The browser's IANA zone (Intl...resolvedOptions().timeZone), sent on app
    // load when the stored one is missing or different. The daily target
    // reminders send at THIS zone's 08:00 / 14:00 / 19:00.
    timezone: z.string().refine(isValidTimeZone, "Invalid time zone").optional(),
    autoLoadTrendingFormats: z.boolean().optional(),
    // Dashboard-blocks self-hide (2026-07-17) — mirrors the org-level
    // showMemberDashboardRoadmap/Todos toggles but scoped to just this
    // creator's own /dashboard. See lib/creator/dashboard-block-visibility.ts.
    hideDashboardRoadmap: z.boolean().optional(),
    hideDashboardTodos: z.boolean().optional(),
    // The creator's own auto-editing switch (2026-08-18). Default TRUE in the
    // column; turning it off removes the clips hand-off from every composer
    // and planner surface. Visibility only — never a permission.
    autoEditingEnabled: z.boolean().optional(),
    // Settings -> My planner -> "Require approval by default" (owner
    // 2026-10-23). Seeds `creatorRequireApproval` on NEW posts only.
    requireApprovalByDefault: z.boolean().optional(),
    // Settings -> My planner -> template rows from daily targets (owner 2026-11-14).
    autoDailyRowsEnabled: z.boolean().optional(),
    // Permanent cross-device dismissal of the sidebar Join Discord promo
    // card (components/layout/JoinDiscordCard.tsx) — write-once true, never
    // sent back to false by any client surface today.
    joinDiscordDismissed: z.boolean().optional(),
    // Permanent cross-device dismissal of the dismissible app-shell
    // banners (lib/hooks/useBannerDismissal.ts). Same write-once-true shape
    // as joinDiscordDismissed above; presentation only — neither flag touches
    // account health or any posting predicate.
    postingPausedBannerDismissed: z.boolean().optional(),
    reconnectBannerDismissed: z.boolean().optional(),
    /**
     * Dismissal of the V1 -> V2 migration notice
     * (components/plan/V1MigrationNotice.tsx). Rides THIS route rather than a
     * new one because this is already where a per-user notice dismissal is
     * persisted (`joinDiscordDismissed`, above) - one column per dismissible
     * surface, one session-scoped writer.
     *
     * WARNING: `literal(true)`, NOT `boolean()`, and NOT a timestamp. The stored
     * value is a DATE that the SERVER stamps below; the client may only say "I
     * dismissed it", never WHEN. A client-supplied timestamp would let a caller
     * backdate or forward-date the audit trail, and `false` would be an
     * un-dismiss no surface asks for.
     */
    v1NoticeDismissed: z.literal(true).optional(),
    /**
     * THE ONBOARDING PAGE'S TWO DISPLAY STAMPS (/roadmap). Same reasoning as
     * `v1NoticeDismissed` directly above - one column per dismissible surface,
     * one session-scoped writer - and the SERVER stamps both clocks.
     *
     * ⛔ NEITHER IS A COMPLETION FLAG. The creator roadmap's six steps are live
     * predicates over real state; these two only decide whether the page
     * celebrates and whether it is being shown. Nothing here can tick a step or
     * open a gated route.
     *
     * `roadmapCelebrated` is `literal(true)`: a burst plays once and there is no
     * surface that un-plays it. `roadmapDismissed` is a full BOOLEAN, unlike
     * every dismissal above it, because this one is REVERSIBLE by design -
     * `false` clears the stamp and brings the page back. A one-way door on a
     * page that shows real setup state is a support ticket.
     */
    roadmapCelebrated: z.literal(true).optional(),
    roadmapDismissed: z.boolean().optional(),
    platformDegradedBannerDismissed: z.boolean().optional(),
    tiktokBusinessBannerDismissed: z.boolean().optional(),
    v2LaunchBannerDismissed: z.boolean().optional(),
    discordLinkDeadlineBannerDismissed: z.boolean().optional(),
    discordRejoinBannerDismissed: z.boolean().optional(),
    youtubeDirectBannerDismissed: z.boolean().optional(),
    /**
     * The first-visit welcome video popup was closed (owner, 2026-09-16).
     * `literal(true)` and SERVER-stamped, like `v1NoticeDismissed`, but written
     * ONCE: the update below only fills a NULL column, so two tabs closing the
     * popup at once keep the first instant.
     */
    welcomeVideoSeen: z.literal(true).optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.creatorHeadline !== undefined ||
      v.creatorBio !== undefined ||
      v.emailOnPostSuccess !== undefined ||
      v.emailOnPostFailure !== undefined ||
      v.emailOnPostReminder !== undefined ||
      v.emailOnCreatorAlerts !== undefined ||
      v.emailOnPerformance !== undefined ||
      v.emailOnDailyTarget !== undefined ||
      v.timezone !== undefined ||
      v.autoLoadTrendingFormats !== undefined ||
      v.hideDashboardRoadmap !== undefined ||
      v.hideDashboardTodos !== undefined ||
      v.autoEditingEnabled !== undefined ||
      v.requireApprovalByDefault !== undefined ||
      v.autoDailyRowsEnabled !== undefined ||
      v.joinDiscordDismissed !== undefined ||
      v.postingPausedBannerDismissed !== undefined ||
      v.reconnectBannerDismissed !== undefined ||
      v.v1NoticeDismissed !== undefined ||
      v.roadmapCelebrated !== undefined ||
      v.roadmapDismissed !== undefined ||
      v.platformDegradedBannerDismissed !== undefined ||
      v.tiktokBusinessBannerDismissed !== undefined ||
      v.v2LaunchBannerDismissed !== undefined ||
      v.discordLinkDeadlineBannerDismissed !== undefined ||
      v.discordRejoinBannerDismissed !== undefined ||
      v.youtubeDirectBannerDismissed !== undefined ||
      v.welcomeVideoSeen !== undefined,
    { message: "No fields to update" },
  );

export async function PATCH(req: NextRequest) {
  const { userId, actingAsTarget, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  // Build a partial update — only the fields actually present in the body
  // are touched, so a name-only PATCH doesn't reset email prefs and vice
  // versa.
  const data: {
    name?: string;
    creatorHeadline?: string | null;
    creatorBio?: string | null;
    emailOnPostSuccess?: boolean;
    emailOnPostFailure?: boolean;
    emailOnPostReminder?: boolean;
    emailOnCreatorAlerts?: boolean;
    emailOnPerformance?: boolean;
    emailOnDailyTarget?: boolean;
    timezone?: string;
    autoLoadTrendingFormats?: boolean;
    hideDashboardRoadmap?: boolean;
    hideDashboardTodos?: boolean;
    autoEditingEnabled?: boolean;
    requireApprovalByDefault?: boolean;
    autoDailyRowsEnabled?: boolean;
    joinDiscordDismissed?: boolean;
    postingPausedBannerDismissed?: boolean;
    reconnectBannerDismissed?: boolean;
    v1NoticeDismissedAt?: Date;
    roadmapCelebratedAt?: Date;
    roadmapDismissedAt?: Date | null;
    platformDegradedBannerDismissed?: boolean;
    tiktokBusinessBannerDismissed?: boolean;
    v2LaunchBannerDismissed?: boolean;
    discordLinkDeadlineBannerDismissed?: boolean;
    discordRejoinBannerDismissed?: boolean;
    youtubeDirectBannerDismissed?: boolean;
  } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  // Persist the creator About with real blank→null normalization (never "").
  if (parsed.data.creatorHeadline !== undefined)
    data.creatorHeadline = blankToNull(parsed.data.creatorHeadline);
  if (parsed.data.creatorBio !== undefined)
    data.creatorBio = blankToNull(parsed.data.creatorBio);
  if (parsed.data.emailOnPostSuccess !== undefined)
    data.emailOnPostSuccess = parsed.data.emailOnPostSuccess;
  if (parsed.data.emailOnPostFailure !== undefined)
    data.emailOnPostFailure = parsed.data.emailOnPostFailure;
  if (parsed.data.emailOnPostReminder !== undefined)
    data.emailOnPostReminder = parsed.data.emailOnPostReminder;
  if (parsed.data.emailOnCreatorAlerts !== undefined)
    data.emailOnCreatorAlerts = parsed.data.emailOnCreatorAlerts;
  if (parsed.data.emailOnPerformance !== undefined)
    data.emailOnPerformance = parsed.data.emailOnPerformance;
  if (parsed.data.emailOnDailyTarget !== undefined)
    data.emailOnDailyTarget = parsed.data.emailOnDailyTarget;
  // Under admin "Log in as" this would store the ADMIN's browser zone on the
  // creator, moving their reminders to the admin's clock. Skip it there.
  if (parsed.data.timezone !== undefined && !actingAsTarget)
    data.timezone = parsed.data.timezone;
  if (parsed.data.autoLoadTrendingFormats !== undefined)
    data.autoLoadTrendingFormats = parsed.data.autoLoadTrendingFormats;
  if (parsed.data.hideDashboardRoadmap !== undefined)
    data.hideDashboardRoadmap = parsed.data.hideDashboardRoadmap;
  if (parsed.data.hideDashboardTodos !== undefined)
    data.hideDashboardTodos = parsed.data.hideDashboardTodos;
  if (parsed.data.autoEditingEnabled !== undefined)
    data.autoEditingEnabled = parsed.data.autoEditingEnabled;
  if (parsed.data.requireApprovalByDefault !== undefined)
    data.requireApprovalByDefault = parsed.data.requireApprovalByDefault;
  if (parsed.data.autoDailyRowsEnabled !== undefined)
    data.autoDailyRowsEnabled = parsed.data.autoDailyRowsEnabled;
  if (parsed.data.joinDiscordDismissed !== undefined)
    data.joinDiscordDismissed = parsed.data.joinDiscordDismissed;
  if (parsed.data.postingPausedBannerDismissed !== undefined)
    data.postingPausedBannerDismissed = parsed.data.postingPausedBannerDismissed;
  if (parsed.data.reconnectBannerDismissed !== undefined)
    data.reconnectBannerDismissed = parsed.data.reconnectBannerDismissed;
  // SERVER-STAMPED, for the SESSION user only (`userId` from requireSession,
  // never an id off the body). The client sends a flag; the clock is ours.
  if (parsed.data.v1NoticeDismissed !== undefined)
    data.v1NoticeDismissedAt = new Date();
  // Same rule for the roadmap stamps: the client sends a flag, the clock is
  // ours. `roadmapDismissed: false` is the un-dismiss - it clears the column
  // back to NULL rather than writing a second "un-dismissed at" fact nothing
  // reads.
  if (parsed.data.roadmapCelebrated !== undefined) data.roadmapCelebratedAt = new Date();
  if (parsed.data.roadmapDismissed !== undefined)
    data.roadmapDismissedAt = parsed.data.roadmapDismissed ? new Date() : null;
  if (parsed.data.platformDegradedBannerDismissed !== undefined)
    data.platformDegradedBannerDismissed =
      parsed.data.platformDegradedBannerDismissed;
  if (parsed.data.tiktokBusinessBannerDismissed !== undefined)
    data.tiktokBusinessBannerDismissed =
      parsed.data.tiktokBusinessBannerDismissed;
  if (parsed.data.v2LaunchBannerDismissed !== undefined)
    data.v2LaunchBannerDismissed = parsed.data.v2LaunchBannerDismissed;
  if (parsed.data.discordLinkDeadlineBannerDismissed !== undefined)
    data.discordLinkDeadlineBannerDismissed =
      parsed.data.discordLinkDeadlineBannerDismissed;
  if (parsed.data.discordRejoinBannerDismissed !== undefined)
    data.discordRejoinBannerDismissed = parsed.data.discordRejoinBannerDismissed;
  if (parsed.data.youtubeDirectBannerDismissed !== undefined)
    data.youtubeDirectBannerDismissed = parsed.data.youtubeDirectBannerDismissed;

  // ⚠️ THE WELCOME POPUP IS ADDRESSED TO THE ACCOUNT HOLDER. Under admin
  // "Log in as", `userId` is the TARGET creator, and stamping here would spend
  // that creator's one viewing. The neighbouring dismissal flags above do not
  // guard this (their banners are hidden client-side under act-as instead);
  // this one is guarded server-side too, so a stray PATCH cannot spend it.
  // View-as (rc_impersonate) never reaches here: middleware 403s non-GET.
  if ((parsed.data.welcomeVideoSeen || parsed.data.roadmapCelebrated !== undefined || parsed.data.roadmapDismissed !== undefined) && await editorOnlyOnboardingHome(userId!)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (parsed.data.welcomeVideoSeen && !actingAsTarget) {
    await prisma.user.updateMany({
      where: { id: userId!, welcomeVideoSeenAt: null },
      data: { welcomeVideoSeenAt: new Date() },
    });
  }

  const user = await prisma.user.update({
    where: { id: userId! },
    data,
    select: {
      id: true,
      name: true,
      email: true,
      plan: true,
      creatorHeadline: true,
      creatorBio: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      emailOnDailyTarget: true,
      timezone: true,
      autoLoadTrendingFormats: true,
      hideDashboardRoadmap: true,
      hideDashboardTodos: true,
      autoEditingEnabled: true,
      requireApprovalByDefault: true,
      autoDailyRowsEnabled: true,
      joinDiscordDismissed: true,
      postingPausedBannerDismissed: true,
      reconnectBannerDismissed: true,
      // Echo the dismissal back so the caller sees the stamped time it did not
      // get to choose.
      ...V1_MIGRATION_NOTICE_SELECT,
      roadmapCelebratedAt: true,
      roadmapDismissedAt: true,
      platformDegradedBannerDismissed: true,
      tiktokBusinessBannerDismissed: true,
      v2LaunchBannerDismissed: true,
      discordLinkDeadlineBannerDismissed: true,
      discordRejoinBannerDismissed: true,
      youtubeDirectBannerDismissed: true,
      welcomeVideoSeenAt: true,
    },
  });

  return NextResponse.json(user);
}

/**
 * GET /api/user/profile
 * Return current user's profile info.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      role: true,
      teamMemberships: { select: { role: true } },
      // Needed by AppLayout's onboarding gate: staff must never be bounced into
      // a setup wizard. That gate keys on `adminRole` ALONE — `plan: "ADMIN"`
      // is the comp/override sentinel (a free unlimited account for a partner
      // or test user) and confers no staff identity, so it must NOT open the
      // gate. See the comment on the check itself in
      // components/layout/AppLayout.tsx.
      adminRole: true,
      // ⛳ ENTITLEMENT, SERVED — NEVER RE-DERIVED ON THE CLIENT (2026-08-14).
      //
      // `plan` above is the RAW column, and registration writes `plan: "MAX"`
      // for EVERY signup (app/api/auth/register/route.ts) — so a trialing (or
      // lapsed-trial) creator's raw plan says MAX while the server's own gates
      // say otherwise. The settings page rendered that raw column as a green
      // "MAX — full access to all features" badge, the seventh surface of the
      // client/server entitlement drift closed in ba532a40 for the other six.
      //
      // `EFFECTIVE_PLAN_SELECT` carries `plan` itself, which is why there is no
      // separate `plan: true` above any more — one source for the column, so
      // the raw value and the derived ones can never be selected from
      // different shapes.
      //
      // These three columns are selected ONLY to compute the derived fields
      // below and are stripped from the response — `stripeCustomerId` and
      // `stripeSubscriptionId` are billing identifiers with no business being
      // on the wire, and shipping the trial timestamps would just invite a
      // client to re-derive the rule, which is the whole failure mode.
      ...EFFECTIVE_PLAN_SELECT,
      stripeCustomerId: true,
      creatorHeadline: true,
      creatorBio: true,
      onboardingCompleted: true,
      createdAt: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      emailOnDailyTarget: true,
      timezone: true,
      autoLoadTrendingFormats: true,
      hideDashboardRoadmap: true,
      hideDashboardTodos: true,
      autoEditingEnabled: true,
      requireApprovalByDefault: true,
      autoDailyRowsEnabled: true,
      joinDiscordDismissed: true,
      // Served so Settings -> Setup Guide can offer "Bring onboarding back".
      // The /roadmap page used to host its own undo; it cannot any more,
      // because the page is what gets removed (owner 2026-08-28: *"after
      // onboaridng is put away the onboarding page sho8uld no longer show
      // up"*). Presentation only — it gates nothing.
      roadmapDismissedAt: true,
      postingPausedBannerDismissed: true,
      reconnectBannerDismissed: true,
      /**
       * The V1 -> V2 migration markers, read by
       * components/plan/V1MigrationNotice.tsx.
       *
       * These DO ship to the client, unlike the trial timestamps stripped
       * below, and the difference is what they are FOR. The trial dates are
       * entitlement INPUTS: shipping them invites a client to re-derive a gate
       * the server owns. These are COHORT MARKERS: they pick a copy deck,
       * nothing else. No entitlement, no money and no access follows from them.
       */
      ...V1_MIGRATION_NOTICE_SELECT,
      platformDegradedBannerDismissed: true,
      tiktokBusinessBannerDismissed: true,
      v2LaunchBannerDismissed: true,
      discordLinkDeadlineBannerDismissed: true,
      discordRejoinBannerDismissed: true,
      youtubeDirectBannerDismissed: true,
      // Selected only to answer `discordLinked` below; the snowflake itself is
      // stripped before the response.
      discordUserId: true,
      isCoachingAccount: true,
      isCreatorEnabled: true,
      welcomeVideoSeenAt: true,
      _count: {
        select: {
          connectedAccounts: true,
          scheduledPosts: true,
          campaigns: true,
        },
      },
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // SELF-ONLY "Use my marketplace bio" source: the caller's own listed-portfolio
  // headline/bio, resolved through the SAME public-safe gate as the roster
  // fallback. `null` when they have no listed profile (or are hidden). This is
  // the acting user reading their OWN marketplace about — never anyone else's.
  const marketplaceAbout =
    (await getMarketplaceAbout([userId!])).get(userId!) ?? null;

  /**
   * THE CALLER'S OWN PRIVATE DISCORD SUPPORT CHANNEL, or null.
   *
   * Serves components/V2LaunchBanner.tsx, which has to tell a creator to
   * "contact support in your private Discord channel" and must never say that
   * to somebody who has no such channel. NULL IS THE COMMON CASE: the room only
   * exists once the creator has linked Discord, joined the guild, AND the
   * 10-minute provisioning sweep (worker/discord-member-provision.ts) has
   * reached them.
   *
   * ONE resolver, shared with the creator roadmap's "Open your Discord channel"
   * row (lib/creator/onboarding-roadmap.ts) rather than a second provision
   * query with its own idea of which row wins. It is internally guarded and
   * returns null on any failure: `DiscordMemberProvision` is in the schema but
   * not in every live database, and a missing table must cost one link, never
   * the whole profile.
   *
   * SELF-ONLY. It is resolved from the session's own `userId`, so an act-as
   * session gets the acted-as creator's room and never the admin's.
   */
  const discordSupportChannelUrl = await creatorDiscordSupportChannelUrl(
    userId!,
  );

  // Strip the three entitlement INPUTS before the spread below, and replace
  // them with the server's ANSWERS. See the select for why they never ship.
  const {
    stripeCustomerId,
    stripeSubscriptionId: _sub,
    trialEndsAt: _end,
    trialDecisionMade: _decided,
    teamMemberships: _teamMemberships,
    discordUserId,
    ...publicUser
  } = user;

  // For external URLs (Google profile pic), use directly
  // For S3 paths, use the avatar API endpoint which generates signed URLs
  const result = {
    ...publicUser,
    isEditorStaff: sessionIsEditor(user),
    /** BOOLEAN, never the snowflake. Serves components/DiscordLinkDeadlineBanner.tsx. */
    discordLinked: Boolean(discordUserId),
    /**
     * The plan every gate in the product actually enforces — a lapsed,
     * undecided trial collapses to FREE here even though `plan` still reads
     * MAX. This is what a plan BADGE must render.
     */
    effectivePlan: effectivePlan(user as EffectivePlanUser),
    /**
     * May this account use the marketed PRO/MAX FEATURE set? Same predicate as
     * `GET /api/user/plan`, one import, so the two endpoints cannot drift.
     * A trial resolves to MAX and passes (owner, 2026-08-31: *"Trial gets max
     * feature set"* — see lib/plan-entitlement.ts).
     */
    proFeaturesAvailable: isProTierFeatureEligible(user as EffectivePlanUser),
    /**
     * May this account use the SOFTWARE feature set (AI Video Feedback, Drive
     * batch import, Discord/Slack auto-feedback, daily view refreshes)? Every
     * SOLD tier including LITE — owner, 2026-08-15 — plus an active trial.
     * Mirrors the field of the same name on `GET /api/user/plan`.
     *
     * ⚠️ TWO THINGS HAVE LEFT THIS SET AND EACH HAS ITS OWN FIELD BELOW: the
     * RESEARCH AGENT stops at MAX (owner, 2026-08-31), and the INSPIRATION
     * LIBRARY stops at PRO (owner, 2026-09-03). Neither is answerable here any
     * more, and this field still admits LITE for what remains.
     */
    softwareFeaturesAvailable: isSoftwareFeatureEligible(
      user as EffectivePlanUser,
    ),
    /**
     * May this account open the INSPIRATION LIBRARY (the page and every
     * `/api/inspiration/*` route)? PRO / MAX / ADMIN / active trial — owner,
     * 2026-09-03: *"limit the inspiration page to pro and max plan no lite"* —
     * plus a LITE member of User Generated Motion (owner, 2026-09-30).
     * Mirrors the field of the same name on `GET /api/user/plan` and is the
     * exact predicate `requireInspirationUser` enforces.
     */
    inspirationAvailable: await hasInspirationAccess(
      userId!,
      effectivePlan(user as EffectivePlanUser),
    ),
    /**
     * May this account use the Ripple RESEARCH agent (`POST
     * /api/inspiration/ask`)? MAX / ADMIN / active trial. PRO and LITE get the
     * inspiration library plus the corner help bot instead. Mirrors the field
     * of the same name on `GET /api/user/plan`.
     */
    researchAgentAvailable: isResearchAgentEligible(user as EffectivePlanUser),
    /**
     * Is there a Stripe customer to open a portal for? `POST
     * /api/stripe/portal` 404s ("No billing account found") without one, so a
     * "Manage billing" button shown to an account that has never paid is a
     * button whose only outcome is an error toast. A BOOLEAN, never the id.
     */
    hasBillingAccount: Boolean(stripeCustomerId),
    /**
     * Live paid subscription? BOOLEAN, never the id. The V1 notice cohort
     * needs this so a later-payer (grant stamp + live sub) gets the payer
     * deck. The raw `stripeSubscriptionId` stays stripped above.
     */
    hasPaidSubscription: Boolean(_sub),
    image: user.image
      ? user.image.startsWith("http") ? user.image : `/api/user/avatar?v=${Date.now()}`
      : null,
    marketplaceAbout,
    /**
     * The live community invite. JoinDiscordCard is a client component and
     * cannot read DISCORD_COMMUNITY_INVITE_URL; it already GETs this route
     * for dismiss state, so this is how an operator rotation reaches the
     * sidebar without a redeploy. Same accessor the support page and the
     * onboarding gate use. Never a second literal.
     */
    discordCommunityInviteUrl: discordCommunityInviteUrl(),
    /** See the resolver above. Null whenever the room does not exist yet. */
    discordSupportChannelUrl,
  };

  return NextResponse.json(result);
}
