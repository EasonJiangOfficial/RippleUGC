/**
 * THE SEQUENCED ROADMAP (owner, 2026-09-04).
 *
 * Verbatim: *"Check if the steps are sequential ... Honestly I probably want it
 * sequential. Just do that: make it so it's sequential. You can't move on to the
 * next step until you've completed the steps in order."* And: *"for v2 everyone
 * should get the onboarding roadmap page, people who are already onboarded too,
 * but those people should be able to check things off themselves instead of the
 * system checking for them."*
 *
 * The watch-to-the-end half of that ruling is gone (owner, 2026-09-16:
 * *"replace all the entire onboarding vids with just this video"*). The
 * sequence itself is not. Every assertion here is about the walk, MANUAL
 * ticks, or nav. The pre-existing behaviour they sit on top of (which steps
 * exist, what completes them, what `optional` and `skipped` mean) is pinned by
 * `onboarding-roadmap-shared.test.ts` and is deliberately not restated.
 */
import { describe, it, expect } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  isNavUnlocked,
  CREATOR_GATEABLE_ROUTES,
  type CreatorOnboardingRoadmap,
  type CreatorOnboardingSignals,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";

/** Nothing done, Discord configured so the first step is real and present. */
const BASE: CreatorOnboardingSignals = {
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  discordJoinConfigured: true,
  discordJoined: false,
};

function build(
  over: Partial<CreatorOnboardingSignals> = {},
  overrides?: Parameters<typeof buildCreatorOnboardingRoadmap>[2],
): CreatorOnboardingRoadmap {
  return buildCreatorOnboardingRoadmap({ ...BASE, ...over }, "PRO", overrides);
}

const stateOf = (r: CreatorOnboardingRoadmap) =>
  Object.fromEntries(r.steps.map((s) => [s.id, s.state]));

const step = (r: CreatorOnboardingRoadmap, id: string): CreatorOnboardingStep =>
  r.steps.find((s) => s.id === id)!;

describe("the walk: one current step, everything after it locked", () => {
  it("a brand-new creator has the FIRST step current and every later step locked", () => {
    const r = build();
    expect(stateOf(r)).toEqual({
      discord: "current",
      // ⛳ "credits" AND "finances" JOINED 2026-09-05, when the owner handed
      // over the step videos (*"you might need to make more steps on onboarding
      // for some of these"* — `credits.mp4`, `finances.mp4`), and "credits"
      // MOVED to second later that day (*"Move this step above the campaign
      // creation thing."*). This fixture is PRO, which is credit-metered, so it
      // is not complete and everything under it locks.
      credits: "locked",
      campaign: "locked",
      accounts: "locked",
      inspiration: "locked",
      editing: "locked",
      finances: "locked",
      // `publish` is optional, but it still LOCKS while required steps above it
      // are unfinished — that is the "can't watch ahead" half of the ruling
      // applied to the one step that never blocks anyone.
      publish: "locked",
    });
    expect(r.nextStep?.id).toBe("discord");
  });

  it("finishing a step moves `current` down exactly one row", () => {
    const r = build({ discordJoined: true });
    // ⛳ THE ROW BELOW `discord` IS "credits" SINCE 2026-09-05, not "campaign".
    // Owner: *"Move this step above the campaign creation thing."* The property
    // this case pins — exactly ONE row moves — is unchanged.
    expect(stateOf(r)).toEqual({
      discord: "done",
      credits: "current",
      campaign: "locked",
      accounts: "locked",
      inspiration: "locked",
      editing: "locked",
      finances: "locked",
      publish: "locked",
    });
  });

  // ⛳ MOVED TO THE NEW RULING 2026-09-06, NOT DELETED. This case used to be
  // called *"out-of-order progress does NOT unlock: a later predicate met early
  // stays locked"* and asserted `accounts: "locked"` / `publish: "locked"` on
  // exactly the signals below. The scenario is unchanged; only the expectation
  // flipped, and it flipped because the owner retired the rule it pinned.
  //
  // Owner, 2026-09-06, choosing between this rule and never re-locking finished
  // work, with this exact cost shown to them: *"A step stays done once done.
  // Cost: retires 'out-of-order progress does NOT unlock' — someone who connects
  // an account before joining Discord would see it as done rather than
  // padlocked. Three tests pin that rule deliberately; they'd move to the new
  // ruling."* They took it, and this is one of the three.
  //
  // ⚠️ WHY THE TWO COULD NOT BOTH BE KEPT. `buildCreatorOnboardingRoadmap` is
  // pure and has no history, so "finished before the plan changed" and
  // "finished out of order" are the SAME SHAPE: a `completed` step sitting
  // below an unfinished one. Any rule that stops re-locking the first
  // necessarily stops locking the second. The case that forced the choice is in
  // `__tests__/qa/onboarding/onb-03-upgrade-retracts-finished-steps.test.ts`: a
  // LITE creator at 100% who PAID to upgrade to PRO was measured at pct=14 with
  // four genuinely-finished steps padlocked. Telling a paying creator to
  // "Finish the steps above first" on work they had already done outranked
  // showing a padlock to someone who did step four before step one.
  it("a later predicate met early now reads DONE — a step stays done once done", () => {
    // The creator has connected an account and published — but has not joined
    // Discord or made a deal.
    const r = build({ accountCount: 3, publishedPostCount: 9 });
    // The step they are actually ON is unchanged, and so is the ORDER: `discord`
    // is still current and still what `nextStep` names, so the roadmap still
    // tells them to join Discord first.
    expect(step(r, "discord").state).toBe("current");
    expect(r.nextStep?.id).toBe("discord");
    // ⚠️ `completed` is STILL TRUE, and was true under the old rule too. The
    // live predicate was never what changed — only whether the walk was allowed
    // to overrule it.
    expect(step(r, "accounts").completed).toBe(true);
    // WAS "locked". Work the creator has genuinely done reads as done.
    expect(step(r, "accounts").state).toBe("done");
    expect(step(r, "publish").state).toBe("done");
    // ⛔ AND THE STEP THEY HAVE NOT DONE IS STILL LOCKED — the sequence is not
    // gone, it just no longer overrules a finished step. `campaign` sits below
    // the unfinished `discord` and has no live progress, so it stays shut.
    expect(step(r, "campaign").state).toBe("locked");
  });

  it("a SKIPPED step never holds anyone up", () => {
    // LITE has no `editing` step at all. The step after it must still open.
    const r = buildCreatorOnboardingRoadmap(
      { ...BASE, discordJoined: true, campaignCount: 1, accountCount: 1, inspirationVisited: true },
      "LITE",
    );
    expect(step(r, "editing").skipped).toBe(true);
    expect(step(r, "editing").state).toBe("done");
    // ⛳ "credits" IS NOT SKIPPED ANY MORE, AND IT STILL DOES NOT HOLD LITE UP
    // — which is the point worth pinning. It was skipped for a few hours on
    // 2026-09-05 (LITE is outside the credit system, owner spec Q8), then the
    // owner renamed it *"How boosted versus normal UGC deals and credits
    // work"* and gave it a plan-neutral lesson, so it applies to LITE too. On
    // an unmetered plan it COMPLETES rather than being hidden: the step is
    // there, the video is watchable, and nobody is stranded on it.
    expect(step(r, "credits").skipped).toBe(false);
    expect(step(r, "credits").completed).toBe(true);
    expect(step(r, "credits").state).toBe("done");
    // "finances" applies to every plan, so on LITE it is the step that opens.
    expect(step(r, "finances").state).toBe("current");
    expect(step(r, "publish").state).toBe("locked");
    const paid = buildCreatorOnboardingRoadmap(
      {
        ...BASE,
        discordJoined: true,
        campaignCount: 1,
        accountCount: 1,
        inspirationVisited: true,
        financesVisited: true,
      },
      "LITE",
    );
    expect(step(paid, "publish").state).toBe("current");
  });

  it("an OPTIONAL step is current without blocking the steps after it", () => {
    // A Discord outage makes step ONE optional. Everything below it must still
    // sequence normally — the outage valve exists so nobody is walled.
    const r = build({ discordIndeterminate: true });
    expect(step(r, "discord").optional).toBe(true);
    expect(step(r, "discord").state).toBe("current");
    // ⛳ "credits", NOT "campaign" — the row directly under `discord` since
    // 2026-09-05. The property is the same: the step AFTER the optional one
    // opens anyway.
    expect(step(r, "credits").state).toBe("current");
    expect(step(r, "campaign").state).toBe("locked");
    expect(step(r, "accounts").state).toBe("locked");
    // …and it is still not anybody's `nextStep`.
    expect(r.nextStep?.id).toBe("credits");
  });

  it("`publish` becomes current — never blocking — once every required step is done", () => {
    const r = build({
      discordJoined: true,
      campaignCount: 1,
      accountCount: 1,
      inspirationVisited: true,
      editingVisited: true,
      // ⛳ ADDED 2026-09-05 with the two steps the owner's videos needed. This
      // fixture means "every REQUIRED step is done", so it has to satisfy them
      // or `publish` stays locked behind them and the case stops being about
      // publish.
      creditsVisited: true,
      financesVisited: true,
    });
    expect(step(r, "publish").state).toBe("current");
    expect(step(r, "publish").optional).toBe(true);
    // Optional is excluded from the count, so this creator is already at 100%.
    expect(r.pct).toBe(100);
    expect(r.nextStep).toBeNull();
  });
});

it("keeps account connection directly after campaign without a separate booking step", () => {
  const r = build({ partnerCallBookingUrl: "https://cal.example/benson" });
  const ids = r.steps.filter((candidate) => !candidate.skipped).map((candidate) => candidate.id);
  expect(ids).not.toContain("partner-call");
  expect(ids.indexOf("accounts")).toBe(ids.indexOf("campaign") + 1);
  expect(r.partnerCallBookingUrl).toBe("https://cal.example/benson");
});

// Owner, 2026-09-30: *"specify in the book call with benson step that it's
// only for max and pro users"*. The builder drops the URL on every other plan,
// so the "Book a call with Benson" link never renders for them.
it.each(["PRO", "MAX", "ADMIN"] as const)("keeps the Benson booking link on %s", (plan) => {
  const r = buildCreatorOnboardingRoadmap(
    { ...BASE, partnerCallBookingUrl: "https://cal.example/benson" },
    plan,
  );
  expect(r.partnerCallBookingUrl).toBe("https://cal.example/benson");
});

it.each(["LITE", "FREE"] as const)("drops the Benson booking link on %s", (plan) => {
  const r = buildCreatorOnboardingRoadmap(
    { ...BASE, partnerCallBookingUrl: "https://cal.example/benson" },
    plan,
  );
  expect(r.partnerCallBookingUrl).toBeNull();
  // The accounts step itself is unchanged: only the call link is plan-gated.
  expect(step(r, "accounts").skipped).toBe(false);
});

/**
 * ⛳ THE `credits` STEP STOPPED BEING PLAN-SKIPPED ON 2026-09-05.
 *
 * It used to carry `skipped: !isCreditMeteredPlan(plan)` — LITE is not
 * credit-metered, so a LITE creator never saw the step. The step is now
 * plan-neutral; only its COMPLETION predicate is plan-keyed. The lessons that
 * used to finish it for LITE are gone (owner, 2026-09-16).
 */
describe("`credits` applies on every plan; only its predicate is metered", () => {
  it("a LITE creator SEES the step and it completes without a /credits visit", () => {
    const lite = buildCreatorOnboardingRoadmap({ ...BASE, discordJoined: true }, "LITE");
    const s = lite.steps.find((x) => x.id === "credits")!;
    expect(s.skipped).toBe(false);
    expect(s.completed).toBe(true);
    expect(s.state).toBe("done");
    expect(lite.nextStep?.id).toBe("campaign");
  });

  it("a MAX creator still has to visit /credits", () => {
    const max = buildCreatorOnboardingRoadmap({ ...BASE, discordJoined: true }, "MAX");
    const s = max.steps.find((x) => x.id === "credits")!;
    expect(s.skipped).toBe(false);
    expect(s.completed).toBe(false);
    expect(s.state).toBe("current");

    const visited = buildCreatorOnboardingRoadmap(
      { ...BASE, discordJoined: true, creditsVisited: true },
      "MAX",
    );
    expect(visited.steps.find((x) => x.id === "credits")!.state).toBe("done");
  });
});

describe("MANUAL mode: the creator ticks their own steps", () => {
  const manual = { roadmapMode: "MANUAL" as const };

  /**
   * ⛳ MOVED BACK 2026-09-05, and the assertion it replaces is the ruling.
   *
   * For four hours this file said *"a live predicate DOES complete a video-less
   * step"*: a MANUAL creator whose Discord channels were already open had the
   * join row ticked FOR them. Owner, same day, looking at the Max account:
   * *"dont mark it as done on the max account I need to reconnect to the
   * discord."* A step the system reads as finished is exactly the step a
   * creator may still have work to do on — a Discord link that is technically
   * live but needs reconnecting is the case that proved it.
   *
   * So MANUAL mode has NO exception: every step waits for the creator's tick,
   * whatever the live predicate says.
   */
  it("a live predicate does NOT complete a video-less step — MANUAL waits for the tick", () => {
    const r = build({ ...manual, discordJoined: true });
    // The predicate is true and visible…
    expect(step(r, "discord").completed).toBe(true);
    // …and the row is still open, with the button on it.
    expect(step(r, "discord").state).toBe("current");
    expect(step(r, "discord").canCheckOff).toBe(true);
    // Nothing below it opens until they tick.
    expect(step(r, "campaign").state).toBe("locked");
    expect(r.nextStep?.id).toBe("discord");
  });

  it("a step the system CANNOT see waits for the tick as well — one rule, not two", () => {
    // `campaign` has no deal behind it, so its live predicate is false. It is
    // reached the only way any MANUAL step is reached: the row above was ticked.
    // ⛳ TWO ticks, not one, since 2026-09-05: "credits" sits between them and
    // in MANUAL mode it waits for its own tick like every other row.
    const ticked = { manualCompletedAt: new Date("2026-09-05T12:00:00.000Z") };
    const r = build({
      ...manual,
      discordJoined: true,
      stepProgress: { discord: ticked, credits: ticked },
    });
    expect(step(r, "campaign").completed).toBe(false);
    expect(step(r, "campaign").state).toBe("current");
    expect(step(r, "campaign").canCheckOff).toBe(true);
  });

  it("an INDETERMINATE predicate never completes anything — `completed` is false when we could not check", () => {
    // The Discord outage valve: the membership call gave no answer, so
    // `discordJoined` is not true and the exception above cannot fire.
    const r = build({ ...manual, discordIndeterminate: true });
    expect(step(r, "discord").completed).toBe(false);
    expect(step(r, "discord").state).toBe("current");
  });

  it("their own tick does", () => {
    const r = build({
      ...manual,
      stepProgress: { discord: { manualCompletedAt: new Date("2026-09-04T12:00:00.000Z") } },
    });
    expect(step(r, "discord").state).toBe("done");
    // ⛳ "credits" is the row under `discord` since 2026-09-05, and a MANUAL
    // creator ticks it themselves like any other.
    expect(step(r, "credits").state).toBe("current");
    expect(step(r, "credits").canCheckOff).toBe(true);
  });

  it("later steps can be marked complete without earlier tasks", () => {
    const r = build(manual);
    expect(step(r, "campaign").canCheckOff).toBe(true);
    expect(step(r, "accounts").canCheckOff).toBe(true);
  });

  it("SYSTEM creators can check off every unfinished applicable step", () => {
    const r = build({ discordJoined: true });
    expect(r.steps.filter((s) => !s.skipped && s.state !== "done").every((s) => s.canCheckOff)).toBe(true);
  });

  it("`publish` is tickable by hand once the required steps are ticked", () => {
    const done = { manualCompletedAt: new Date("2026-09-04T12:00:00.000Z") };
    const r = build({
      ...manual,
      stepProgress: {
        discord: done,
        campaign: done,
        accounts: done,
        inspiration: done,
        editing: done,
        // ⛳ ADDED 2026-09-05: in MANUAL mode a step is done when the creator
        // ticks it, so the two new steps need ticks here for the same reason
        // every other row above does.
        credits: done,
        finances: done,
      },
    });
    expect(step(r, "publish").state).toBe("current");
    expect(step(r, "publish").canCheckOff).toBe(true);
  });
});

describe("MANUAL creators are never walled", () => {
  it("the effective nav table is EMPTY, so every gateable route reads unlocked", () => {
    const r = build({ roadmapMode: "MANUAL" });
    expect(r.mode).toBe("MANUAL");
    expect(r.navRules).toEqual({});
    for (const route of CREATOR_GATEABLE_ROUTES) {
      expect(
        isNavUnlocked(route.href, r.steps, r.navRules),
        `${route.href} must be open to a MANUAL creator`,
      ).toBe(true);
    }
  });

  it("a SYSTEM creator's table is unchanged — this loosens nobody else", () => {
    const r = build();
    expect(r.mode).toBe("SYSTEM");
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, r.steps, r.navRules)).toBe(false);
  });

  it("they are never bounced into onboarding, however unfinished the roadmap is", () => {
    const r = build({ roadmapMode: "MANUAL" });
    expect(r.nextStep).not.toBeNull();
    expect(creatorOnboardingBounce("/dashboard", r)).toBeNull();
    expect(creatorOnboardingBounce("/finances", r)).toBeNull();
  });

  it("a SYSTEM creator with the same unfinished roadmap still IS bounced", () => {
    const r = build();
    expect(creatorOnboardingBounce("/dashboard", r)).toBe("/roadmap");
  });

  it("absent mode reads as SYSTEM — a fixture cannot hand out an unlocked product", () => {
    const r = build();
    expect(creatorOnboardingBounce("/dashboard", { nextStep: r.nextStep })).toBe("/roadmap");
  });
});


describe("persisted self-completion", () => {
  it("restores every checked step without task activity", () => {
    const initial = build();
    const stepProgress = Object.fromEntries(
      initial.steps.filter((s) => !s.skipped).map((s) => [s.id, { manualCompletedAt: new Date("2026-09-07T07:00:00Z") }]),
    );
    const stored = JSON.parse(JSON.stringify(stepProgress));
    const restored = build({ stepProgress: stored });
    expect(restored.steps.filter((s) => !s.skipped).every((s) => s.state === "done")).toBe(true);
    expect(restored.done).toBe(restored.total);
    expect(restored.focusMode).toBe(false);
    expect(BASE.accountCount).toBe(0);
    expect(BASE.publishedPostCount).toBe(0);
  });
});
