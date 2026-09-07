import { notFound } from "next/navigation";

import { HarnessRoadmap } from "./HarnessRoadmap";
import { OnboardingRoadmapCompactCopy } from "@/e2e/visual/harness-components/OnboardingRoadmapCompactCopy";
import {
  defaultCreatorNavRules,
  buildCreatorOnboardingRoadmap,
  type CreatorOnboardingRoadmap,
  type CreatorOnboardingStep,
  type CreatorOnboardingStepId,
  type CreatorRoadmapMode,
  type CreatorStepState,
} from "@/lib/creator/onboarding-roadmap-shared";

const done: CreatorOnboardingRoadmap = {
  steps: [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false, state: "done", videos: [], canCheckOff: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/posts/create?accounts=1", completed: true, skipped: false, state: "done", videos: [], canCheckOff: false },
    { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create?tab=new", completed: true, skipped: false, state: "done", videos: [], canCheckOff: false },
  ],
  trail: [
    { status: "done", completed: true },
    { status: "done", completed: true },
    { status: "done", completed: true },
  ],
  done: 3,
  total: 3,
  pct: 100,
  nextStep: null,
  focusMode: false,
  requiresDrive: false,
  driveLinked: false,
  effectivePlan: "PRO",
  navRules: defaultCreatorNavRules(),
};

const SAMPLE_MEDIA = {
  lessonId: "lesson-connect-accounts",
  title: "How to connect Instagram and TikTok",
  videoUrl: "/next.svg",
  durationSec: 154,
  pdfUrl: "/next.svg",
  textContent:
    "Connect Instagram first. TikTok's approval can take a day, and you can keep planning while you wait.",
  links: [
    { label: "Instagram: professional account setup", url: "https://help.instagram.com" },
  ],
  resources: [
    {
      id: "res-checklist",
      kind: "PDF" as const,
      title: "Account connection checklist",
      url: null,
      downloadUrl: "/next.svg",
    },
  ],
};

const withMaterial: CreatorOnboardingRoadmap = {
  ...done,
  steps: done.steps.map((s) =>
    // ⛳ "campaign", NOT "accounts" (2026-09-05). The accounts step carries no
    // video at all now — its own live predicate completes it — so hanging the
    // sample material there would show a state the product cannot produce.
    s.id === "campaign" ? { ...s, media: [SAMPLE_MEDIA] } : s,
  ),
};

/* ═══ THE SEQUENTIAL CASES (2026-09-04) ══════════════════════════════════════
 * Owner: *"The step should be expandable and it should only expand to show the
 * video if the person is on that step… The video should be gated sequentially
 * to make sure that they can't watch ahead."*
 *
 * Hand-built rather than run through `buildCreatorOnboardingRoadmap`, because
 * the states worth LOOKING at are the ones a database would have to be arranged
 * to produce: a locked row, a current row whose video is unwatched, the same
 * row once it is watched, and a MANUAL creator's disabled check-off. The
 * builder's own sequence walk is covered by its unit tests; this file exists so
 * the RENDERING of each state can be captured with no session and no rows.
 */
/** What each fixture lesson is called and how long it runs, for the posters. */
const LESSON_TITLES: Record<string, string> = {
  "lesson-boosted": "Boosted vs normal posting, and UGC deals",
  "lesson-credits": "How credits work",
  "lesson-campaign": "Connecting your accounts to UGC deals",
  "lesson-inspiration": "Finding ideas in the inspiration section",
  "lesson-editing": "Sending a post to editing",
  "lesson-finances": "Your finances page",
  "lesson-publish": "Posting and planning",
};
const LESSON_SECONDS: Record<string, number> = {
  "lesson-boosted": 238,
  "lesson-credits": 217,
  "lesson-campaign": 204,
  "lesson-inspiration": 343,
  "lesson-editing": 162,
  "lesson-finances": 87,
  "lesson-publish": 218,
};

/**
 * ⛳ THE ORDER AND THE SECOND ROW ARE THE 2026-09-05 RULING. The owner walked
 * their own onboarding and said, at the credits row: *"For this step rename it
 * to How boosted versus normal UGC deals and credits work: have both the
 * credits video and the boosted video under that. Move this step above the
 * campaign creation thing."* So `credits` sits second and carries TWO lessons,
 * and `accounts` carries none — its own live predicate completes it.
 */
const SEQUENCE: Array<{ id: CreatorOnboardingStepId; title: string; description: string; href: string; lessons?: string[] }> = [
  { id: "discord", title: "Join the Ripple Discord", description: "Your private support channel opens the moment you join.", href: "/settings" },
  { id: "credits", title: "How boosted versus normal UGC deals and credits work", description: "How a boosted deal differs from a normal one, and what your credits pay for.", href: "/credits", lessons: ["lesson-boosted", "lesson-credits"] },
  { id: "campaign", title: "Set up your UGC deal", description: "Create a UGC deal or join your brand's program.", href: "/campaigns", lessons: ["lesson-campaign"] },
  { id: "accounts", title: "Connect your accounts", description: "Attach the accounts this deal posts from.", href: "/posts/create?accounts=1" },
  { id: "inspiration", title: "Find your inspiration", description: "The library of what is working right now.", href: "/inspiration", lessons: ["lesson-inspiration"] },
  { id: "editing", title: "Send a video to editing", description: "Hand a clip to an editor without leaving Ripple.", href: "/editing", lessons: ["lesson-editing"] },
  { id: "finances", title: "Check your finances", description: "Where the money from a deal lands.", href: "/finances", lessons: ["lesson-finances"] },
  { id: "publish", title: "Publish your first video", description: "Post it, or line it up in the planner.", href: "/posts/create?tab=new", lessons: ["lesson-publish"] },
];

/** Build one fixture: `currentIndex` is the row the creator is on. */
function sequenceRoadmap(opts: {
  mode: CreatorRoadmapMode;
  currentIndex: number;
  /** Has the CURRENT row's video been watched to the end? */
  watched: boolean;
}): CreatorOnboardingRoadmap {
  const steps: CreatorOnboardingStep[] = SEQUENCE.map((s, i) => {
    const state: CreatorStepState =
      i < opts.currentIndex ? "done" : i === opts.currentIndex ? "current" : "locked";
    const watchedAt =
      state === "done" || (state === "current" && opts.watched)
        ? "2026-09-04T10:00:00.000Z"
        : null;
    // ⛳ THE SECOND LESSON IS LOCKED UNTIL THE FIRST IS FINISHED, and this
    // fixture reproduces that rather than restating it: only the FIRST
    // unfinished lesson is open. So the credits row is where the rule can be
    // LOOKED at — one open poster and one padlocked one on a single step.
    const videos = (s.lessons ?? []).map((lessonId, li) => ({
      lessonId,
      required: true,
      watchedAt: li === 0 ? watchedAt : null,
      locked: li > 0 && watchedAt === null,
    }));
    return {
      id: s.id,
      title: s.title,
      description: s.description,
      href: s.href,
      completed: state === "done",
      skipped: false,
      state,
      videos,
      // The row's POSTERS. Omitted on a locked STEP because a locked row cannot
      // be opened in this card, so nothing here would ever draw them — the
      // course page is where a locked step's (unsigned) lessons are listed.
      media:
        state === "locked"
          ? undefined
          : (s.lessons ?? []).map((lessonId) => ({
              lessonId,
              title: LESSON_TITLES[lessonId] ?? lessonId,
              videoUrl: null,
              durationSec: LESSON_SECONDS[lessonId] ?? null,
              pdfUrl: null,
              textContent: null,
              links: [],
              resources: [],
            })),
      // ⛳ EVERY REQUIRED LESSON, NOT `opts.watched`. This read
      // `lessons.length === 0 || opts.watched`, which on the two-lesson credits
      // row drew an ENABLED "Mark as done" beside a second lesson still saying
      // "WATCH 3:37" — a state `buildCreatorOnboardingRoadmap` cannot produce,
      // on the one harness that exists so this rule can be looked at. Same
      // expression the builder uses.
      canCheckOff:
        opts.mode === "MANUAL" &&
        state === "current" &&
        videos.every((v) => !v.required || v.watchedAt !== null),
    };
  });
  const total = steps.length;
  const doneCount = opts.currentIndex;
  return {
    steps,
    trail: steps.map((s) => ({
      status: s.state === "done" ? ("done" as const) : ("upcoming" as const),
      completed: s.state === "done",
    })),
    done: doneCount,
    total,
    pct: Math.round((doneCount / total) * 100),
    nextStep: steps[opts.currentIndex] ?? null,
    focusMode: true,
    requiresDrive: false,
    driveLinked: false,
    effectivePlan: "MAX",
    mode: opts.mode,
    navRules: defaultCreatorNavRules(),
    display: { celebrated: true, dismissed: false },
  };
}

const CASES: Record<string, CreatorOnboardingRoadmap> = {
  "rollout-return": {
    ...sequenceRoadmap({ mode: "MANUAL", currentIndex: 8, watched: true }),
    partnerCallBookingUrl: "https://example.com/benson-booking-fixture",
    display: { celebrated: true, dismissed: true, rolloutPending: true, rolloutVersion: "2026-09-07T07:00:00.000Z" },
  },
  "self-complete": buildCreatorOnboardingRoadmap({
    campaignCount: 0, accountCount: 0, plannedPostCount: 0, publishedPostCount: 0,
    discordJoinConfigured: false,
    partnerCallBookingUrl: "https://example.com/benson-booking-fixture",
  }, "PRO"),
  // A SYSTEM creator on step 2, video not yet watched: one open row, a check on
  // the row above, six locked rows below.
  "system-current": sequenceRoadmap({ mode: "SYSTEM", currentIndex: 1, watched: false }),
  // The same creator once the video has been reached the end of: the check on
  // the video, the action link live, everything below still locked.
  "system-locked": sequenceRoadmap({ mode: "SYSTEM", currentIndex: 1, watched: true }),
  // A MANUAL creator (an account that existed before this shipped): the same
  // sequence plus "Mark as done", disabled until the video is finished.
  "manual-current": sequenceRoadmap({ mode: "MANUAL", currentIndex: 1, watched: false }),
  // …and enabled once it is.
  "manual-ready": sequenceRoadmap({ mode: "MANUAL", currentIndex: 1, watched: true }),
  // The row AFTER a completion: the finished row closed under its check, the
  // next one open with its own video.
  "system-next": sequenceRoadmap({ mode: "SYSTEM", currentIndex: 2, watched: false }),

  /* ═══ THE DISCORD ROW OWNS ITS OWN CONNECT BUTTON (2026-09-05) ════════════
   * Owner, on a /roadmap screenshot: *"There should be a 'Connect to Discord'
   * button on the Discord step. Why is it all the way at the bottom?"*
   *
   * These two cases carry a RESOLVED `discord` gate, which the other cases do
   * not — an absent gate makes the panel render nothing, so without one there
   * is no way to look at the row's real action. The joined case is here for a
   * second reason: a truthful "member" answer needs a live call to Discord, and
   * this lane may not make one, so a hand-built gate is the only honest way to
   * SEE the connected row. What the builder does with it is pinned by
   * `lib/creator/__tests__/onboarding-roadmap-sequence.test.ts` instead. */
  "manual-discord-open": {
    ...sequenceRoadmap({ mode: "MANUAL", currentIndex: 0, watched: false }),
    discord: {
      allowed: false,
      reason: "not_linked",
      message: "Connect your Discord account so we know who you are in the server.",
      joinUrl: "https://discord.gg/ripple",
      actionLabel: "Connect Discord",
      userActionable: true,
      channels: "unknown",
      channelMessage: null,
    },
  },
  "manual-discord-connected": {
    ...sequenceRoadmap({ mode: "MANUAL", currentIndex: 0, watched: false }),
    // ⛳ THE DEEP LINK, so the joined row can be SEEN with both of its buttons.
    // Owner, 2026-09-05: the joined Discord row offers *"Reconnect Discord"*
    // beside *"Open your Discord channel"*. The real value comes from
    // `resolveCreatorDiscordChannelUrl`, which needs a `DiscordMemberProvision`
    // row and a confirmed membership — neither of which this lane may
    // manufacture, so the harness states it directly.
    discordChannelUrl: "https://discord.com/channels/111111111111111111/222222222222222222",
    discord: {
      allowed: true,
      reason: "member",
      message: "You're in the Ripple Discord.",
      joinUrl: "https://discord.gg/ripple",
      actionLabel: "Open Discord",
      userActionable: false,
      channels: "ready",
      channelMessage:
        "Your private support and editing channels are open in the server. Only you and the Ripple team can see them.",
    },
  },
  done,
  /**
   * ⛳ THE SAME FINISHED PAGE, ALREADY PUT AWAY (owner, 2026-09-06: *"You
   * should be able to dismiss it. This page should not stay there. Videos will
   * always be in settings."*).
   *
   * This is the state a creator reaches through Settings -> Setup Guide ->
   * "Watch videos" after dismissing, and it is worth a capture of its own for
   * one reason: it is where a hidden PAGE would show as an empty `<main>` (it
   * did, for four hours on 2026-09-05). The checklist must still be here, and
   * the spent button must not.
   */
  dismissed: {
    ...done,
    display: { celebrated: true, dismissed: true },
  },
};

/**
 * Visual-verification harness. Gated out of production builds like every
 * sibling under `/review/harness/*` — this route only renders under
 * `next dev`. `/review` is classified PUBLIC (lib/route-classification.ts)
 * and middleware.ts does not gate it, so this line is the only thing between
 * an anonymous production visitor and the harness. `__tests__/
 * review-harness-production-kill-switch.test.ts` asserts every harness page
 * is covered.
 */
export default async function CreatorRoadmapHomeHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string; case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  // The dense placement, which shows the CURRENT step and nothing else.
  if (params.case === "compact") {
    return (
      <OnboardingRoadmapCompactCopy
        roadmap={sequenceRoadmap({ mode: "SYSTEM", currentIndex: 1, watched: false })}
      />
    );
  }
  const picked = params.case ? CASES[params.case] : undefined;
  if (picked) return <HarnessRoadmap roadmap={picked} />;

  const state = params.state === "material" ? "material" : "complete";
  return <HarnessRoadmap roadmap={state === "material" ? withMaterial : done} />;
}
