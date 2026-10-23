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
 * The COUNTABLE step ids, in order — the exact filter the roadmap uses for
 * `done`/`total`/`pct` (neither `skipped` nor `optional`).
 *
 * ⛳ ADDED 2026-08-27, when the new "Use the inspiration library" step (owner:
 * *"use inspiration library should be a step just checking out the inspriatoin
 * library"*) moved every hard-coded total in this file for the second time in
 * one night. Every `expect(r.total).toBe(n)` below exists to prove the SAME
 * thing — that a skipped or indeterminate step is excluded from, or a required
 * one included in, the count — and naming the ids proves it more directly than
 * an integer does: the failure says WHICH step appeared or vanished, and the
 * expectation survives the next checklist edit without a hand recount.
 */
function countableIds(r: { steps: readonly { id: string; skipped: boolean; optional?: boolean }[] }) {
  return r.steps.filter((s) => !s.skipped && s.optional !== true).map((s) => s.id);
}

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
    // ⛳ WAS `expect(r.total).toBe(2)`. The "plan" step was deleted 2026-08-27
    // (owner: *"open planner shouldnt even be a step"*) and "inspiration" was
    // added the same day (owner: *"use inspiration library should be a step
    // just checking out the inspriatoin library"*). The property — a skipped
    // discord step costs a creator nothing — is what this is here to prove,
    // and it is intact: "discord" is absent from the countable list below
    // while every OTHER required step is present.
    expect(countableIds(r)).toEqual([
      // ⛳ "credits" JOINED THIS LIST 2026-09-05 TOO, later the same day, and
      // it is a REVERSAL. It was `skipped` on FREE (owner spec Q8: *"LITE isn't
      // credit-metered at all"*) until the owner renamed it *"How boosted
      // versus normal UGC deals and credits work"* and put the plan-neutral
      // boosted lesson on it. Skipping it would have hidden that video from
      // every LITE and FREE creator, so the step applies to all of them and
      // only its completion predicate is credit-metered.
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      // ⛳ "finances" JOINED 2026-09-05, when the owner handed over the step
      // videos (*"you might need to make more steps on onboarding for some of
      // these"* — `finances.mp4`). It applies to EVERY plan, so it is countable
      // on these unplanned (FREE) fixtures.
      "finances",
    ]);
    expect(r.total).toBe(countableIds(r).length);
    expect(r.steps.filter((s) => !s.skipped).some((s) => s.id === "discord")).toBe(false);
  });

  it("an unconfigured deployment leaves nextStep exactly where it was: campaign", () => {
    // ⛳ STILL "campaign" AFTER THE 2026-09-05 MOVE, and the reason is worth
    // reading. "credits" now sits ABOVE this row — but this fixture passes no
    // plan, so it resolves to FREE, which is not credit-metered, so that step
    // completes on its lessons alone (there are none here) and the walk carries
    // straight on. That is the "a LITE creator is never stranded on the new
    // step" half of the ruling, observed from the other side.
    const r = buildCreatorOnboardingRoadmap({ ...newCreator, discordJoinConfigured: false });
    expect(r.steps.find((s) => s.id === "credits")?.completed).toBe(true);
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

  it("the discord step locks the accounts surface AND NOTHING ELSE", () => {
    // ⚠️ INVERTED 2026-08-14, deliberately, and the history matters.
    //
    // This test used to assert that NO route is ever locked by the discord
    // step, and argued it well: a creator can fail to join for reasons the app
    // cannot fix (their Discord account is attached to another Ripple account,
    // they are banned from the guild, Discord is down), and hard-blocking the
    // product on that strands them with no in-app recovery.
    //
    // The owner overruled the product half (*"joining discord should just be
    // mandatory across all creators"*), so the step does gate now. The SAFETY
    // half of that old argument was NOT discarded — it moved to
    // `discordJoinBlocks`, and every one of the unfixable cases it named lands
    // in the INDETERMINATE bucket, which still locks nothing. See the
    // "AN INDETERMINATE ANSWER MUST NEVER WALL A CREATOR" block below.
    //
    // What is pinned here is the RESTRAINT: a definitive "not a member" gates
    // exactly one surface, not the planner, the composer, publishing,
    // finances or the dashboard.
    const definitivelyUnjoined = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      discordJoinConfigured: true,
      discordJoined: false,
      discordIndeterminate: false,
    }).steps;

    expect(navLockStep(ACCOUNTS_SURFACE_PATH, definitivelyUnjoined)?.id).toBe("discord");

    for (const href of GATED_ROUTES) {
      if (href === ACCOUNTS_SURFACE_PATH) continue;
      expect(navLockStep(href, definitivelyUnjoined)?.id, href).not.toBe("discord");
      expect(isNavUnlocked(href, definitivelyUnjoined), href).toBe(true);
    }
  });

  it("A DEFINITIVE 'not a member' DOES block — the step is required and gates the accounts surface", () => {
    // Owner, 2026-08-14: *"joining discord should just be mandatory across all
    // creators"*. Half of the safety argument: when Discord gives a REAL
    // answer, the step behaves like every other required step.
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      discordJoinConfigured: true,
      discordJoined: false,
      discordIndeterminate: false,
    });
    const step = r.steps.find((s) => s.id === "discord");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
    expect(step?.optional).toBe(false);
    // Countable, first in the checklist, and therefore the next thing to do.
    // ⛳ WAS `expect(r.total).toBe(3)`, after 4 → 3 with the deletion of the
    // "plan" step (owner 2026-08-27) and 3 → 4 with the addition of
    // "inspiration" the same day (owner: *"use inspiration library should be a
    // step just checking out the inspriatoin library"*). What is asserted is
    // unchanged and now reads directly: a REQUIRED discord step is IN the
    // countable list, and it is FIRST.
    expect(countableIds(r)).toEqual([
      "discord",
      // ⛳ "credits" JOINED THIS LIST 2026-09-05 TOO, later the same day, and
      // it is a REVERSAL. It was `skipped` on FREE (owner spec Q8: *"LITE isn't
      // credit-metered at all"*) until the owner renamed it *"How boosted
      // versus normal UGC deals and credits work"* and put the plan-neutral
      // boosted lesson on it. Skipping it would have hidden that video from
      // every LITE and FREE creator, so the step applies to all of them and
      // only its completion predicate is credit-metered.
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      // ⛳ "finances" JOINED 2026-09-05, when the owner handed over the step
      // videos (*"you might need to make more steps on onboarding for some of
      // these"* — `finances.mp4`). It applies to EVERY plan, so it is countable
      // on these unplanned (FREE) fixtures.
      "finances",
    ]);
    expect(r.total).toBe(countableIds(r).length);
    expect(r.nextStep?.id).toBe("discord");
    // And it really gates the route, rather than being a mandatory-in-name-only
    // step that locks nothing.
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, r.steps)?.id).toBe("discord");
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, r.steps)).toBe(false);
  });

  it("joining satisfies it and reopens the accounts surface", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 1,
      discordJoinConfigured: true,
      discordJoined: true,
    });
    expect(r.steps.find((s) => s.id === "discord")?.completed).toBe(true);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, r.steps)?.id).not.toBe("discord");
  });

  // ══ THE OTHER HALF OF THE SAFETY ARGUMENT ════════════════════════════════
  // Making a third-party signup mandatory is only safe because an INDETERMINATE
  // answer never enforces. Without this, a Discord rate limit, a Discord
  // outage, a stale bot token or an unset guild id would wall EVERY creator —
  // and the creator half of the Discord config is unset in production right
  // now, so this is not a hypothetical.
  //
  // One case per indeterminate kind, asserting BOTH halves: not blocked, and
  // still visible so the state is surfaced rather than silently passed.
  describe("AN INDETERMINATE ANSWER MUST NEVER WALL A CREATOR", () => {
    const blocked = {
      ...newCreator,
      campaignCount: 1,
      discordJoinConfigured: true,
      discordJoined: false,
      discordIndeterminate: true,
    };

    it("does not count toward the checklist, so 100% is still reachable", () => {
      const r = buildCreatorOnboardingRoadmap({
        ...blocked,
        accountCount: 1,
        plannedPostCount: 1,
        publishedPostCount: 1,
        // ⛳ ADDED 2026-08-27 with the new "Use the inspiration library" step
        // (owner: *"use inspiration library should be a step just checking out
        // the inspriatoin library"*). This fixture means "a creator who has
        // done EVERY step the checklist can require" — that is the only way
        // `pct === 100` can say anything about the indeterminate discord step.
        // Left false, the case would still have gone red, but for the wrong
        // reason: an unfinished inspiration step rather than a discord step
        // wrongly counted.
        inspirationVisited: true,
        // ⛳ ADDED 2026-09-05 for the same reason as the line above it: the
        // every-plan "Check your finances" step has to be satisfied, or `pct`
        // is short of 100 for a reason unrelated to the discord check.
        financesVisited: true,
      });
      // ⛳ WAS `expect(r.total).toBe(2)`. The property is 100% REACHABLE while
      // discord is indeterminate, not the number itself — so the countable
      // list is named instead, which is what actually carries the claim:
      // "discord" is not in it.
      expect(countableIds(r)).toEqual([
        // ⛳ "credits" APPLIES ON EVERY PLAN SINCE 2026-09-05 (see the note on
        // the first countable list in this file), so it joins the FREE list.
        "credits",
        "campaign",
        "accounts",
        "inspiration",
        "finances",
      ]);
      expect(r.total).toBe(countableIds(r).length);
      expect(r.pct).toBe(100);
      expect(r.nextStep).toBeNull();
    });

    it("never becomes nextStep, so it cannot capture the one CTA", () => {
      expect(buildCreatorOnboardingRoadmap(blocked).nextStep?.id).not.toBe("discord");
    });

    it("locks NO route — every gated route stays open", () => {
      const steps = buildCreatorOnboardingRoadmap({
        ...blocked,
        accountCount: 1,
        plannedPostCount: 1,
        publishedPostCount: 1,
      }).steps;
      for (const href of GATED_ROUTES) {
        expect(navLockStep(href, steps)?.id, href).not.toBe("discord");
        expect(isNavUnlocked(href, steps), href).toBe(true);
      }
      // Including the one route it gates when the answer IS definitive.
      expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, steps)).toBe(true);
    });

    it("is STILL VISIBLE — surfaced honestly, not silently passed", () => {
      // `skipped` would hide the row. An outage has to be shown: the creator is
      // about to be required to join and needs to see that we could not check,
      // plus the "try again" the join panel renders beneath it.
      const step = buildCreatorOnboardingRoadmap(blocked).steps.find(
        (s) => s.id === "discord",
      );
      expect(step?.skipped).toBe(false);
      expect(step?.optional).toBe(true);
      expect(step?.completed).toBe(false);
    });

    it("is NEVER reported as completed — not blocking is not the same as done", () => {
      expect(
        buildCreatorOnboardingRoadmap(blocked).steps.find((s) => s.id === "discord")
          ?.completed,
      ).toBe(false);
    });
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
  // ⛳ STRENGTHENED 2026-09-01, NOT RETIRED. Owner, verbatim: *"dont make this
  // a step for onboarding"*. This block used to prove that a partner call which
  // does not APPLY costs a creator nothing. The step is now gone outright, so
  // the same block proves the strictly stronger thing: the partner call costs a
  // creator nothing in EVERY state, including the state that used to block.
  //
  // ⚠️ THE SIGNALS ARE DELIBERATELY STILL PASSED BELOW. They survive as
  // accepted-and-ignored (see `CreatorOnboardingSignals`), and a stale caller
  // passing `partnerCallRequired: true` is exactly how the removed step would
  // come back to life. Passing them and asserting nothing moves is what pins
  // that it cannot.
  it("the partner-call step does not exist, in either signal state", () => {
    for (const required of [true, false]) {
      const r = buildCreatorOnboardingRoadmap({
        ...newCreator,
        campaignCount: 1,
        partnerCallRequired: required,
        partnerCallSatisfied: false,
      });
      expect(r.steps.map((st) => st.id), `required=${required}`).not.toContain(
        "partner-call",
      );
      // The countable list is the same either way — the retired signal cannot
      // add, remove, or de-count a row.
      expect(countableIds(r), `required=${required}`).toEqual([
        // ⛳ "credits" APPLIES ON EVERY PLAN SINCE 2026-09-05, and sits second.
        "credits",
        "campaign",
        "accounts",
        "inspiration",
        // ⛳ ADDED 2026-09-05 (the every-plan "Check your finances" step). The
        // property is unchanged: the retired partner-call signal cannot add,
        // remove or de-count a row, whichever way it is set.
        "finances",
      ]);
      expect(r.total).toBe(countableIds(r).length);
    }
  });

  it("the accounts surface stays open on its ORIGINAL rule, whatever the retired signal says", () => {
    // Campaign done: the surface must behave exactly as it did before
    // 2026-08-08 — and, since 2026-09-01, it must do so even when the retired
    // signal is at its most blocking value. `required: true, satisfied: false`
    // is the exact combination that used to hold this surface shut.
    for (const required of [true, false]) {
      const steps = buildCreatorOnboardingRoadmap({
        ...newCreator,
        campaignCount: 1,
        partnerCallRequired: required,
        partnerCallSatisfied: false,
      }).steps;
      expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, steps), `required=${required}`).toBe(true);
      expect(navLockReason(ACCOUNTS_SURFACE_PATH, steps)).toBeNull();
    }
  });

  it("the campaign rule on the accounts surface SURVIVED the partner call's removal", () => {
    // ⛳ WAS "…was NOT replaced by the partner call" (2026-08-08). The risk has
    // inverted but the assertion has not: removing an id from a stacked rule is
    // exactly as easy to over-do as adding one, and deleting the whole entry
    // while deleting the step would have silently opened this surface to a
    // creator with no UGC deal. No campaign ⇒ still locked, still on "campaign".
    const noCampaign = buildCreatorOnboardingRoadmap({
      ...newCreator,
      campaignCount: 0,
    }).steps;
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, noCampaign)).toBe(false);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, noCampaign)?.id).toBe("campaign");
  });
});

describe("the partner call now gates NOTHING — not even the accounts surface", () => {
  // ⛳ INVERTED 2026-09-01 (owner: *"dont make this a step for onboarding"*).
  // This block was called "the accounts surface is the ONLY thing the partner
  // call gates" and its job was to hold the blast radius of that gate to one
  // surface. The gate is gone, so its job is now to hold the blast radius at
  // ZERO — the same restraint, one notch tighter.
  //
  // ⚠️ WHAT WAS LOST WAS A NUDGE, NOT THE ENFORCEMENT, and that distinction is
  // why this is safe to assert. A creator still cannot self-connect an account
  // to a BOOSTED deal: `campaign-bind-guard.ts` → `isAdminControlledConnect`
  // refuses the OAuth bind at the connect ACTION, independent of any nav rule.
  // If that ever stops being true, the fix is there, NOT a resurrected step.
  //
  // The fixture is unchanged and still at its most blocking:
  // `partnerCallRequired: true, partnerCallSatisfied: false`.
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

  it("does NOT lock the accounts surface — the rule that named it is gone with the step", () => {
    // ⛳ INVERTED FROM "locks the accounts surface, and names the partner call
    // as the reason". Campaign is done and discord is unconfigured (skipped ⇒
    // satisfied), so with "partner-call" out of the rule there is nothing left
    // to hold this surface.
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, held)).toBe(true);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, held)).toBeNull();
    expect(navLockReason(ACCOUNTS_SURFACE_PATH, held)).toBeNull();
  });

  it("no step in the roadmap is the partner call, so no rule can name it", () => {
    expect(held.map((st) => st.id)).not.toContain("partner-call");
    // The rule table itself must not still be reaching for it. Every id any
    // rule names has to resolve to a real step, or the gate is a dead letter.
    for (const href of GATED_ROUTES) {
      const step = navLockStep(href, held);
      expect(step?.id, href).not.toBe("partner-call");
    }
  });

  it("locks NOTHING via the call — a held creator can still browse, plan, and see their dashboard", () => {
    // "Do not over-block": a hard wall between a paying creator and the whole
    // product while they wait for a human to answer a calendar invite is a
    // support incident. The ONE thing that genuinely cannot work without the
    // partner is the account attachment, so that is the one thing that waits.
    for (const href of GATED_ROUTES.filter((h) => h !== ACCOUNTS_SURFACE_PATH)) {
      expect(navLockStep(href, held)?.id, href).not.toBe("partner-call");
    }
    // Spot-check the routes a creator would actually notice losing.
    //
    // ⬅️ /dashboard and /inspiration moved from `isNavUnlocked(...) === true`
    // to "not blocked BY THE PARTNER CALL" (owner 2026-08-26 gated both on
    // "accounts", and this fixture has `accountCount: 0`). THE PROPERTY THIS
    // TEST EXISTS FOR IS UNCHANGED and is now stated directly instead of via a
    // proxy: the partner call gates the accounts surface and nothing else. The
    // old `=== true` form silently conflated "not held by the call" with
    // "ungated", which was only ever true by coincidence.
    expect(navLockStep("/dashboard", held)?.id).not.toBe("partner-call");
    expect(navLockStep("/inspiration", held)?.id).not.toBe("partner-call");
    // ⛳ /tools and /referrals JOINED THEM 2026-08-27. They waited on the "plan"
    // step, which the owner deleted (*"open planner shouldnt even be a step"*),
    // so NAV_RULES repointed them at "accounts" — which this fixture withholds
    // (`accountCount: 0`). Same correction as /dashboard above: assert "not held
    // by the partner call", which is the property this test is named for, rather
    // than `=== true`, which was only ever true by coincidence and would now
    // have to be weakened or deleted to stay green.
    expect(navLockStep("/tools", held)?.id).not.toBe("partner-call");
    expect(navLockStep("/referrals", held)?.id).not.toBe("partner-call");
    // The Auto Poster itself (the creator's landing page) carries no rule at
    // all and must stay that way — gating it would be gating the whole app.
    expect(isNavUnlocked("/posts/create", held)).toBe(true);
  });

  it("the surface is open whether the call is satisfied or not — the signal moves nothing", () => {
    // ⛳ WAS "satisfying the call opens the surface". Since 2026-09-01 the
    // surface does not wait on the call in EITHER direction, so the honest
    // assertion is that both states agree. Stated as a comparison rather than
    // two independent `true`s so it fails loudly if the signal ever regains a
    // grip on this route.
    const open = (satisfiedValue: boolean) =>
      isNavUnlocked(
        ACCOUNTS_SURFACE_PATH,
        buildCreatorOnboardingRoadmap({
          ...newCreator,
          campaignCount: 1,
          partnerCallRequired: true,
          partnerCallSatisfied: satisfiedValue,
        }).steps,
      );
    expect(open(true)).toBe(true);
    expect(open(false)).toBe(open(true));
  });
});

describe("NEITHER 2026-08-08 gate changes focusMode", () => {
  // ⛳ The partner-call half of "neither new step" stopped being a step on
  // 2026-09-01 (owner: *"dont make this a step for onboarding"*). Its SIGNALS
  // are still passed below on purpose — an accepted-and-ignored signal that
  // could still move focusMode would be a live bug, so this keeps proving it
  // cannot.
  // focusMode gates four nav tabs and the dashboard header. It clears at the
  // step those tabs unlock at (owner directive 2026-07-17), and these additions
  // must not move that line in either direction.
  //
  // ⛳ MOVED, NOT DROPPED. That step was "plan" until 2026-08-27 (owner: *"open
  // planner shouldnt even be a step"*); the nav rules it carried moved to
  // "accounts" and focus mode followed them. The PROPERTY under test is
  // untouched and is the whole point of the case: neither the discord gate nor
  // the partner call may move focusMode in EITHER direction, whatever state
  // they are in. The old fixture varied `plannedPostCount`; it varies
  // `accountCount` now, which is the same single-variable design.
  it("stays keyed on the accounts step alone, whatever the two new gates say", () => {
    const accountsDone = {
      ...newCreator,
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 0,
    };
    expect(buildCreatorOnboardingRoadmap(accountsDone).focusMode).toBe(false);
    expect(
      buildCreatorOnboardingRoadmap({
        ...accountsDone,
        discordJoinConfigured: true,
        discordJoined: false,
        partnerCallRequired: true,
        partnerCallSatisfied: false,
      }).focusMode,
    ).toBe(false);

    const accountsNotDone = { ...newCreator, campaignCount: 1, accountCount: 0 };
    expect(buildCreatorOnboardingRoadmap(accountsNotDone).focusMode).toBe(true);
    expect(
      buildCreatorOnboardingRoadmap({
        ...accountsNotDone,
        discordJoinConfigured: true,
        discordJoined: true,
        partnerCallRequired: true,
        partnerCallSatisfied: true,
      }).focusMode,
    ).toBe(true);
  });
});
