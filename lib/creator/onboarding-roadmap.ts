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
import type { CreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";
import { resolveLessonVideoPlayback } from "@/lib/community/lesson-transcode";
import { orgResourceLinksInclude, projectAttachedOrgResources } from "@/lib/org/resources";
import {
  assertCreatorDiscordJoin,
  discordJoinBlocks,
  isDiscordJoinConfigured,
} from "@/lib/discord/creator-join-gate";
import { getPartnerCallBookingUrl, getSiteSettings } from "@/lib/site-settings";
import { parseCreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";
import { resolvePartnerCallState } from "@/lib/creator/partner-call";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
import { platformCourseOrgId } from "@/lib/editor/course-access";
import { createSignedDownloadUrl } from "@/lib/storage";

export * from "@/lib/creator/onboarding-roadmap-shared";

export async function loadCreatorOnboardingSignals(userId: string) {
  const status = await getPlanStatus(userId);
  const plan = (status?.plan ?? "FREE") as Plan;
  const isTrialing = Boolean(status?.trial?.isTrialing);
  const requiresDrive = requiresDriveForPlan(plan, isTrialing);

  const [ownedCampaignCount, joinedDealCount, linkedDriveCount, accountCount, plannedPostCount, publishedPostCount] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      prisma.connectedAccount.count({
        where: { userId, campaignId: { not: null }, disconnectedAt: null },
      }),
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
    partnerCallRequired: partnerCall.required,
    partnerCallSatisfied: partnerCall.satisfied,
    effectivePlan: plan,
    isTrialing,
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
): Promise<Map<string, CreatorStepMedia>> {
  const byStep = new Map<string, CreatorStepMedia>();

  const wanted = Object.entries(overrides.steps ?? {})
    .map(([stepId, o]) => [stepId, o.lessonId] as const)
    .filter((pair): pair is readonly [string, string] => typeof pair[1] === "string");
  if (wanted.length === 0) return byStep;

  try {
    const platformOrgId = await platformCourseOrgId();
    if (!platformOrgId) return byStep;

    const lessons = await prisma.lesson.findMany({
      where: {
        id: { in: [...new Set(wanted.map(([, lessonId]) => lessonId))] },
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

    const mediaByLesson = new Map<string, CreatorStepMedia>();
    await Promise.all(
      lessons.map(async (l) => {
        const playback = resolveLessonVideoPlayback(l);
        const [videoUrl, pdfUrl, resources] = await Promise.all([
          playback.path
            ? createSignedDownloadUrl(playback.path).catch(() => null)
            : Promise.resolve(null),
          l.pdfPath ? createSignedDownloadUrl(l.pdfPath).catch(() => null) : Promise.resolve(null),
          projectAttachedOrgResources(l.orgResources, { sign: true }).catch(() => []),
        ]);
        mediaByLesson.set(l.id, {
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

    for (const [stepId, lessonId] of wanted) {
      const media = mediaByLesson.get(lessonId);
      if (media) byStep.set(stepId, media);
    }
  } catch {
    return new Map();
  }

  return byStep;
}

export async function getCreatorOnboardingRoadmap(userId: string): Promise<CreatorOnboardingRoadmap> {
  const [loaded, overrides] = await Promise.all([
    loadCreatorOnboardingSignals(userId),
    loadCreatorRoadmapOverrides(),
  ]);
  const { effectivePlan, isTrialing: _t, ...signals } = loaded;
  const roadmap = buildCreatorOnboardingRoadmap(signals, effectivePlan, overrides);
  const mediaByStep = await resolveCreatorStepMedia(overrides);
  return attachMediaToRoadmap(roadmap, mediaByStep);
}
