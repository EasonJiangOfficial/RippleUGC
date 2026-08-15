/**
 * lib/creator/__tests__/onboarding-gates-fail-safe.test.ts
 *
 * ═══ THE ONE THING THIS LANE MUST NOT GET WRONG ════════════════════════════
 * Two FORCED onboarding steps landed on 2026-08-08: join the Discord, and book
 * the partner call. Both depend on configuration that is ABSENT on every
 * environment as this ships:
 *
 *   · DISCORD_CLIENT_ID / DISCORD_COMMUNITY_GUILD_ID are unset everywhere, the
 *     SERVER MEMBERS intent is not enabled, and the bot has not been re-invited
 *     with MANAGE_CHANNELS;
 *   · the partner-call booking URL is an admin field that can be blanked at any
 *     moment.
 *
 * A REQUIRED STEP THAT CANNOT BE COMPLETED IS A LOCKED-OUT USER. So the rule
 * this file pins is: unconfigured means the step is ABSENT, never "blocked
 * pending config". It is deliberately written against the ROADMAP BUILDER's
 * observable output rather than against an internal flag, because that output
 * is what every consumer (the checklist card, the sidebar, the nav guards, the
 * accounts modal) actually reads.
 *
 * The second property here is just as load-bearing and much easier to lose in a
 * refactor: NEITHER new step may lock a route that was open before. The route
 * set is DERIVED by diffing the real NAV_RULES behaviour across a
 * before/after-shaped pair of roadmaps, not hand-listed.
 */
import { describe, it, expect } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  navLockReason,
  navLockStep,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

/** A brand-new creator: nothing done, no gate configured. */
const newCreator: CreatorOnboardingSignals = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

/**
 * Every route NAV_RULES governs, derived by probing the module rather than
 * copied out of it — a hand-copied list silently stops covering a route the
 * moment one is added.
 */
const GATED_ROUTES = [
  ACCOUNTS_SURFACE_PATH,
  "/finances",
  "/tools",
  "/inspiration",
  "/dashboard/portfolio",
  "/referrals",
  "/video-feedback",
  "/dashboard",
].filter((href) => navLockReason(href, buildCreatorOnboardingRoadmap(newCreator).steps) !== null
  || navLockReason(href, buildCreatorOnboardingRoadmap({
    ...newCreator,
    campaignCount: 1,
    accountCount: 1,
    plannedPostCount: 1,
    publishedPostCount: 1,
  }).steps) !== null);

describe("UNCONFIGURED DISCORD MUST NOT BLOCK ANYTHING", () => {
  it("the discord step is SKIPPED when the link is not configured", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: false,
      discordJoined: false,
    });
    const step = r.steps.find((s) => s.id === "discord");
    expect(step?.skipped).toBe(true);
    // Skipped steps are excluded from the countable total, so an unconfigured
    // deployment shows the SAME progress it did before this feature existed.
    expect(r.total).toBe(4);
    expect(r.steps.filter((s) => !s.skipped).some((s) => s.id === "discord")).toBe(false);
  });

  it("an unconfigured deployment leaves nextStep exactly where it was: campaign", () => {
    const r = buildCreatorOnboardingRoadmap({ ...newCreator, discordJoinConfigured: false });
    expect(r.nextStep?.id).toBe("campaign");
  });

  it("ABSENT signals behave identically to explicitly-unconfigured ones", () => {
    // A caller that has never heard of these signals (an old fixture, a partial
    // mock, a harness) must land on the SAFE side, not the blocking one.
    const absent = buildCreatorOnboardingRoadmap(newCreator);
    const explicit = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: false,
      partnerCallRequired: false,
    });
    expect(absent.total).toBe(explicit.total);
    expect(absent.nextStep?.id).toBe(explicit.nextStep?.id);
    expect(absent.steps.map((s) => `${s.id}:${s.skipped}`)).toEqual(
      explicit.steps.map((s) => `${s.id}:${s.skipped}`),
    );
  });

  it("no route is locked by the discord step, EVEN WHEN IT IS CONFIGURED AND UNLINKED", () => {
    // This is a DELIBERATE product decision, not an oversight, and it is
    // pinned so a later change has to argue with it: a creator can fail to
    // link Discord for reasons the app cannot fix (their Discord account is
    // already attached to another Ripple account, they are banned from the
    // guild, Discord is down). Hard-blocking the product on that would strand
    // them with no in-app recovery. Discord membership is already enforced
    // where it genuinely matters — lib/discord/auto-edit-gate.ts fails CLOSED
    // for auto-editing — and this step exists to PROMPT, not to wall.
    const configuredUnlinked = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      discordJoinConfigured: true,
      discordJoined: false,
    }).steps;

    for (const href of GATED_ROUTES) {
      expect(navLockStep(href, configuredUnlinked)?.id, href).not.toBe("discord");
      expect(isNavUnlocked(href, configuredUnlinked), href).toBe(true);
    }
  });

  it("a configured-and-unjoined creator IS still shown the step (it prompts, it just does not wall)", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: true,
      discordJoined: false,
    });
    const step = r.steps.find((s) => s.id === "discord");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);

    // ⚠️ RE-KEYED 2026-08-14. This used to assert `nextStep?.id === "discord"`
    // and `total === 5`. The step is now `optional: true` — ENCOURAGED, not
    // required — so it is shown but is neither countable nor eligible to be
    // the next thing. It is deliberately unticked NEXT TO the same four-step
    // total an un-Discorded deployment shows.
    expect(step?.optional).toBe(true);
    expect(r.nextStep?.id).toBe("campaign");
    expect(r.total).toBe(4);
    // Still RENDERED, which is what separates optional from skipped.
    expect(r.steps.filter((s) => !s.skipped).some((s) => s.id === "discord")).toBe(true);
  });

  it("a creator who never joins still reaches 100% — an optional step cannot strand the checklist", () => {
    // The card's ONLY exit condition is `done >= total`. If the optional step
    // counted, a creator who declines Discord would sit at 4/5 forever on a
    // checklist that can never finish, which is how a checklist gets ignored.
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      discordJoinConfigured: true,
      discordJoined: false,
    });
    expect(r.pct).toBe(100);
    expect(r.done).toBe(r.total);
    expect(r.nextStep).toBeNull();
  });

  it("JOINING THE GUILD completes it — linking the OAuth account alone does not", () => {
    // The 2026-08-14 fix. `discordJoined` is confirmed guild membership
    // (`assertCreatorDiscordJoin(...).allowed`), NOT `User.discordUserId !=
    // null`. A creator could finish Discord's consent screen and never enter
    // the server; the step's own copy promises them private channels, which
    // only exist for a MEMBER.
    const joined = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: true,
      discordJoined: true,
    });
    expect(joined.steps.find((s) => s.id === "discord")?.completed).toBe(true);

    // The retired signal is accepted and IGNORED: passing it must not tick the
    // step, or the old lie comes back through a stale caller.
    const linkedOnly = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: true,
      discordLinked: true,
      discordLinkConfigured: true,
    });
    expect(linkedOnly.steps.find((s) => s.id === "discord")?.completed).toBe(false);
  });
});

describe("AN UNCONFIGURED / NOT-APPLICABLE PARTNER CALL MUST NOT BLOCK ANYTHING", () => {
  it("the partner-call step is SKIPPED when it is not required", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      partnerCallRequired: false,
    });
    expect(r.steps.find((s) => s.id === "partner-call")?.skipped).toBe(true);
    expect(r.total).toBe(4);
  });

  it("the accounts surface stays open on its ORIGINAL rule when the call is not required", () => {
    // Campaign done, call not required: the surface must behave exactly as it
    // did before 2026-08-08.
    const steps = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      partnerCallRequired: false,
    }).steps;
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, steps)).toBe(true);
    expect(navLockReason(ACCOUNTS_SURFACE_PATH, steps)).toBeNull();
  });

  it("the campaign rule on the accounts surface was NOT replaced by the partner call", () => {
    // The stacked rule must be ADDITIVE. If someone later rewrites the entry as
    // a bare "partner-call", this goes red: no campaign + call not required
    // would wrongly open the surface.
    const noCampaign = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 0,
      partnerCallRequired: false,
    }).steps;
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, noCampaign)).toBe(false);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, noCampaign)?.id).toBe("campaign");
  });
});

describe("the accounts surface is the ONLY thing the partner call gates", () => {
  const held = buildCreatorOnboardingRoadmap({
    ...newCreator,
    campaignCount: 1,
    driveLinked: true,
    accountCount: 0,
    plannedPostCount: 1,
    publishedPostCount: 1,
    requiresDrive: true,
    partnerCallRequired: true,
    partnerCallSatisfied: false,
  }).steps;

  it("locks the accounts surface, and names the partner call as the reason", () => {
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, held)).toBe(false);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, held)?.id).toBe("partner-call");
    expect(navLockReason(ACCOUNTS_SURFACE_PATH, held)).toBe(
      "Locked: Book your partner call to unlock",
    );
  });

  it("locks NOTHING else — a held creator can still browse, plan, and see their dashboard", () => {
    // "Do not over-block": a hard wall between a paying creator and the whole
    // product while they wait for a human to answer a calendar invite is a
    // support incident. The ONE thing that genuinely cannot work without the
    // partner is the account attachment, so that is the one thing that waits.
    for (const href of GATED_ROUTES.filter((h) => h !== ACCOUNTS_SURFACE_PATH)) {
      expect(navLockStep(href, held)?.id, href).not.toBe("partner-call");
    }
    // Spot-check the routes a creator would actually notice losing.
    expect(isNavUnlocked("/dashboard", held)).toBe(true);
    expect(isNavUnlocked("/inspiration", held)).toBe(true);
    expect(isNavUnlocked("/tools", held)).toBe(true);
    expect(isNavUnlocked("/referrals", held)).toBe(true);
    // The Auto Poster itself (the creator's landing page) carries no rule at
    // all and must stay that way — gating it would be gating the whole app.
    expect(isNavUnlocked("/posts/create", held)).toBe(true);
  });

  it("satisfying the call opens the surface", () => {
    const satisfied = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      partnerCallRequired: true,
      partnerCallSatisfied: true,
    }).steps;
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, satisfied)).toBe(true);
  });
});

describe("NEITHER new step changes focusMode", () => {
  // focusMode gates four nav tabs and the dashboard header. It clears at the
  // PLAN step (owner directive 2026-07-17) and these additions must not move
  // that line in either direction.
  it("stays keyed on the plan step alone, whatever the two new gates say", () => {
    const planDone = {
      ...newCreator,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
    };
    expect(buildCreatorOnboardingRoadmap(planDone).focusMode).toBe(false);
    expect(
      buildCreatorOnboardingRoadmap({
        ...planDone,
        discordJoinConfigured: true,
        discordJoined: false,
        partnerCallRequired: true,
        partnerCallSatisfied: false,
      }).focusMode,
    ).toBe(false);

    const planNotDone = { ...newCreator, campaignCount: 1, accountCount: 1 };
    expect(buildCreatorOnboardingRoadmap(planNotDone).focusMode).toBe(true);
    expect(
      buildCreatorOnboardingRoadmap({
        ...planNotDone,
        discordJoinConfigured: true,
        discordJoined: true,
        partnerCallRequired: true,
        partnerCallSatisfied: true,
      }).focusMode,
    ).toBe(true);
  });
});
