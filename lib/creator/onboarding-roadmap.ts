import { isRoadmapRolloutCreator, roadmapRolloutPresentation } from "./roadmap-rollout";
/**
 * Server-side creator onboarding roadmap loaders.
 */
import { prisma } from "@/lib/prisma";
import { getPlanStatus, type Plan } from "@/lib/plan";
import {
  buildCreatorOnboardingRoadmap,
  requiresDriveForPlan,
  type CreatorOnboardingRoadmap,
  type CreatorWelcomeVideo,
} from "@/lib/creator/onboarding-roadmap-shared";
import { resolveLessonVideoPlayback } from "@/lib/community/lesson-transcode";
import {
  assertCreatorDiscordJoin,
  discordJoinBlocks,
  isDiscordJoinConfigured,
} from "@/lib/discord/creator-join-gate";
import { getPartnerCallBookingUrl, getSiteSettings } from "@/lib/site-settings";
import { parseCreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";
import { resolvePartnerCallState } from "@/lib/creator/partner-call";
import { platformCourseOrgId } from "@/lib/editor/course-access";
import { discordChannelUrl } from "@/lib/discord/support-link";
import { createSignedDownloadUrl } from "@/lib/storage";

export * from "@/lib/creator/onboarding-roadmap-shared";

export async function loadCreatorOnboardingSignals(userId: string) {
  const status = await getPlanStatus(userId);
  const plan = (status?.plan ?? "FREE") as Plan;
  const isTrialing = Boolean(status?.trial?.isTrialing);
  const requiresDrive = requiresDriveForPlan(plan, isTrialing);

  const [
    ownedCampaignCount,
    // Deals the creator JOINED (a connected account bound to someone else's
    // campaign) — production counts these toward the campaign step too, so the
    // roadmap does not tell a creator with five joined deals to "create a
    // campaign".
    joinedDealCount,
    linkedDriveCount,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    partnerCallBookingUrl,
    discordJoin,
    roadmapUser,
    stepProgressRows,
  ] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      prisma.connectedAccount.count({
        where: { userId, campaignId: { not: null }, disconnectedAt: null },
      }),
      // Boosted posting ended 2026-10-21, so the three boosted-deal counts that
      // stood here (the partner-call gate) are gone.
      prisma.driveWatchFolder.count({ where: { userId, driveTokenExpiry: { not: null } } }),
      // A DISCONNECTED account (disconnectedAt set) no longer backs a live
      // platform connection — only a live one should satisfy the "accounts"
      // step, which gates /finances. Matches the `disconnectedAt: null`
      // convention used everywhere else a "live account" is counted (e.g.
      // lib/brand-inspiration.ts, lib/token-refresh.ts).
      //
      // THE GLOBAL COUNT, DELIBERATELY UNSCOPED: any live account, any campaign.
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
      // ⚠️ DELETED 2026-08-15 — this `user.findUnique` read the two 2026-08-08
      // onboarding gates off `User`, and BOTH of its columns had already
      // stopped being inputs:
      //   · `discordUserId` was superseded 2026-08-14 by CONFIRMED guild
      //     membership (`assertCreatorDiscordJoin`) — linking is a
      //     prerequisite for checking, never the answer.
      //   · `partnerCallBookedAt` was superseded 2026-08-15 by the
      //     per-campaign count above.
      // Leaving the query would have been a per-request lookup feeding
      // nothing. The columns still exist; nothing here reads them.
      // Cached 30s in lib/site-settings.ts, so this is not a per-request query
      // in practice. Null (unset/blank/non-http) ⇒ the partner-call step is
      // skipped, never blocked.
      //
      // ⚠️ `.catch(() => null)` ADDED 2026-08-15, AND IT IS THE FIX FOR A REAL
      // OUTAGE PATH, NOT DEFENSIVE PADDING.
      //
      // This is a SETTINGS read — `getPartnerCallBookingUrl` → `getSiteSettings`
      // → `findUnique`, which SELECTs every column on the row. The moment a
      // column was added to `SiteSettings` (creatorRoadmapOverrides), that
      // SELECT became one deploy-ordering window away from throwing P2022 for
      // every creator at once, exactly as `Campaign.fulfilment` already does
      // two queries above.
      //
      // The overrides read has its own catch. That protected NOTHING on its
      // own: it sits in the same `Promise.all` as this call, and one rejected
      // promise rejects them all — so a throw here took down
      // `GET /api/creator/onboarding-roadmap` AND `redirectIfCreatorNavLocked`,
      // which guards whole pages. A caught sibling is not a caught path.
      //
      // NULL IS THE RIGHT FAILURE VALUE: null makes the partner-call step ABSENT (see
      // `resolvePartnerCallState`), and absent is a skipped NUDGE. It cannot
      // bypass real enforcement — the per-campaign refusal lives at the connect
      // ACTION in `isAdminControlledConnect`, which re-reads its own state and
      // fails closed there.
      getPartnerCallBookingUrl().catch(() => null),
      // ⚠️ NEVER THROWS and never 500s this loader — see
      // `assertCreatorDiscordJoin`'s own catch. It is memoised per process
      // (5 min on a confirmed member, 45 s on "not in the guild") by
      // lib/discord/membership.ts, and an UNLINKED creator — the common case —
      // short-circuits with NO network call at all, so this adds nothing to
      // the hot path for the creators who have not started the flow.
      assertCreatorDiscordJoin(userId),
      // ⛳ THE "USE THE INSPIRATION LIBRARY" STEP'S ONLY SIGNAL (owner,
      // 2026-08-27). Stamped once, on the first OPEN of /inspiration, by
      // `markInspirationVisited`. A count of saves or ask-queries would have
      // been a stricter step than the one asked for: *"just checking out"*.
      //
      // Selects the one column rather than the row: this loader runs on every
      // render of the roadmap card and the nav.
      // ⚠️ ONE ROW, THREE COLUMNS, AND ONLY THE FIRST IS A SIGNAL. The two
      // `roadmap*At` stamps ride this existing read rather than adding a
      // second query on the roadmap's hot path — but they are returned on
      // their own `display` key below, NOT mixed into the signals, and
      // `getCreatorOnboardingRoadmap` destructures them out before the builder
      // ever sees them. That separation is the guarantee that a dismissal
      // cannot tick a step.
      prisma.user
        .findUnique({
          where: { id: userId },
          select: {
            inspirationVisitedAt: true,
            // ⛳ THE "CHECK OUT THE EDITING PAGE" STEP'S ONLY SIGNAL (owner,
            // 2026-09-04). Rides this existing read rather than adding a query
            // to the roadmap's hot path, exactly as the two display stamps do.
            editingVisitedAt: true,
            // ⛳ THE TWO STEPS ADDED WITH THEIR VIDEOS (owner, 2026-09-05:
            // *"you might need to make more steps on onboarding for some of
            // these"* — `credits.mp4` and `finances.mp4`). Same family as the
            // line above, riding the same read for the same reason.
            creditsVisitedAt: true,
            financesVisitedAt: true,
            // ⛳ NOT A COMPLETION SIGNAL — the dead-end guard. A creator who
            // turned auto-editing off is redirected off /editing, so the step
            // must be SKIPPED for them rather than required and unreachable.
            // See `CreatorOnboardingSignals.editingAutoEnabled`.
            autoEditingEnabled: true,
            // ⛳ An EditorAssignment row unlocks the editing step on ANY plan
            // (owner, 2026-10-21: *"only availbe on max and pro plan unless
            // assigned an editor"*). Rides this read instead of a new query;
            // a failed read is 0, which leaves the step plan-keyed.
            _count: { select: { managedByEditor: true } },
            roadmapCelebratedAt: true,
            roadmapDismissedAt: true,
            // ⛳ DISPLAY ONLY: the first-visit welcome popup was closed once.
            welcomeVideoSeenAt: true,
            role: true, plan: true, adminRole: true, adminCapabilities: true,
            isCoachingAccount: true, teamMemberships: { select: { role: true } },
            roadmapRolloutSeenOfferAt: true,
            creatorTrialOfferAt: true,
            creatorTrialAcceptedAt: true,
            creatorTrialCompletedAt: true,
            // ⛳ SYSTEM or MANUAL — the 2026-09-04 sequenced-roadmap ruling.
            // Rides this same read; see `User.roadmapMode`. A failed read
            // leaves it undefined, which the builder reads as SYSTEM — the
            // STRICTER direction, and the one that cannot hand an unlocked
            // product to somebody on a database hiccup.
            roadmapMode: true,
          },
        })
        // Fails OPEN to nulls ⇒ step incomplete AND page visible. A read error
        // must not tick a step the creator has not earned, and must not hide a
        // page they never put away; both opposite directions would.
        .catch(() => null),
      // ⛳ PER-STEP PROGRESS — the fact no code predicate can answer: which
      // steps the creator ticked. (The table's video columns are no longer read:
      // steps carry no videos since 2026-09-16.) Rows are LAZY, so the common answer for a
      // new creator is an empty array and this is a cheap indexed read.
      //
      // ⚠️ FAILS TO EMPTY, WHICH IS INCOMPLETE, NOT COMPLETE. Every field it
      // feeds is a completion, so losing the read must leave steps unticked —
      // never the reverse. The cost of the other direction is a step ticked
      // that nobody did. Same fail direction as the row read above.
      //
      // ⚠️ `?.` AND `?? []`, NOT JUST `.catch()`, AND IT IS NOT BELT-AND-BRACES.
      // `.catch()` only fires once a promise exists. When the RUNNING process's
      // generated client predates this model — a `next dev` server that was
      // started before the migration, and this repo's recurring "the app ships
      // ahead of its migration" window — the delegate is `undefined` and
      // `.findMany` throws a TypeError SYNCHRONOUSLY, before any catch can see
      // it. That took the whole roadmap route to a 500 rather than degrading,
      // which is the exact opposite of what every other read on this path does.
      (prisma.creatorOnboardingStepProgress
        ?.findMany({
          where: { userId },
          select: {
            stepId: true,
            manualCompletedAt: true,
          },
        })
        .catch(() => []) ?? []),
    ]);

  // No boosted deal can exist any more (2026-10-21), so the partner-call gate
  // is never required. The call stays so the signal keeps its shape.
  const partnerCall = resolvePartnerCallState({
    hasBoostedCampaign: false,
    bookingUrlConfigured: partnerCallBookingUrl !== null,
    boostedCampaignsMissingAccountCount: 0,
    boostedCampaignsAwaitingCallCount: 0,
  });

  return {
    campaignCount: ownedCampaignCount + joinedDealCount,
    driveLinked: linkedDriveCount > 0,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    inspirationVisited: roadmapUser?.inspirationVisitedAt != null,
    editingVisited: roadmapUser?.editingVisitedAt != null,
    hasAssignedEditor: (roadmapUser?._count?.managedByEditor ?? 0) > 0,
    // `!= null`, so a failed read (undefined) reads as NOT visited. Every one
    // of these is a completion, so losing the row must leave a step unticked
    // and never tick one nobody earned.
    creditsVisited: roadmapUser?.creditsVisitedAt != null,
    financesVisited: roadmapUser?.financesVisitedAt != null,
    // ⚠️ `!== false`, NOT `=== true`. A failed row read gives `undefined`, and
    // the column defaults to true — so the safe reading of "we do not know" is
    // "the switch is on", which SHOWS the step. Reading it as off would hide a
    // step from a paying creator on a database hiccup.
    editingAutoEnabled: roadmapUser?.autoEditingEnabled !== false,
    // ⚠️ `=== "MANUAL"`, NOT `!== "SYSTEM"`. A failed row read gives
    // `undefined`, and the safe reading of "we do not know" is the STRICTER
    // mode: SYSTEM keeps today's nav locks and today's live predicates. Reading
    // an unknown as MANUAL would unlock every gated route on a hiccup.
    roadmapMode: roadmapUser?.roadmapMode === "MANUAL" ? ("MANUAL" as const) : ("SYSTEM" as const),
    // Keyed by step id, Prisma `Date`s handed straight through — the builder
    // accepts a Date or an ISO string and normalises.
    stepProgress: Object.fromEntries(
      stepProgressRows.map((row) => [
        row.stepId,
        { manualCompletedAt: row.manualCompletedAt },
      ]),
    ),
    requiresDrive,
    // ⚠️ MEMBERSHIP CONFIG, reading process.env, NOT the database. Re-keyed
    // 2026-08-14 from `isDiscordLinkConfigured()` (DISCORD_CLIENT_ID +
    // NEXTAUTH_SECRET), which answered a different question — see
    // `isDiscordJoinConfigured`. Still false on every environment that has not
    // set DISCORD_BOT_TOKEN + DISCORD_COMMUNITY_GUILD_ID, which is exactly the
    // state that must SKIP the Discord step rather than show one nobody can
    // complete.
    discordJoinConfigured: isDiscordJoinConfigured(),
    // ⚠️ CONFIRMED GUILD MEMBERSHIP, not `User.discordUserId != null`. Linking
    // is a prerequisite for checking, never the answer: the old signal ticked
    // the step for a creator who finished Discord's consent screen and never
    // entered the server, while the step's own copy promised them a channel.
    discordJoined: discordJoin.allowed,
    // ⚠️ THE ESCAPE VALVE FOR A MANDATORY STEP. True when the gate is closed
    // but the refusal was INDETERMINATE (our bot, a 429, an outage) rather
    // than a real "they are not a member". Derived from the ONE shared
    // predicate so nothing can drift into a second opinion about which
    // failures are real. See `discordJoinBlocks`.
    discordIndeterminate: !discordJoin.allowed && !discordJoinBlocks(discordJoin),
    discord: discordJoin,
    partnerCallBookingUrl,
    partnerCallRequired: partnerCall.required,
    partnerCallSatisfied: partnerCall.satisfied,
    effectivePlan: plan,
    isTrialing,
    /**
     * ⛔ NOT A SIGNAL. Returned on its own key, beside the signals and never
     * inside them, so `getCreatorOnboardingRoadmap` can strip it before
     * `buildCreatorOnboardingRoadmap` runs. Presentation only: whether the
     * completion burst already played, and whether the creator put the page
     * away. Both fail OPEN (celebrate, and show the page) when the row read
     * failed.
     */
    display: {
      celebrated: roadmapUser?.roadmapCelebratedAt != null,
      dismissed: roadmapUser?.roadmapDismissedAt != null,
      // ⚠️ A FAILED ROW READ READS AS SEEN. A database hiccup must not pop a
      // modal over whatever page the creator opened; the next good read shows
      // it if it is genuinely unseen.
      welcomeVideoSeen: roadmapUser ? roadmapUser.welcomeVideoSeenAt != null : true,
      ...roadmapRolloutPresentation(isRoadmapRolloutCreator(roadmapUser) ? roadmapUser : null),
    },
  };
}

/**
 * The admin's CONTENT overrides for the creator roadmap, or `{}`.
 *
 * ⚠️ FAILS TO THE CODE DEFAULT, never to an error. `SiteSettings` is cached 30s
 * and is already read on this request path (`getPartnerCallBookingUrl`), so the
 * catch is not about the common case — it is about the deploy-ordering window
 * this repo has hit before, where the app ships ahead of its migration and a
 * `SELECT` of the new column throws P2022. An unreadable override blob must
 * degrade to exactly today's hardcoded roadmap; a copy edit failing to apply is
 * a cosmetic miss, a 500 on the creator dashboard is an outage.
 */
async function loadCreatorRoadmapOverrides() {
  const settings = await getSiteSettings().catch(() => null);
  return parseCreatorRoadmapOverrides(settings?.creatorRoadmapOverrides);
}

/**
 * THE WELCOME VIDEO, resolved and signed, or null.
 *
 * Owner, 2026-09-16: *"replace all the entire onboarding vids with just this
 * video, put it above the roadmap"*. The admin stores ONE lesson id
 * (`CreatorRoadmapOverrides.welcomeLessonId`); this turns it into a playable
 * URL for /roadmap and the first-visit popup.
 *
 * Scoped to the PLATFORM ORG — the tenant boundary: a community member's
 * lesson id must not land on every creator's roadmap. Null when unset, when
 * the lesson is gone or foreign, when it has no playable path, or when signing
 * throws. ⚠️ NEVER THROWS: this backs `redirectIfCreatorNavLocked`, so a
 * failure costs the video, never the page.
 */
export async function resolveCreatorWelcomeVideo(
  lessonId: string | undefined,
): Promise<CreatorWelcomeVideo | null> {
  if (!lessonId) return null;
  try {
    const platformOrgId = await platformCourseOrgId();
    if (!platformOrgId) return null;
    const lesson = await prisma.lesson.findFirst({
      where: { id: lessonId, module: { course: { brandId: platformOrgId } } },
      select: { id: true, title: true, videoPath: true, videoRenditionPath: true, durationSec: true },
    });
    if (!lesson) return null;
    const { path } = resolveLessonVideoPlayback(lesson);
    if (!path) return null;
    const videoUrl = await createSignedDownloadUrl(path);
    return { lessonId: lesson.id, title: lesson.title, videoUrl, durationSec: lesson.durationSec };
  } catch (error) {
    console.error("[creator-roadmap] welcome video could not be resolved", error);
    return null;
  }
}

/**
 * The deep link into this creator's own private Discord support channel, or
 * null. Owner, 2026-09-05: the joined Discord row offers *"Open your Discord
 * channel"*.
 *
 * ⚠️ ONLY FOR A CONFIRMED MEMBER, and only ever null otherwise. Offering the
 * room to somebody who is not in the server is a link that 404s inside Discord.
 * THE MEMBERSHIP GATE IS THE CALLER'S, not this function's: the roadmap keys it
 * on its own Discord step (`roadmap.discord?.allowed`), and the V2 launch banner
 * (components/V2LaunchBanner.tsx, via GET /api/user/profile) keys it on the
 * provision row alone, which only the sweep writes and only for a member it
 * actually found in the guild. Two callers, two honest predicates, ONE query.
 *
 * ⚠️ ITS OWN GUARDED QUERY, for the reason `app/support/page.tsx` states at
 * length: `DiscordMemberProvision` is in the schema but does not exist in every
 * live database, and this loader backs `redirectIfCreatorNavLocked`. A missing
 * table must cost one button, never a page.
 */
export async function creatorDiscordSupportChannelUrl(
  userId: string,
): Promise<string | null> {
  try {
    const provision = await prisma.discordMemberProvision.findFirst({
      where: { userId, supportChannelId: { not: null } },
      select: { guildId: true, supportChannelId: true },
      orderBy: { provisionedAt: "desc" },
    });
    if (!provision?.guildId || !provision.supportChannelId) return null;
    return discordChannelUrl(provision.guildId, provision.supportChannelId);
  } catch {
    return null;
  }
}

export async function getCreatorOnboardingRoadmap(userId: string): Promise<CreatorOnboardingRoadmap> {
  const [loaded, overrides] = await Promise.all([
    loadCreatorOnboardingSignals(userId),
    loadCreatorRoadmapOverrides(),
  ]);
  // ⛔ `display` IS DESTRUCTURED OUT HERE, WITH `effectivePlan` AND
  // `isTrialing`, AND THAT LINE IS THE LOAD-BEARING ONE. The builder is a pure
  // function of live predicates; handing it a dismissal is what would let
  // "I put the page away" become "the step is done". It is re-attached AFTER
  // the build, next to `welcomeVideo`, where it can only be read by a renderer.
  const { effectivePlan, isTrialing: _t, display, ...signals } = loaded;
  const roadmap = buildCreatorOnboardingRoadmap(signals, effectivePlan, overrides);
  const [welcomeVideo, channelUrl] = await Promise.all([
    resolveCreatorWelcomeVideo(overrides.welcomeLessonId),
    roadmap.discord?.allowed === true
      ? creatorDiscordSupportChannelUrl(userId)
      : Promise.resolve(null),
  ]);
  return {
    ...roadmap,
    discordChannelUrl: channelUrl,
    display,
    welcomeVideo,
  };
}
