/**
 * ADMIN-CONFIGURABLE FEATURE GATING (owner 2026-08-15: *"on the creator roadmap
 * I should be able to put features that are gated until certain tasks are
 * complete"*).
 *
 * This is the one piece of BEHAVIOUR an admin can change, and it is the
 * dangerous one: a bad mapping locks every creator out of the product at once,
 * instantly, with no deploy to roll back. The boundary that makes it
 * admissible is unchanged — admin picks WHICH existing steps gate WHICH routes,
 * and never invents a step or decides when one is done.
 *
 * What this file pins is the three refusals, and that acyclicity is what
 * actually prevents a lockout rather than a list of special cases.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACCOUNTS_SURFACE_PATH, ACCOUNTS_SURFACE_PATHNAME } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  creatorRoadmapStepDefaults,
  defaultCreatorNavRules,
  navLockStep,
  isNavUnlocked,
  resolveCreatorNavRules,
  CREATOR_GATEABLE_ROUTES,
  CREATOR_UNGATEABLE_PATHS,
  CREATOR_ROADMAP_PATH,
  CREATOR_ONBOARDING_BOUNCE_EXEMPT,
  creatorOnboardingBounce,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";
import { parseCreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";

const newCreator: CreatorOnboardingSignals = {
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  discordJoinConfigured: true,
  partnerCallRequired: true,
};

const steps = () => creatorRoadmapStepDefaults();

describe("an untouched deployment gates exactly what the code gates", () => {
  it("no navRules ⇒ the code table, unchanged", () => {
    expect(resolveCreatorNavRules(undefined, steps()).rules).toEqual(defaultCreatorNavRules());
    expect(resolveCreatorNavRules({}, steps()).rules).toEqual(defaultCreatorNavRules());
  });

  it("the roadmap carries that table so every surface reads the same one", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    expect(r.navRules).toEqual(defaultCreatorNavRules());
  });

  it("a lock reader with no table passed still uses the code rules", () => {
    // Every fixture and harness in the tree calls the two-argument form. It
    // must keep meaning "today's rules", never "no rules".
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    expect(navLockStep("/finances", r.steps)?.id).toBe("accounts");
    expect(navLockStep("/finances", r.steps, r.navRules)?.id).toBe("accounts");
  });
});

describe("a gate saved in admin actually blocks, and removing it unblocks", () => {
  it("adds a gate to a route that had none", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      navRules: { "/editing": ["campaign"] },
    });
    expect(navLockStep("/editing", r.steps, r.navRules)?.id).toBe("campaign");
    expect(isNavUnlocked("/editing", r.steps, r.navRules)).toBe(false);

    // ...and it opens the moment the step is genuinely satisfied. The predicate
    // is still live state, not anything the admin typed.
    const withCampaign = buildCreatorOnboardingRoadmap(
      { ...newCreator, campaignCount: 1 },
      "FREE",
      { navRules: { "/editing": ["campaign"] } },
    );
    expect(isNavUnlocked("/editing", withCampaign.steps, withCampaign.navRules)).toBe(true);
  });

  it("an EMPTY list removes a gate the code ships", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      navRules: { "/finances": [] },
    });
    expect(navLockStep("/finances", r.steps, r.navRules)).toBeNull();
    // ...and only that route. The rest of the code table is untouched.
    // ⬅️ "plan" → "accounts" (owner 2026-08-26 added "accounts" ahead of it on
    // /dashboard). The PROPERTY under test is unchanged and is the whole point
    // of the line: emptying /finances leaves /dashboard gated by whatever the
    // code table says. Only the name of that step moved.
    expect(navLockStep("/dashboard", r.steps, r.navRules)?.id).toBe("accounts");
  });

  it("replaces a rule rather than merging into it", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      navRules: { [ACCOUNTS_SURFACE_PATH]: ["campaign"] },
    });
    expect(r.navRules[ACCOUNTS_SURFACE_PATH]).toEqual(["campaign"]);
  });

  it("refuses an admin rule that would wait on first publish", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      navRules: { "/tools": ["publish", "campaign"] },
    });
    expect(navLockStep("/tools", r.steps, r.navRules)?.id).not.toBe("publish");
  });
});

describe("a configuration that would trap every creator is refused", () => {
  it("refuses a self-gate: the route a step's own call to action points at", () => {
    // "campaign" sends the creator to its own href. Gating THAT href on
    // "campaign" means it can never be completed by anybody, ever.
    //
    // ⛳ READ FROM THE STEP, NOT TYPED OUT. This said "/campaigns" until
    // 2026-08-27, when the campaign step was repointed at the Auto Poster's
    // deals tab (owner: Auto Poster must not bounce to the roadmap). A
    // hard-coded example silently stopped exercising the cycle detector the
    // moment the href moved — it was still green, against a route the step no
    // longer points at. Derived now, so the next repoint cannot blind it.
    const campaignHref = steps().find((s) => s.id === "campaign")!.href;
    const { rules, violations } = resolveCreatorNavRules(
      { [campaignHref]: ["campaign"] },
      steps(),
    );
    expect(violations.map((v) => v.reason)).toContain("cycle");
    expect(rules).toEqual(defaultCreatorNavRules());
  });

  it("refuses a two-step deadlock, which no self-gate check would catch", () => {
    // To do "campaign" you must first do "accounts"; to do "accounts" you must
    // first do "campaign". Both are dead forever, and so is everything gated
    // behind either of them.
    const { rules, violations } = resolveCreatorNavRules(
      {
        // The campaign step's own href, derived — see the case above.
        [steps().find((s) => s.id === "campaign")!.href]: ["accounts"],
        [ACCOUNTS_SURFACE_PATH]: ["campaign"],
      },
      steps(),
    );
    expect(violations.map((v) => v.reason)).toContain("cycle");
    expect(rules).toEqual(defaultCreatorNavRules());
  });

  it("a cycle discards the WHOLE admin table, not just the offending entry", () => {
    // A cycle is a property of the table. Dropping one arbitrary edge to
    // "fix" it would leave a configuration nobody chose.
    const { rules } = resolveCreatorNavRules(
      { [steps().find((s) => s.id === "campaign")!.href]: ["campaign"], "/finances": [] },
      steps(),
    );
    expect(rules["/finances"]).toEqual(["accounts"]);
  });

  it("the existing shipped rule is NOT a cycle — gating a step's page is fine", () => {
    // The accounts modal IS a step href and IS gated on three other steps.
    // Only a cycle makes that a trap, and this is the case that proves the
    // check is not simply "never gate a step's own page".
    const { violations } = resolveCreatorNavRules(defaultCreatorNavRules(), steps());
    expect(violations).toEqual([]);
  });

  it("a stored cycle degrades at READ time too, it does not wall creators", () => {
    // The write path refuses it, but a hand-edited database row does not go
    // through the write path.
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      navRules: { [steps().find((s) => s.id === "campaign")!.href]: ["campaign"] },
    });
    expect(
      navLockStep(
        steps().find((s) => s.id === "campaign")!.href,
        r.steps,
        r.navRules,
      ),
    ).toBeNull();
    expect(r.navRules).toEqual(defaultCreatorNavRules());
  });
});

describe("escape hatches can never be gated", () => {
  it("refuses every ungateable path", () => {
    for (const path of CREATOR_UNGATEABLE_PATHS) {
      const { rules, violations } = resolveCreatorNavRules({ [path]: ["plan"] }, steps());
      expect(violations.map((v) => v.reason)).toContain("ungateable");
      expect(rules[path]).toBeUndefined();
    }
  });

  it("the creator's landing page is one of them", () => {
    // `resolveLoginRedirect` drops every creator here after login. Gating it is
    // a total lockout in one click.
    expect(CREATOR_UNGATEABLE_PATHS).toContain(ACCOUNTS_SURFACE_PATHNAME);
  });

  it("...but the accounts MODAL on that same page stays gateable", () => {
    // Rule lookup is exact-string, so "/posts/create" and
    // "/posts/create?accounts=1" are different keys. Losing that distinction
    // would either wall the home page or ungate the modal.
    expect(CREATOR_UNGATEABLE_PATHS).not.toContain(ACCOUNTS_SURFACE_PATH);
    const { violations } = resolveCreatorNavRules(
      { [ACCOUNTS_SURFACE_PATH]: ["campaign"] },
      steps(),
    );
    expect(violations).toEqual([]);
  });


  it("the roadmap page can never be gated behind the roadmap", () => {
    expect(CREATOR_UNGATEABLE_PATHS).toContain(CREATOR_ROADMAP_PATH);
    const { rules, violations } = resolveCreatorNavRules(
      { [CREATOR_ROADMAP_PATH]: ["plan"] },
      steps(),
    );
    expect(violations.map((v) => v.reason)).toContain("ungateable");
    expect(rules[CREATOR_ROADMAP_PATH]).toBeUndefined();
  });

  it("there is no course page to exempt, and /roadmap is not bounced off", () => {
    /**
     * ⛳ MOVED 2026-09-05. This case used to exempt "/roadmap/course" from both
     * gating and the onboarding bounce, under *"I was thinking htey click on
     * the video and it takes them to a page with course videos for how to use
     * ripple."* The owner reversed it the same day — *"cancel this course
     * thing, revert it to the video in the onbaridng"*, then *"revert the
     * row"* — so the page, its path constant and both list entries are gone.
     *
     * The assertion did not go with them: it moved onto /roadmap, which is the
     * surface that now carries the lessons and so is the one an un-onboarded
     * creator must not be thrown off mid-video. The literal is checked so a
     * dead route cannot creep back into the escape hatches by hand.
     */
    expect(CREATOR_UNGATEABLE_PATHS).not.toContain("/roadmap/course");
    expect(CREATOR_ONBOARDING_BOUNCE_EXEMPT).not.toContain("/roadmap/course");

    // "can't be locked" and "isn't bounced" are two different mechanisms and
    // only one is implied by the other, so the second is asserted outright.
    expect(CREATOR_ONBOARDING_BOUNCE_EXEMPT).toContain(CREATOR_ROADMAP_PATH);
    const unfinished = buildCreatorOnboardingRoadmap(newCreator, "PRO");
    expect(unfinished.nextStep).not.toBeNull();
    expect(creatorOnboardingBounce(CREATOR_ROADMAP_PATH, unfinished)).toBeNull();
  });

  it("moving the credits step gates NOTHING, and adds no cycle", () => {
    // Owner, 2026-09-05: *"Move this step above the campaign creation thing."*
    // Moving a step is only safe while no route waits on it — otherwise a page
    // whose prerequisite now comes LATER becomes unreachable at the moment the
    // step that opens it does. Measured rather than assumed: "credits" is in no
    // rule's value list, and "/credits" is in no rule's key set.
    const r = buildCreatorOnboardingRoadmap(newCreator, "PRO");
    for (const [route, need] of Object.entries(defaultCreatorNavRules())) {
      expect(need, route).not.toContain("credits");
    }
    expect(Object.keys(defaultCreatorNavRules())).not.toContain("/credits");
    // And the code table is still acyclic with the new order. `findNavRuleCycle`
    // is private, so this asks the one public door that runs it: an ACCEPTED
    // table with no violations is a table with no cycle, and a cycle would come
    // back as `reason: "cycle"` with the whole admin table discarded.
    expect(resolveCreatorNavRules(defaultCreatorNavRules(), r.steps).violations).toEqual([]);
    const ids = r.steps.map((st) => st.id);
    expect(ids.indexOf("credits")).toBe(ids.indexOf("campaign") - 1);
  });

  it("settings stays reachable, and it is where two steps send people", () => {
    expect(CREATOR_UNGATEABLE_PATHS).toContain("/settings");
    const settingsSteps = steps().filter((s) => s.href === "/settings");
    expect(settingsSteps.length).toBeGreaterThan(0);
  });

  it("/support stays reachable — it is the only way to ask for help", () => {
    /**
     * ⛳ ADDED 2026-09-06, AFTER IT WAS MEASURED SHUT. `goto /support` during
     * onboarding landed on /roadmap, silently — no message, no toast. The
     * module docblock had reasoned support away as "a widget mounted on every
     * page, not a destination"; `app/support/page.tsx` is a real route.
     *
     * It is shut during exactly the window when a new creator is most likely
     * to be stuck, and /support is the only page that opens their private
     * Discord channel.
     */
    expect(CREATOR_UNGATEABLE_PATHS).toContain("/support");
  });

  it("the V2 launch banner's CTA points at an UNGATEABLE path", () => {
    /**
     * The banner's whole message is "contact support in your private Discord
     * channel". Read the destination out of the component rather than typing
     * it here: if the CTA is ever repointed at a gateable page, that is the
     * same dead end again and this must fail rather than keep passing on a
     * stale literal.
     */
    const banner = readFileSync(
      join(process.cwd(), "components/V2LaunchBanner.tsx"),
      "utf8",
    );
    const hrefs = [...banner.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.length, "V2LaunchBanner has no internal link at all").toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(
        CREATOR_UNGATEABLE_PATHS,
        `V2LaunchBanner links to ${href}, which onboarding can bounce. The ` +
          `launch announcement must not point a new creator at a dead end — ` +
          `add ${href} to CREATOR_UNGATEABLE_PATHS or change the link.`,
      ).toContain(href);
    }
  });
});

describe("a route may only wait on a step that exists", () => {
  it("refuses an unknown step id rather than storing a rule that does nothing", () => {
    const { rules, violations } = resolveCreatorNavRules(
      { "/finances": ["not-a-step"] },
      steps(),
    );
    expect(violations.map((v) => v.reason)).toContain("unknown-step");
    // The code rule survives untouched.
    expect(rules["/finances"]).toEqual(["accounts"]);
  });

  it("admin still cannot invent a step or decide when one is done", () => {
    const parsed = parseCreatorRoadmapOverrides({
      navRules: { "/finances": ["campaign"] },
      steps: { campaign: { completed: true } },
    });
    expect(parsed.steps).toBeUndefined();
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "campaign")!.completed).toBe(false);
  });
});

describe("the Discord fail-open survives a NEW admin gate", () => {
  const indeterminate: CreatorOnboardingSignals = {
    ...newCreator,
    discordJoined: false,
    discordIndeterminate: true,
  };

  it("an outage cannot lock a route an admin has just gated on Discord", () => {
    // Re-verified end to end rather than assumed: `stepSatisfied` treats
    // `optional` as satisfied, and an indeterminate membership answer sets it.
    const r = buildCreatorOnboardingRoadmap(indeterminate, "FREE", {
      navRules: { "/finances": ["discord"], "/tools": ["discord"] },
    });
    expect(r.steps.find((s) => s.id === "discord")!.optional).toBe(true);
    expect(navLockStep("/finances", r.steps, r.navRules)).toBeNull();
    expect(navLockStep("/tools", r.steps, r.navRules)).toBeNull();
  });

  it("a DEFINITIVE not-joined still locks the newly gated route", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...newCreator, discordJoined: false },
      "FREE",
      { navRules: { "/finances": ["discord"] } },
    );
    expect(navLockStep("/finances", r.steps, r.navRules)?.id).toBe("discord");
  });

  it("an unconfigured deployment cannot be walled by a Discord gate either", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...newCreator, discordJoinConfigured: false },
      "FREE",
      { navRules: { "/finances": ["discord"] } },
    );
    expect(navLockStep("/finances", r.steps, r.navRules)).toBeNull();
  });

  it("a Discord gate is not counted as a deadlock edge when it cannot bite", () => {
    // An always-satisfied step gates nothing, so it can never be part of a
    // cycle. Without this the outage handling would start refusing valid
    // configurations the moment Discord went down.
    const outage = buildCreatorOnboardingRoadmap(indeterminate, "FREE").steps;
    const { violations } = resolveCreatorNavRules({ "/settings": [] }, outage);
    expect(violations.map((v) => v.reason)).toEqual(["ungateable"]);
  });
});

describe("the catalogue the admin screen offers stays honest", () => {
  it("every route the code gates today can be found and ungated", () => {
    const offered = new Set(CREATOR_GATEABLE_ROUTES.map((r) => r.href));
    for (const route of Object.keys(defaultCreatorNavRules())) {
      expect(offered.has(route)).toBe(true);
    }
  });

  it("nothing in the catalogue is an escape hatch", () => {
    for (const route of CREATOR_GATEABLE_ROUTES) {
      expect(CREATOR_UNGATEABLE_PATHS).not.toContain(route.href);
    }
  });

  it("no duplicate entries", () => {
    const hrefs = CREATOR_GATEABLE_ROUTES.map((r) => r.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

describe("the parser is still the trust boundary", () => {
  it("keeps an empty list, because that is how a gate is removed", () => {
    expect(parseCreatorRoadmapOverrides({ navRules: { "/finances": [] } })).toEqual({
      navRules: { "/finances": [] },
    });
  });

  it("drops junk routes and junk ids without throwing", () => {
    expect(
      parseCreatorRoadmapOverrides({
        navRules: {
          "javascript:alert(1)": ["plan"],
          "//evil.example": ["plan"],
          "/finances": ["plan", 7, "plan", ""],
          "/tools": "not-an-array",
        },
      }),
    ).toEqual({ navRules: { "/finances": ["plan"] } });
  });

  it("a non-object navRules is ignored", () => {
    expect(parseCreatorRoadmapOverrides({ navRules: ["/finances"] })).toEqual({});
  });
});
