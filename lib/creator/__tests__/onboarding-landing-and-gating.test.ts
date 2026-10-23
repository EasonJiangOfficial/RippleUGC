/**
 * THE ONBOARDING LANDING RULE + THE 2026-08-26 GATING AUDIT, as executable
 * assertions rather than a document.
 *
 * Owner, 2026-08-26, across six messages:
 *   · *"this looks weird for onboarding if the person hasnt connected their
 *     campagin posting should be greyed out, planning should be greyed out,
 *     all this logic for each step to get onboarded for gating should be in
 *     place … the gating should affect all relevent surfaces"* + *"and
 *     connecting accounts"*
 *   · *"maek the analytics page gated until the peron has connected the social
 *     media accounts"* / *"same with posting"* / *"and planning"* / *"same for
 *     inspiration page"*
 *   · *"make onboarding into a page, when the user whos not onboarded yet or
 *     hasnt completed it yet logs in they should land on onboarding page,
 *     after they finish onboarding the onboarding page will go away"*
 */
import { describe, expect, it } from "vitest";
import { ACCOUNTS_SURFACE_PATH, ACCOUNTS_SURFACE_PATHNAME } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  creatorOnboardingUnfinished,
  defaultCreatorNavRules,
  navLockStep,
  isNavUnlocked,
  CREATOR_GATEABLE_ROUTES,
  CREATOR_ONBOARDING_BOUNCE_EXEMPT,
  CREATOR_ROADMAP_PATH,
  CREATOR_UNGATEABLE_PATHS,
  PLANNING_SURFACE_PATH,
  POSTING_SURFACE_PATH,
} from "@/lib/creator/onboarding-roadmap-shared";

/** Everything done EXCEPT a live connected account. */
const noAccount = buildCreatorOnboardingRoadmap({
  campaignCount: 1,
  accountCount: 0,
  plannedPostCount: 1,
  publishedPostCount: 1,
});

/** Brand new: nothing at all. */
const blank = buildCreatorOnboardingRoadmap({
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
});

// "FINISHED" HAS TO KEEP MEANING FINISHED. Every case below that uses this
// fixture is asserting what happens AFTER the checklist is done — the roadmap
// stops intercepting, the page "goes away". The moment a new required step is
// added and this fixture does not satisfy it, those cases keep passing or
// failing for a reason that has nothing to do with the property they name.
// ⛳ `inspirationVisited: true` ADDED 2026-08-27 for the new "Use the
// inspiration library" step (owner: *"use inspiration library should be a step
// just checking out the inspriatoin library"*).
const finished = buildCreatorOnboardingRoadmap({
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 1,
  publishedPostCount: 1,
  inspirationVisited: true,
  // ⛳ ADDED 2026-09-05 for the two steps the owner's videos brought with them
  // (*"you might need to make more steps on onboarding for some of these"* —
  // `credits.mp4`, `finances.mp4`), which is exactly the upkeep the comment
  // above this fixture asks for. "finances" applies to every plan; "credits" is
  // skipped on FREE (unmetered) but is set here so the fixture states the whole
  // world rather than relying on a plan default.
  creditsVisited: true,
  financesVisited: true,
});

describe("the four surfaces the owner named are gated on a connected account", () => {
  it.each([
    ["Analytics", "/dashboard"],
    ["Posting", POSTING_SURFACE_PATH],
    ["Planning", PLANNING_SURFACE_PATH],
    ["Inspiration", "/inspiration"],
  ] as const)("%s (%s) is locked, and names the ACCOUNTS step", (_label, href) => {
    expect(isNavUnlocked(href, noAccount.steps, noAccount.navRules)).toBe(false);
    // Naming matters as much as locking: the copy a creator reads has to be
    // the thing the owner asked them to do.
    expect(navLockStep(href, noAccount.steps, noAccount.navRules)?.id).toBe("accounts");
  });

  it.each([
    ["Analytics", "/dashboard"],
    ["Posting", POSTING_SURFACE_PATH],
    ["Planning", PLANNING_SURFACE_PATH],
    ["Inspiration", "/inspiration"],
  ] as const)("%s opens the moment an account is live", (_label, href) => {
    expect(isNavUnlocked(href, finished.steps, finished.navRules)).toBe(true);
  });

  it("names the UGC DEAL first for a creator who has neither — the earlier thing they can act on", () => {
    // You cannot connect an account without a deal to bind it to (the accounts
    // modal is itself gated on "campaign"), so telling a brand-new creator to
    // connect an account would point them at a locked surface.
    for (const href of [POSTING_SURFACE_PATH, PLANNING_SURFACE_PATH]) {
      expect(navLockStep(href, blank.steps, blank.navRules)?.id).toBe("campaign");
    }
  });
});

describe("the DOORWAY is never gated — the remedy is not behind the padlock", () => {
  it("/posts/create itself carries no rule and cannot be given one", () => {
    // It hosts the accounts modal, so gating it would padlock the only place a
    // creator can do the thing the padlock is asking for.
    expect(defaultCreatorNavRules()[ACCOUNTS_SURFACE_PATHNAME]).toBeUndefined();
    expect(CREATOR_UNGATEABLE_PATHS).toContain(ACCOUNTS_SURFACE_PATHNAME);
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATHNAME, noAccount.steps, noAccount.navRules)).toBe(true);
  });

  it("the two gated tab keys are DISTINCT strings from the page that hosts them", () => {
    // Rule lookup is exact-string. If these ever collapsed to "/posts/create"
    // the landing page would lock and every creator would be walled out at once.
    for (const key of [POSTING_SURFACE_PATH, PLANNING_SURFACE_PATH, ACCOUNTS_SURFACE_PATH]) {
      expect(key).not.toBe(ACCOUNTS_SURFACE_PATHNAME);
      expect(key.startsWith(`${ACCOUNTS_SURFACE_PATHNAME}?`)).toBe(true);
    }
  });

  it("a creator locked out of posting can still reach the UGC Deals tab and the accounts modal", () => {
    // The campaigns tab carries no rule …
    expect(defaultCreatorNavRules()[`${ACCOUNTS_SURFACE_PATHNAME}?tab=campaigns`]).toBeUndefined();
    // … and the modal opens for this creator, who has a deal but no account.
    expect(isNavUnlocked(ACCOUNTS_SURFACE_PATH, noAccount.steps, noAccount.navRules)).toBe(true);
  });

  it("every gated route stays findable in the admin catalogue, including the two new keys", () => {
    const catalogue = CREATOR_GATEABLE_ROUTES.map((r) => r.href);
    for (const route of Object.keys(defaultCreatorNavRules())) {
      expect(catalogue, `${route} is gated but not ungateable by an admin`).toContain(route);
    }
  });
});

describe("the step HREF and the NAV_RULES key are one literal, never two", () => {
  it.each([
    ["publish", POSTING_SURFACE_PATH],
    ["accounts", ACCOUNTS_SURFACE_PATH],
  ] as const)("the %s step points exactly at its own rule key", (id, key) => {
    // If these drifted, a step's CTA would send the creator to a surface the
    // rule table does not recognise — a gate that silently is not one.
    expect(blank.steps.find((s) => s.id === id)!.href).toBe(key);
  });

  it("the planner has no STEP any more, only a rule", () => {
    // ⛔ REPLACES "gating the planner did NOT tighten the plan STEP's
    // predicate". Owner, 2026-08-27: *"open planner shouldnt even be a step"*.
    // There is no plan step left to tighten; the planner is now purely a GATED
    // ROUTE, and the surviving property is that the gate still bites.
    const plannedNoAccount = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 1,
      publishedPostCount: 0,
    });
    expect(plannedNoAccount.steps.some((s) => (s.id as string) === "plan")).toBe(false);
    expect(
      isNavUnlocked(PLANNING_SURFACE_PATH, plannedNoAccount.steps, plannedNoAccount.navRules),
    ).toBe(false);
  });

  it("no rule table produced from the code constants contains a cycle", () => {
    // `buildCreatorOnboardingRoadmap` runs `findNavRuleCycle` and falls back to
    // the code table on a cycle — so a cycle introduced by the two new rules
    // would show up as the admin table being silently discarded. Assert the
    // shipped table directly: the new keys added edges plan→accounts and
    // publish→accounts, and accounts' own destination waits on neither.
    const r = buildCreatorOnboardingRoadmap(
      { campaignCount: 0, accountCount: 0, plannedPostCount: 0, publishedPostCount: 0 },
      "FREE",
      { navRules: { "/finances": ["accounts"] } },
    );
    // The admin entry survived ⇒ no cycle was detected, so nothing was discarded.
    expect(r.navRules["/finances"]).toEqual(["accounts"]);
    expect(r.navRules[POSTING_SURFACE_PATH]).toEqual(["campaign", "accounts"]);
  });
});

describe("creatorOnboardingUnfinished reads the predicates, never a flag", () => {
  it("is true for a blank creator and false for a finished one", () => {
    expect(creatorOnboardingUnfinished(blank)).toBe(true);
    expect(creatorOnboardingUnfinished(finished)).toBe(false);
  });

  it("a SKIPPED Discord step counts as satisfied and cannot hold it open", () => {
    // No DISCORD_COMMUNITY_GUILD_ID ⇒ `skipped` ⇒ excluded from nextStep. A
    // step nobody on this deployment can complete must never trap anyone.
    const r = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      // ⛳ ADDED 2026-08-27 (new "Use the inspiration library" step; owner:
      // *"use inspiration library should be a step just checking out the
      // inspriatoin library"*). The fixture means "done with everything EXCEPT
      // the Discord step under test"; without this it would be unfinished for
      // a second, unrelated reason and the case would no longer prove that a
      // SKIPPED discord step cannot hold the roadmap open.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05, same upkeep again, for the two steps the owner's
      // videos brought with them (`credits.mp4`, `finances.mp4`). The fixture
      // has to mean "done with everything EXCEPT the step under test".
      creditsVisited: true,
      financesVisited: true,
      discordJoinConfigured: false,
      discordJoined: false,
    });
    expect(r.steps.find((s) => s.id === "discord")!.skipped).toBe(true);
    expect(creatorOnboardingUnfinished(r)).toBe(false);
  });

  it("an INDETERMINATE Discord check (our outage) cannot hold it open either", () => {
    const r = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      // ⛳ ADDED 2026-08-27, same reason as the SKIPPED case above: the
      // indeterminate discord step must be the ONLY thing outstanding, or
      // `creatorOnboardingUnfinished` being false proves nothing about it.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05, same upkeep again, for the two steps the owner's
      // videos brought with them (`credits.mp4`, `finances.mp4`). The fixture
      // has to mean "done with everything EXCEPT the step under test".
      creditsVisited: true,
      financesVisited: true,
      discordJoinConfigured: true,
      discordJoined: false,
      discordIndeterminate: true,
    });
    expect(r.steps.find((s) => s.id === "discord")!.optional).toBe(true);
    expect(creatorOnboardingUnfinished(r)).toBe(false);
  });

  it("`publish` is checklist-only and never holds the page open", () => {
    const r = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      // ⛳ ADDED 2026-08-27 (new "Use the inspiration library" step). `publish`
      // has to be the ONE incomplete step for "publish never holds the page
      // open" to mean anything — an unfinished inspiration step would have
      // held it open by itself and hidden whether publish does.
      inspirationVisited: true,
      // ⛳ ADDED 2026-09-05, same upkeep again, for the two steps the owner's
      // videos brought with them (`credits.mp4`, `finances.mp4`). The fixture
      // has to mean "done with everything EXCEPT the step under test".
      creditsVisited: true,
      financesVisited: true,
    });
    expect(r.steps.find((s) => s.id === "publish")!.completed).toBe(false);
    expect(creatorOnboardingUnfinished(r)).toBe(false);
  });
});

describe("creatorOnboardingBounce cannot trap anyone", () => {
  it("sends an unfinished creator from an ordinary surface to the roadmap", () => {
    expect(creatorOnboardingBounce("/finances", blank)).toBe(CREATOR_ROADMAP_PATH);
    expect(creatorOnboardingBounce("/dashboard", blank)).toBe(CREATOR_ROADMAP_PATH);
  });

  it("does NOT bounce any surface that can CREATE a UGC deal", () => {
    // Owner, 2026-08-27: *"when I hit join it goes back to onboarding page"*,
    // arriving from the Join button on the deal list.
    //
    // Same dead end as the Auto Poster, one route over: the checklist said "set
    // up your UGC deal" and then refused to open any page that can create one,
    // so the step was unreachable from its own call to action. A creator with
    // no deal could not get a deal.
    for (const path of ["/campaigns", "/campaigns/new", "/campaigns/join"]) {
      expect(creatorOnboardingBounce(path, blank)).toBeNull();
    }
    // The bounce reads `usePathname()`, which carries no query string, so a
    // join link's `?master=<id>` needs no separate entry — asserted rather than
    // assumed, because listing query-bearing hrefs would be a silent no-op.
    expect(creatorOnboardingBounce("/campaigns/join", blank)).toBeNull();
    // …and an ordinary surface still bounces, so this is not a blanket opt-out.
    expect(creatorOnboardingBounce("/finances", blank)).toBe(CREATOR_ROADMAP_PATH);
  });

  it("does NOT bounce the Auto Poster, because it is where a deal is made", () => {
    // ⛳ REVERSED 2026-08-27, and this line used to assert the opposite:
    //   expect(creatorOnboardingBounce(ACCOUNTS_SURFACE_PATHNAME, blank))
    //     .toBe(CREATOR_ROADMAP_PATH);
    //
    // Owner, reporting it as a bug: *"when I click autoposting it goes back to
    // onboarding for some reason"*, then the rule they wanted: *"when I click
    // ugc attach ugc deal it should go to auotposter page but if the ugc
    // campaign isnt created, auto poster and planner should be greyed out"*.
    //
    // Bouncing here was a DEAD END, not a nudge. The Auto Poster hosts the UGC
    // Deals tab and the accounts modal, so it is the page that CLEARS the first
    // two steps. Sending a creator away from it left them with a checklist
    // whose remedies they could not open.
    //
    // Nothing here weakens the gate: the two FEATURE tabs
    // (`POSTING_SURFACE_PATH`, `PLANNING_SURFACE_PATH`) are still locked on the
    // same steps, which is the "greyed out" half of the owner's sentence. The
    // door opens; what is behind it stays shut until the work is done.
    //
    // Mechanically this now falls out of the existing "never bounce off the
    // pathname your outstanding step points at" rule, because the `campaign`
    // step's href IS the Auto Poster now (`DEALS_SURFACE_PATH`) — no new
    // special case was added to `creatorOnboardingBounce`.
    expect(creatorOnboardingBounce(ACCOUNTS_SURFACE_PATHNAME, blank)).toBeNull();
    // …and the features behind it are still gated, so this is not a hole.
    expect(navLockStep(POSTING_SURFACE_PATH, blank.steps)?.id).toBe("campaign");
    expect(navLockStep(PLANNING_SURFACE_PATH, blank.steps)?.id).toBe("campaign");
  });

  it("never bounces the roadmap page to itself", () => {
    expect(creatorOnboardingBounce(CREATOR_ROADMAP_PATH, blank)).toBeNull();
  });

  it("never bounces a creator off the page their NEXT STEP points at", () => {
    // This is the escape that makes the whole rule safe. Walk every step: put
    // the creator one step from done, and assert the page that step sends them
    // to is reachable. If any were not, that step could never be completed.
    // ⛳ THE "plan" CASE WAS REPLACED, NOT DROPPED. It read "next = plan →
    // /posts/create?tab=planner". The step was deleted 2026-08-27 (owner: *"open
    // planner shouldnt even be a step"*), so that fixture now finishes the
    // checklist and yields `nextStep: null` — a case that proves nothing. The
    // "discord" step takes its place, so the sweep still covers EVERY id that
    // can be `nextStep`, which is the property this test exists for.
    const cases = [
      // next = discord → /settings
      buildCreatorOnboardingRoadmap({
        campaignCount: 0,
        accountCount: 0,
        plannedPostCount: 0,
        publishedPostCount: 0,
        discordJoinConfigured: true,
        discordJoined: false,
      }),
      // next = campaign → /posts/create (the Auto Poster's UGC Deals tab)
      buildCreatorOnboardingRoadmap({ campaignCount: 0, accountCount: 0, plannedPostCount: 0, publishedPostCount: 0 }),
      // next = accounts → /posts/create?accounts=1
      buildCreatorOnboardingRoadmap({ campaignCount: 1, accountCount: 0, plannedPostCount: 0, publishedPostCount: 0 }),
      // ⛳ ADDED 2026-08-27. next = inspiration → /inspiration. The new "Use
      // the inspiration library" step (owner: *"use inspiration library should
      // be a step just checking out the inspriatoin library"*) added an id
      // that can be `nextStep`, and this sweep's whole claim is that EVERY
      // such id is covered — it had silently stopped being true, which would
      // have left the sweep passing while covering less than it says.
      //
      // This step needs the escape more than any other, not less: "/inspiration"
      // is itself a GATED route (NAV_RULES → "accounts"), so the bounce and the
      // nav lock both point at the same page. With accounts connected the lock
      // is open, and escape 2 in `creatorOnboardingBounce` is what stops the
      // bounce from making the step impossible to complete from its own CTA.
      buildCreatorOnboardingRoadmap({ campaignCount: 1, accountCount: 1, plannedPostCount: 0, publishedPostCount: 0 }),
    ];
    // Every id that can be nextStep is covered — pinned, not assumed.
    expect(cases.map((r) => r.nextStep?.id)).toEqual([
      "discord",
      "campaign",
      "accounts",
      "inspiration",
    ]);
    for (const roadmap of cases) {
      const next = roadmap.nextStep!;
      const pathname = next.href.split(/[?#]/)[0];
      expect(creatorOnboardingBounce(pathname, roadmap), `${next.id} → ${pathname}`).toBeNull();
    }
  });

  it("never bounces a creator off an escape hatch", () => {
    for (const pathname of CREATOR_ONBOARDING_BOUNCE_EXEMPT) {
      expect(creatorOnboardingBounce(pathname, blank), pathname).toBeNull();
    }
    // Named explicitly, because "you can always log out or buy your way out"
    // is the promise, not an implementation detail of a derived list.
    expect(CREATOR_ONBOARDING_BOUNCE_EXEMPT).toContain("/settings");
    expect(CREATOR_ONBOARDING_BOUNCE_EXEMPT).toContain("/pricing");
  });

  it("the landing page IS bounceable even though it is UNGATEABLE — the one asymmetry", () => {
    // Ungateable stops a PADLOCK (no way back in). Bounce-exempt stops a
    // REDIRECT to a page that always works. Only /posts/create differs, and it
    // has to: it is where an un-onboarded creator would otherwise land and see
    // a working-looking Auto Poster with nothing connected.
    expect(CREATOR_UNGATEABLE_PATHS).toContain(ACCOUNTS_SURFACE_PATHNAME);
    expect(CREATOR_ONBOARDING_BOUNCE_EXEMPT).not.toContain(ACCOUNTS_SURFACE_PATHNAME);
  });

  it("stops intercepting entirely once the roadmap is finished — the page 'goes away'", () => {
    for (const pathname of ["/dashboard", "/finances", ACCOUNTS_SURFACE_PATHNAME, "/inspiration"]) {
      expect(creatorOnboardingBounce(pathname, finished), pathname).toBeNull();
    }
  });
});
