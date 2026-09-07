import { isRoadmapRolloutCreator, roadmapRolloutPresentation } from "./roadmap-rollout";
/**
 * Server-side creator onboarding roadmap loaders.
 */
import { prisma } from "@/lib/prisma";
import { getPlanStatus, type Plan } from "@/lib/plan";
import {
  attachMediaToRoadmap,
  buildCreatorOnboardingRoadmap,
  requiresDriveForPlan,
  type CreatorOnboardingRoadmap,
  type CreatorStepMedia,
} from "@/lib/creator/onboarding-roadmap-shared";
import type {
  CreatorRoadmapOverrides,
  CreatorRoadmapStepOverride,
} from "@/lib/creator/onboarding-roadmap-overrides";
import { resolveLessonVideoPlayback } from "@/lib/community/lesson-transcode";
import { orgResourceLinksInclude, projectAttachedOrgResources } from "@/lib/org/resources";
import {
  assertCreatorDiscordJoin,
  discordJoinBlocks,
  isDiscordJoinConfigured,
} from "@/lib/discord/creator-join-gate";
import { getPartnerCallBookingUrl, getSiteSettings } from "@/lib/site-settings";
import { parseCreatorRoadmapOverrides, stepLessonIds } from "@/lib/creator/onboarding-roadmap-overrides";
import { resolvePartnerCallState } from "@/lib/creator/partner-call";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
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
    // campaign". Merged in alongside V2's boosted counters.
    joinedDealCount,
    boostedCampaignCount,
    boostedCampaignsMissingAccountCount,
    boostedCampaignsAwaitingCallCount,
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
      // ⚠️⚠️⚠️ THE CALL GATE, RE-KEYED 2026-08-15 FROM THE USER TO THE CAMPAIGN.
      // Owner, verbatim: *"Also require a booked meeting for each new boosted
      // campaigns set up, book a call each time to connect accounts on boosted
      // campaigns"*.
      //
      // This REPLACES `selfAttestedBooked: onboardingUser.partnerCallBookedAt
      // != null` — one booking per USER, for life. That was BUG 3 of the same
      // root cause the two queries above already fixed twice (an aggregate
      // answering "ANY campaign of mine" when the question is "THIS campaign"),
      // and the worst of the three: a creator who attested once satisfied the
      // gate for every boosted campaign they would ever create, so a campaign
      // boosted months later, with nothing attached and never mentioned to the
      // partner, was silently covered. See partner-call.ts's
      // `resolvePartnerCallState` docblock for the full three-bug history.
      //
      // Deliberately the query DIRECTLY ABOVE plus `partnerCallBookedAt: null`,
      // so it cannot count a campaign that already has an account and the two
      // signals cannot drift apart about what "set up" means.
      //
      // ⚠️ `.catch(() => 1)` — NOT `0` — for exactly the reason its sibling
      // gives: `0` is the value that SATISFIES the gate, so it is the one value
      // a database error must never silently produce. Opposite direction from
      // `hasBoostedCampaign` above, and both are correct.
      prisma.campaign
        .count({
          where: {
            userId,
            ...BOOSTED_CAMPAIGN_WHERE,
            connectedAccounts: { none: { disconnectedAt: null } },
            partnerCallBookedAt: null,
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
      // NULL IS THE RIGHT FAILURE VALUE, for the same reason the boosted-campaign
      // count fails to 0: null makes the partner-call step ABSENT (see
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
            roadmapCelebratedAt: true,
            roadmapDismissedAt: true,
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
      // ⛳ PER-STEP PROGRESS — the two facts no code predicate can answer:
      // which step videos were watched to the end, and (MANUAL mode) which
      // steps the creator ticked. Rows are LAZY, so the common answer for a
      // new creator is an empty array and this is a cheap indexed read.
      //
      // ⚠️ FAILS TO EMPTY, WHICH IS INCOMPLETE, NOT COMPLETE. Every field it
      // feeds is a completion, so losing the read must leave steps unticked and
      // videos unwatched — never the reverse. The cost is a creator briefly
      // asked to re-watch; the cost of the other direction is a step ticked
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
            videoWatchedAt: true,
            manualCompletedAt: true,
            // ⛳ PER-LESSON, for a step that carries more than one (owner,
            // 2026-09-05: *"you can have both videos here"*). An EMPTY array
            // beside a set `videoWatchedAt` is the pre-2026-09-05 row shape and
            // the builder reads it as "all of them" — see the column's own
            // docblock and `stepVideos`.
            watchedLessonIds: true,
          },
        })
        .catch(() => []) ?? []),
    ]);

  const partnerCall = resolvePartnerCallState({
    // Re-keyed 2026-08-14: was `plan: planTierFromDb(plan)`. See
    // lib/creator/partner-call.ts's module header for why plan tier was the
    // wrong signal and boosted-campaign existence is the right one.
    hasBoostedCampaign: boostedCampaignCount > 0,
    bookingUrlConfigured: partnerCallBookingUrl !== null,
    // The already-set-up escape hatch — counts MISSING boosted campaigns, not
    // present accounts. See the query's own comment for the two-bug history.
    boostedCampaignsMissingAccountCount,
    // Re-keyed 2026-08-15 from `selfAttestedBooked: onboardingUser?.
    // partnerCallBookedAt != null`. `User.partnerCallBookedAt` is a tombstone
    // — this loader no longer reads it at all. See the query's own comment.
    boostedCampaignsAwaitingCallCount,
  });

  return {
    campaignCount: ownedCampaignCount + joinedDealCount,
    driveLinked: linkedDriveCount > 0,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    inspirationVisited: roadmapUser?.inspirationVisitedAt != null,
    editingVisited: roadmapUser?.editingVisitedAt != null,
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
        {
          videoWatchedAt: row.videoWatchedAt,
          manualCompletedAt: row.manualCompletedAt,
          watchedLessonIds: row.watchedLessonIds ?? [],
        },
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
 * A lesson's `resources` JSON is `[{label, url}]` — but it is a `Json` column,
 * so it can be anything. Keep labelled outbound http(s) links; drop the rest.
 */
function lessonLinks(raw: unknown): { label: string; url: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { label: string; url: string }[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { label, url } = entry as { label?: unknown; url?: unknown };
    if (typeof label !== "string" || typeof url !== "string") continue;
    const trimmedLabel = label.trim();
    const trimmedUrl = url.trim();
    if (trimmedLabel.length === 0 || trimmedUrl.length === 0) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
    out.push({ label: trimmedLabel, url: trimmedUrl });
  }
  return out;
}

/**
 * Resolve the material an admin attached to creator roadmap steps, keyed by
 * step id. Free when unused. Scoped to the platform org. Fails to no material,
 * never to an error — this backs `redirectIfCreatorNavLocked`.
 */
export async function resolveCreatorStepMedia(
  overrides: CreatorRoadmapOverrides,
  opts?: {
    /**
     * THE LESSONS WHOSE ASSETS MAY BE SIGNED, KEYED BY STEP — for every step
     * the sequence walk marked `done` or `current`, the lessons on it that are
     * not themselves locked.
     *
     * ⛳ THIS IS THE "CAN'T WATCH AHEAD" RULE, ENFORCED WHERE THE URL IS MINTED.
     * Owner, 2026-09-04: *"The video should be gated sequentially to make sure
     * that they can't watch ahead."* A signed Supabase URL is a bearer token:
     * once it is in the payload the video is watchable, whatever the UI
     * renders. So a LOCKED asset is never signed at all.
     *
     * ⚠️ PER LESSON SINCE 2026-09-05, AND THAT IS A FIX, NOT A REFINEMENT. It
     * was a `ReadonlySet<string>` of STEP ids, and every lesson on a signable
     * step was signed — including one the builder had marked `locked: true`
     * because its predecessor was unfinished. Measured on the `credits` step:
     * lesson 2 came back `locked: true` with a live 206-serving URL beside it,
     * so *"the second unlocks when the first is finished"* (owner, 2026-09-05)
     * was enforced only by the client not rendering a player. The step half of
     * the rule and the lesson half are the same ruling and now share one
     * mechanism: a step absent from the map signs nothing, and a lesson absent
     * from its step's set signs nothing.
     *
     * ⚠️ IT IS "SIGN", NOT "RESOLVE". The course page lists every step's
     * lessons and *"locked steps' lessons show a padlock"* — which needs the
     * lesson's TITLE and DURATION, neither of which is a secret and neither of
     * which is a URL. So an unsignable lesson still comes back, with every
     * signed field null. Absent means sign everything, which is what the
     * admin-side and fixture callers want.
     */
    readonly sign?: ReadonlyMap<string, ReadonlySet<string>>;
    /**
     * RESOLVE ONLY THESE STEPS. Absent means all of them. The creator loader
     * passes the non-SKIPPED steps: a step this creator's plan skips
     * (`editing` and `credits` on LITE) is not theirs to watch at all, and the
     * creator video routes already answer 404 `step_not_found` for it.
     */
    readonly only?: ReadonlySet<string>;
  },
): Promise<Map<string, CreatorStepMedia[]>> {
  const byStep = new Map<string, CreatorStepMedia[]>();

  // ⚠️ ORDERED, AND THE ORDER IS THE STEP'S. `stepLessonIds` is the one reader
  // of `lessonIds` / the legacy `lessonId`, so the roadmap row, this payload
  // and the builder's own `videos` list can never disagree about the sequence.
  const wanted = Object.entries(overrides.steps ?? {})
    .map(([stepId, o]) => [stepId, stepLessonIds(o)] as const)
    .filter(([stepId, ids]) => ids.length > 0 && (opts?.only === undefined || opts.only.has(stepId)));
  if (wanted.length === 0) return byStep;

  try {
    const platformOrgId = await platformCourseOrgId();
    if (!platformOrgId) return byStep;

    const lessons = await prisma.lesson.findMany({
      where: {
        id: { in: [...new Set(wanted.flatMap(([, ids]) => ids))] },
        // THE TENANT BOUNDARY — a community (member) lesson id must not land
        // on every creator's roadmap.
        module: { course: { brandId: platformOrgId } },
      },
      select: {
        id: true,
        title: true,
        videoPath: true,
        videoRenditionPath: true,
        pdfPath: true,
        textContent: true,
        durationSec: true,
        resources: true,
        orgResources: orgResourceLinksInclude,
      },
    });

    // THE ONE PLACE THE RULE IS ASKED — both halves of it. A step missing from
    // the map is locked; a lesson missing from its step's set is locked behind
    // the lesson before it. Absent map means sign everything.
    const maySign = (stepId: string, lessonId: string): boolean =>
      opts?.sign === undefined || opts.sign.get(stepId)?.has(lessonId) === true;

    // ONE signed projection per lesson, built only for the lessons at least one
    // step may play. A lesson nothing may play is never signed, so the signing
    // cost tracks what the creator can actually open.
    const signable = new Set(
      wanted.flatMap(([stepId, ids]) => ids.filter((id) => maySign(stepId, id))),
    );

    const signedByLesson = new Map<string, CreatorStepMedia>();
    const lockedByLesson = new Map<string, CreatorStepMedia>();
    await Promise.all(
      lessons.map(async (l) => {
        // The padlocked projection: what a lesson IS, with nothing it holds.
        // No URL, no notes, no links, no library files — a title, a length and
        // the fact that it exists.
        lockedByLesson.set(l.id, {
          lessonId: l.id,
          title: l.title,
          videoUrl: null,
          durationSec: l.durationSec,
          pdfUrl: null,
          textContent: null,
          links: [],
          resources: [],
        });
        if (!signable.has(l.id)) return;
        const playback = resolveLessonVideoPlayback(l);
        const [videoUrl, pdfUrl, resources] = await Promise.all([
          playback.path
            ? createSignedDownloadUrl(playback.path).catch(() => null)
            : Promise.resolve(null),
          l.pdfPath ? createSignedDownloadUrl(l.pdfPath).catch(() => null) : Promise.resolve(null),
          projectAttachedOrgResources(l.orgResources, { sign: true }).catch(() => []),
        ]);
        signedByLesson.set(l.id, {
          lessonId: l.id,
          title: l.title,
          videoUrl,
          durationSec: l.durationSec,
          pdfUrl,
          textContent: l.textContent,
          links: lessonLinks(l.resources),
          resources: resources.map((r) => ({
            id: r.id,
            kind: r.kind,
            title: r.title,
            url: r.url,
            downloadUrl: r.downloadUrl,
          })),
        });
      }),
    );

    for (const [stepId, lessonIds] of wanted) {
      const media = lessonIds
        .map((id) => (maySign(stepId, id) ? signedByLesson.get(id) : lockedByLesson.get(id)))
        .filter((m): m is CreatorStepMedia => m !== undefined);
      if (media.length > 0) byStep.set(stepId, media);
    }
  } catch {
    return new Map();
  }

  return byStep;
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

/**
 * DROP LESSON IDS THAT NO LONGER RESOLVE, BEFORE THEY CAN GATE ANYTHING.
 *
 * ⛳ "RESOLVE" NOW INCLUDES "CAN BE GATED HONESTLY" (onboarding-07, 2026-09-06).
 * A lesson row with no positive `durationSec` is pruned exactly like a deleted
 * one, because `canFinishLesson` (lib/community/courses.ts) has no denominator
 * for it and — since the same finding — refuses the finish outright. Left in,
 * `stepVideos` would still mark the step `required: true`, the finish route
 * would always answer 409, and this is the onboarding-01 lockout again with a
 * different cause. Pruned, the step keeps its own predicate and nobody is
 * walled. The producer of unmeasured durations in bulk
 * (`scripts/attach-onboarding-videos.mts`) already refuses to write one, so this
 * covers the remaining path: an admin attaching a recording the BROWSER could
 * not measure (`AdminCreatorRoadmapTab` reads the duration with
 * `readDuration(file).catch(() => null)` — HEVC returns null), and the remedy is
 * to re-attach or set the duration in the admin tab.
 *
 * ⛔ THE LOCKOUT THIS CLOSES (onboarding-01, 2026-09-06). `stepVideos` in the
 * builder decides a step's video is REQUIRED from the admin overrides blob
 * alone — it never asks whether the lesson still exists, still belongs to the
 * platform org, or still holds a playable object. When an admin deletes a
 * lesson from the roadmap tab (or `adopt-course` re-points the container, or
 * `platformCourseOrgId()` resolves to null) all four creator routes then
 * refuse: play/progress/finish answer 404 `video_unavailable`, and complete
 * answers 409 `video_not_finished`. So `videoWatchedAt` can NEVER be stamped,
 * `videoSatisfied` is false forever, the step never leaves `current`,
 * `creatorOnboardingUnfinished` stays true — and `creatorOnboardingBounce`
 * throws the creator back to /roadmap on EVERY navigation, permanently, with no
 * creator-side remedy. The sidebar shows no padlock either, because nav rules
 * read `completed` (which is true), so every link looks live and every click
 * bounces.
 *
 * ⛳ IT IS THE ONLY GATE IN THIS MODULE THAT FAILS CLOSED. Nav rules fail open
 * on a missing rule or a missing step; the roadmap user row is
 * `.catch(() => null)`; an `optional` step never blocks precisely so it cannot
 * "wall every creator behind an unpublished first video, or behind a Discord
 * outage" (the builder's own words). This restores that direction for the one
 * gate that lost it.
 *
 * ⚠️ PRUNED HERE, NOT WEAKENED IN THE BUILDER. Making the builder ignore a
 * required video whenever the step's predicate is met would delete the gate for
 * WORKING videos too — a creator who did the thing without watching would
 * advance, which is not what "watch to the end to continue" means. The honest
 * fix is to stop asserting `required` for a lesson that does not exist, so
 * `required` means what it says and the builder stays a pure function of what
 * it is handed.
 *
 * ⚠️ WHAT THIS DOES NOT COVER, stated rather than implied: it checks the ROW,
 * not the OBJECT. A lesson whose row survives but whose video file has left
 * storage still gates. Closing that needs a storage probe per lesson on every
 * roadmap read, which is not a trade worth making here — but it means this is a
 * narrowing of the lockout, not proof it is gone.
 *
 * Fails OPEN on its own error: a DB blip returns the overrides untouched rather
 * than silently stripping every video gate in the product.
 */
async function pruneUnresolvableLessons(
  overrides: CreatorRoadmapOverrides,
): Promise<CreatorRoadmapOverrides> {
  const steps = overrides.steps;
  if (!steps) return overrides;

  const wanted = [
    ...new Set(Object.values(steps).flatMap((o) => stepLessonIds(o))),
  ];
  if (wanted.length === 0) return overrides;

  let live: Set<string>;
  try {
    const platformOrgId = await platformCourseOrgId();
    if (!platformOrgId) {
      // No platform course org at all — every lesson id is unresolvable, and
      // that is exactly one of the measured causes. Prune them all.
      live = new Set<string>();
    } else {
      const rows = await prisma.lesson.findMany({
        where: {
          id: { in: wanted },
          // The SAME tenant boundary `resolveCreatorStepMedia` applies, so the
          // gate and the payload agree about which lessons exist.
          module: { course: { brandId: platformOrgId } },
          // A video the server cannot measure cannot be gated on reaching its
          // end, so it must not be asserted required. See the docblock.
          durationSec: { gt: 0 },
        },
        select: { id: true },
      });
      live = new Set(rows.map((r) => r.id));
    }
  } catch {
    return overrides;
  }

  if (wanted.every((id) => live.has(id))) return overrides;

  const prunedSteps: Record<string, CreatorRoadmapStepOverride> = {};
  for (const [stepId, o] of Object.entries(steps)) {
    const kept = stepLessonIds(o).filter((id) => live.has(id));
    // `lessonIds` is written even when empty: it is what `stepLessonIds` reads
    // FIRST, so leaving a stale legacy `lessonId` behind would re-arm the gate
    // this function just disarmed.
    prunedSteps[stepId] = { ...o, lessonIds: kept, lessonId: undefined };
  }
  return { ...overrides, steps: prunedSteps };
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
  // the build, next to `media`, where it can only be read by a renderer.
  const { effectivePlan, isTrialing: _t, display, ...signals } = loaded;
  // ⛳ BEFORE THE BUILD, so a deleted lesson cannot gate a step. See
  // `pruneUnresolvableLessons` — a required video nobody can play used to wall
  // a creator out of the whole product, permanently.
  const playable = await pruneUnresolvableLessons(overrides);
  const roadmap = buildCreatorOnboardingRoadmap(signals, effectivePlan, playable);
  // ⛔ LOCKED STEPS GET NOTHING SIGNED. The set is derived from the finished
  // roadmap, so the sequence decides it exactly once and the payload cannot
  // disagree with the padlocks. See `resolveCreatorStepMedia`'s second
  // parameter for why hiding it client-side would not have been enough.
  //
  // `state` is absent only on a hand-built step, and absent reads as `current`
  // — the fail-open direction this whole module uses, so a fixture is never
  // stripped of the material it was written to render.
  //
  // A SKIPPED step is excluded too, and for a different reason. The walk gives
  // it `state: "done"` so it cannot stall the sequence, but a step this
  // creator's plan skips (`editing` and `credits` on LITE) is not theirs to
  // watch. The creator video routes answer 404 `step_not_found` for it, and
  // this is the same rule on the other door, so the payload cannot hand out a
  // URL the routes would refuse.
  //
  // ⛳ AND IT IS PER LESSON, NOT PER STEP (2026-09-05). A step carries an
  // ORDERED list now, and *"the second unlocks when the first is finished"* is
  // the same ruling as the step lock one level down — so it gets the same
  // enforcement. `stepVideos` already decided which lesson is open; this reads
  // its answer rather than deriving a second opinion, which is what kept the
  // payload and the padlocks in agreement at the step level.
  const signableLessonsByStep = new Map<string, ReadonlySet<string>>(
    roadmap.steps
      .filter((s) => (s.state ?? "current") !== "locked" && !s.skipped)
      .map((s) => [
        s.id,
        new Set((s.videos ?? []).filter((v) => !v.locked).map((v) => v.lessonId)),
      ]),
  );
  // ⛳ RESOLVED FOR EVERY STEP THIS CREATOR HAS, SIGNED ONLY FOR THE UNLOCKED
  // ONES (2026-09-05). The course page lists a locked step's lessons behind a
  // padlock, which needs their titles; nothing about that hands out a URL.
  const ownStepIds = new Set(roadmap.steps.filter((s) => !s.skipped).map((s) => s.id));
  const [mediaByStep, channelUrl] = await Promise.all([
    resolveCreatorStepMedia(playable, { sign: signableLessonsByStep, only: ownStepIds }),
    roadmap.discord?.allowed === true
      ? creatorDiscordSupportChannelUrl(userId)
      : Promise.resolve(null),
  ]);
  return {
    ...attachMediaToRoadmap(roadmap, mediaByStep),
    discordChannelUrl: channelUrl,
    display,
  };
}
