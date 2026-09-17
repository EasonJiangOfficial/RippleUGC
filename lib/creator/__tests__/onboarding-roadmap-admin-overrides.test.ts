/**
 * Admin CONTENT overrides for the CREATOR onboarding roadmap (owner 2026-08-15).
 *
 * The boundary these tests pin, in one sentence: an admin may restate a step's
 * COPY, LINK and ORDER, and may relax only a step that gates no route — while
 * every satisfied-predicate, every `NAV_RULES` lock, and the Discord fail-open
 * valve stay exactly where the code put them.
 *
 * The most important test in this file is the FIRST one. A deployment nobody
 * has edited must render byte-identically to the roadmap that shipped before
 * this feature existed; every other guarantee here is worth nothing if adding
 * an authoring surface silently changed the product for everyone.
 */
import { describe, it, expect } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  buildCreatorOnboardingRoadmap,
  creatorRoadmapStepDefaults,
  isCreatorRoadmapStepToggleable,
  navLockStep,
  CREATOR_ROADMAP_NAV_GATED_STEP_IDS,
  type CreatorOnboardingSignals,
  DEALS_SURFACE_PATH,
} from "@/lib/creator/onboarding-roadmap-shared";
import {
  isSafeRoadmapHref,
  isSafeRoadmapMediaUrl,
  parseCreatorRoadmapOverrides,
  CREATOR_ROADMAP_TITLE_MAX,
  CREATOR_ROADMAP_DESCRIPTION_MAX,
  CREATOR_ROADMAP_LESSON_ID_MAX,
} from "@/lib/creator/onboarding-roadmap-overrides";

/** A creator with every gate configured and nothing done — every step present. */
const newCreator: CreatorOnboardingSignals = {
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  discordJoinConfigured: true,
  partnerCallRequired: true,
};

describe("an untouched deployment is byte-identical to today", () => {
  it("no overrides argument at all", () => {
    // The pre-2026-08-15 call shape. Every existing caller, fixture and harness
    // still uses it.
    expect(buildCreatorOnboardingRoadmap(newCreator, "FREE")).toEqual(
      buildCreatorOnboardingRoadmap(newCreator, "FREE", undefined),
    );
  });

  it("an EMPTY blob — the column default on every row until an admin saves", () => {
    expect(buildCreatorOnboardingRoadmap(newCreator, "FREE", {})).toEqual(
      buildCreatorOnboardingRoadmap(newCreator, "FREE"),
    );
    expect(
      buildCreatorOnboardingRoadmap(newCreator, "FREE", parseCreatorRoadmapOverrides({})),
    ).toEqual(buildCreatorOnboardingRoadmap(newCreator, "FREE"));
  });

  it("a MALFORMED blob degrades to the code default rather than throwing", () => {
    // This column is `Json`, so a direct DB edit can put anything in it. The
    // failure mode must be "the copy edit did not take", never a 500 on the
    // creator dashboard.
    for (const junk of [null, 42, "steps", [], { steps: [] }, { steps: { campaign: 7 } }, { order: "campaign" }]) {
      expect(
        buildCreatorOnboardingRoadmap(newCreator, "FREE", parseCreatorRoadmapOverrides(junk)),
      ).toEqual(buildCreatorOnboardingRoadmap(newCreator, "FREE"));
    }
  });

  it("the authoring baseline is the SAME copy the builder produces, not a second copy", () => {
    // If these ever diverge, "reset to the code default" would restore
    // something no creator has ever seen.
    const defaults = creatorRoadmapStepDefaults();
    const live = buildCreatorOnboardingRoadmap(newCreator, "FREE").steps;
    for (const step of live) {
      const baseline = defaults.find((d) => d.id === step.id);
      expect(baseline).toBeDefined();
      expect(baseline!.title).toBe(step.title);
      expect(baseline!.description).toBe(step.description);
      expect(baseline!.href).toBe(step.href);
    }
  });
});

describe("editing copy and order changes what a creator sees", () => {
  it("title, description and link are replaced", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: {
        campaign: {
          title: "Start your first campaign",
          description: "Pick a brand programme or make your own.",
          href: "/campaigns?new=1",
        },
      },
    });
    const step = r.steps.find((s) => s.id === "campaign")!;
    expect(step.title).toBe("Start your first campaign");
    expect(step.description).toBe("Pick a brand programme or make your own.");
    expect(step.href).toBe("/campaigns?new=1");
  });

  it("attaches http(s) media and drops javascript, data, and in-app paths", () => {
    expect(isSafeRoadmapMediaUrl("https://cdn.example.com/how.mp4")).toBe(true);
    expect(isSafeRoadmapMediaUrl("http://cdn.example.com/how.mp4")).toBe(true);
    expect(isSafeRoadmapMediaUrl("/uploads/how.mp4")).toBe(false);
    expect(isSafeRoadmapMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeRoadmapMediaUrl("data:text/html,x")).toBe(false);
    expect(isSafeRoadmapMediaUrl("")).toBe(false);

    const parsed = parseCreatorRoadmapOverrides({
      steps: {
        campaign: {
          mediaUrl: "https://cdn.example.com/how.mp4",
        },
        accounts: { mediaUrl: "javascript:alert(1)" },
        publish: { mediaUrl: "/local.mp4" },
      },
    });
    expect(parsed.steps?.campaign?.mediaUrl).toBe("https://cdn.example.com/how.mp4");
    expect(parsed.steps?.accounts).toBeUndefined();
    expect(parsed.steps?.publish).toBeUndefined();

    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "campaign")!.mediaUrl).toBe(
      "https://cdn.example.com/how.mp4",
    );
    expect(r.steps.find((s) => s.id === "accounts")!.mediaUrl).toBeUndefined();
  });

  it("an omitted field keeps the code default — overriding is per FIELD, not per step", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { campaign: { title: "Renamed" } },
    });
    const step = r.steps.find((s) => s.id === "campaign")!;
    const base = creatorRoadmapStepDefaults().find((s) => s.id === "campaign")!;
    expect(step.title).toBe("Renamed");
    expect(step.description).toBe(base.description);
    expect(step.href).toBe(base.href);
  });

  it("REMOVING a field's key restores the code default — that is what reset does", () => {
    const base = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    const edited = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { campaign: { title: "Renamed" } },
    });
    expect(edited.steps.find((s) => s.id === "campaign")!.title).not.toBe(
      base.steps.find((s) => s.id === "campaign")!.title,
    );
    // Reset = the key is gone from the stored blob. Nothing else is needed.
    const reset = buildCreatorOnboardingRoadmap(newCreator, "FREE", { steps: {} });
    expect(reset).toEqual(base);
  });

  // ⛳ MOVED. The stored order named "plan" second and the case asserted
  // `nextStep` landed on it. That step was deleted 2026-08-27 (owner: *"open
  // planner shouldnt even be a step"*), so "accounts" is second now. The
  // property is untouched: an admin's order reaches BOTH the rendered steps and
  // the trail, and `nextStep` follows it rather than the code order.
  // ⛳ "inspiration" ADDED to the stored order 2026-08-27, with the new "Use
  // the inspiration library" step (owner: *"use inspiration library should be a
  // step just checking out the inspriatoin library"*). It is added to the
  // ADMIN'S ORDER rather than appended to the expectation on purpose: this case
  // is the COMPLETE-reorder case — every step named, every position honored —
  // and letting one step fall through to the code-order tail would have turned
  // it into a duplicate of the partial-order case directly below it.
  it("order is applied to the steps AND to the trail the card renders", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      order: [
        "publish",
        "accounts",
        "inspiration",
        "editing",
        // ⛳ ADDED to the stored order 2026-09-05 with the two steps the owner's
        // videos needed, for the same reason "editing" was: this is the
        // COMPLETE-reorder case, so every step must be named.
        "credits",
        "finances",
        "campaign",
        "discord",
      ],
    });
    expect(r.steps.map((s) => s.id)).toEqual([
      "publish",
      "accounts",
      "inspiration",
      // ⛳ "editing" ADDED to the stored order 2026-09-04, with the new "Check
      // out the editing page" step (owner: *"I need to add, chekc out editing
      // page to it for pro and max plan"*), for the same reason "inspiration"
      // was: this is the COMPLETE-reorder case, so every step must be named.
      // The fixture plan is FREE, so the row is `skipped` — an admin may still
      // order a step their own creators do not all see, and it still sorts.
      "editing",
      "credits",
      "finances",
      "campaign",
      "discord",
    ]);
    // `nextStep` follows the new order — the checklist's one CTA now points at
    // whatever the owner put first. ("publish" is optional, so it is skipped
    // over, exactly as it was when "plan" held this position.)
    expect(r.nextStep?.id).toBe("accounts");
    expect(r.trail).toHaveLength(r.total);
  });

  it("a partial or stale order never loses a step", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      // "drive" was deleted from the code on 2026-08-08, "plan" on 2026-08-27
      // and "partner-call" on 2026-09-01 (owner: *"dont make this a step for
      // onboarding"*); a blob saved before a step is added or after one is
      // removed must still be safe. All THREE dead ids are named here on
      // purpose — that is the "stale" half of the case, and "partner-call" is
      // the one a real deployment is most likely to be carrying right now,
      // because it was a live step until today.
      order: ["publish", "drive", "plan", "partner-call", "publish"],
    });
    // ⛳ "plan" LEFT THE TAIL, and the property is stronger for it: a stale id
    // in the stored order is dropped, and every step that DOES exist survives in
    // code order behind the ones the admin named.
    // ⛳ "inspiration" APPENDED 2026-08-27 with the new step (owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*). Appended, not inserted, and that IS the property: this
    // stored order was written before the step existed, so a step the admin
    // never named must still SURVIVE, in code order, behind the ones they did.
    // A step going missing here is the exact failure this case guards.
    expect(r.steps.map((s) => s.id)).toEqual([
      "publish",
      "discord",
      // ⛳ "credits" MOVED UP HERE 2026-09-05 (*"Move this step above the
      // campaign creation thing."*). It is still APPENDED behind the ids the
      // admin named — the tail is CODE order, and code order changed.
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      // ⛳ "editing" APPENDED 2026-09-04 with the new step (owner: *"I need to
      // add, chekc out editing page to it for pro and max plan"*), for exactly
      // the reason "inspiration" was appended above: a stored order written
      // before the step existed must still carry it through, in code order,
      // behind the ids the admin named. That an override blob naming ONLY old
      // ids does not crash or lose a step is the whole point of this case.
      "editing",
      // ⛳ APPENDED 2026-09-05 with the two steps the owner's videos needed,
      // same property again: this stored order predates them, so they survive
      // in code order behind everything the admin named.
      "finances",
    ]);
  });
});

describe("the satisfied-predicates still evaluate from live state", () => {
  it("copy edits cannot mark a step done, and cannot un-do a done one", () => {
    const done = buildCreatorOnboardingRoadmap(
      { ...newCreator, campaignCount: 3, accountCount: 1 },
      "FREE",
      { steps: { campaign: { title: "Renamed" }, accounts: { title: "Also renamed" } } },
    );
    expect(done.steps.find((s) => s.id === "campaign")!.completed).toBe(true);
    expect(done.steps.find((s) => s.id === "accounts")!.completed).toBe(true);

    const notDone = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { campaign: { title: "Renamed" } },
    });
    expect(notDone.steps.find((s) => s.id === "campaign")!.completed).toBe(false);
  });

  it("a `completed` key in the stored blob is not even parsed", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: { campaign: { completed: true, title: "Renamed" } },
    });
    expect(parsed.steps?.campaign).toEqual({ title: "Renamed" });
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "campaign")!.completed).toBe(false);
  });

  it("progress still counts live state, not stored copy", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...newCreator, campaignCount: 1, accountCount: 1, plannedPostCount: 4 },
      "FREE",
      // ⛳ ORDER RE-EXPRESSED: "plan" was deleted 2026-08-27 (owner: *"open
      // planner shouldnt even be a step"*), so the two steps whose live state
      // this case counts are "accounts" and "campaign".
      { steps: { campaign: { title: "Renamed" } }, order: ["accounts", "campaign"] },
    );
    // ⛳ SIGNALS RE-EXPRESSED with the step. Countable steps are satisfied by
    // LIVE state (a campaign and a connected account) while the admin has only
    // renamed copy — which is the whole property: renaming moves nothing.
    //
    // ⛳ COUNT MOVED 2 -> 3 ON 2026-09-06, and NOT because an override started
    // moving progress — the property this case exists for is untouched. Owner
    // ruling that day: *"A step stays done once done"*, which reversed the walk
    // to `finished ? "done" : blocked ? "locked" : …` (see the ordering's own
    // comment in onboarding-roadmap-shared.ts, and the moved cases in
    // onboarding-roadmap-sequence.test.ts). The third step is `credits`: this
    // fixture is FREE, which is not credit-metered, so `credits` is completed by
    // its own predicate. It used to be LOCKED behind the unfinished `discord`
    // that the partial `order` blob leaves above it; it now reads done. Still
    // live state, still nothing the rename touched.
    expect(r.done).toBe(3);
    expect(r.steps.find((s) => s.id === "credits")!.state).toBe("done");
    // ⛳ focusMode now follows the "accounts" step, which the deleted "plan"
    // step's nav rules moved to. Same assertion, same reason.
    expect(r.focusMode).toBe(false);
  });
});

describe("required/optional toggling cannot open a gated route", () => {
  it("every step named in NAV_RULES is refused the toggles", () => {
    // Derived, not hand-listed: a route lock added later protects its own step.
    // ⛳ TWO ids have LEFT THE SET by having their step deleted, and in both
    // cases the set corrected itself with no edit to the source — which is the
    // whole argument for deriving it from NAV_RULES: "plan" (2026-08-27, owner:
    // *"open planner shouldnt even be a step"*) and "partner-call" (2026-09-01,
    // owner: *"dont make this a step for onboarding"*). The routes "plan" gated
    // moved to "accounts", which is still in the list and still un-toggleable;
    // the accounts surface that "partner-call" co-gated still waits on
    // "discord" and "campaign", both of which are also still here.
    expect([...CREATOR_ROADMAP_NAV_GATED_STEP_IDS].sort()).toEqual([
      "accounts",
      "campaign",
      "discord",
    ]);
    for (const id of CREATOR_ROADMAP_NAV_GATED_STEP_IDS) {
      expect(isCreatorRoadmapStepToggleable(id)).toBe(false);
    }
    expect(isCreatorRoadmapStepToggleable("publish")).toBe(true);
  });

  // ⛳ REPURPOSED 2026-09-01, AND THIS IS THE CASE THAT MATTERS MOST TODAY.
  //
  // This used to be "marking partner-call optional or hidden is IGNORED, so the
  // gate is not orphaned". The owner removed the step (*"dont make this a step
  // for onboarding"*), so that refusal has nothing left to refuse — but the
  // stored blob it was refusing IS STILL IN THE DATABASE on any deployment
  // where an admin ever touched that step. So the same fixture now pins the
  // question the removal actually raises: what does a PERSISTED override keyed
  // to a DELETED step id do?
  //
  // The answer must be "nothing at all". `applyCreatorRoadmapOverrides` walks
  // the steps the code built and looks each one's override UP by id, so a key
  // matching no step is never read. That is inert by construction, which is why
  // no data migration is needed to clean these rows up.
  it("a STORED override keyed to the deleted partner-call step is inert", () => {
    const held = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { "partner-call": { optional: true, hidden: true } },
    });
    // It does not resurrect the step...
    expect(held.steps.map((s) => s.id)).not.toContain("partner-call");
    // ...and it does not disturb the steps that DO exist. Same roadmap as a
    // deployment that never stored the key at all.
    const clean = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    expect(held.steps.map((s) => `${s.id}:${s.skipped}:${s.optional ?? false}`)).toEqual(
      clean.steps.map((s) => `${s.id}:${s.skipped}:${s.optional ?? false}`),
    );
    expect(held.total).toBe(clean.total);
    expect(held.nextStep?.id).toBe(clean.nextStep?.id);

    // And the surviving accounts gate is unmoved: "discord" is still the FIRST
    // unmet prerequisite, and clearing it hands the lock to "campaign" rather
    // than to anything the stale key names.
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, held.steps)?.id).toBe("discord");
    const joined = buildCreatorOnboardingRoadmap(
      { ...newCreator, discordJoined: true, campaignCount: 0 },
      "FREE",
      { steps: { "partner-call": { optional: true, hidden: true } } },
    );
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, joined.steps)?.id).toBe("campaign");
  });

  // ⛳ MOVED. Was "campaign, accounts or plan". "plan" was deleted 2026-08-27
  // (owner: *"open planner shouldnt even be a step"*), so the two surviving
  // nav-gating steps an admin might try to relax are asserted instead. The
  // refusal being tested is unchanged.
  it("marking campaign or accounts optional is IGNORED for the same reason", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: {
        campaign: { optional: true },
        accounts: { hidden: true },
      },
    });
    for (const id of ["campaign", "accounts"] as const) {
      const step = r.steps.find((s) => s.id === id)!;
      expect(step.optional).toBeUndefined();
      expect(step.skipped).toBe(false);
    }
    expect(navLockStep("/finances", r.steps)?.id).toBe("accounts");
    // ⬅️ "plan" → "accounts": /dashboard gained "accounts" ahead of "plan"
    // (owner 2026-08-26). The assertion still says what it always said — an
    // admin marking a gating step optional/hidden does NOT open its routes —
    // and "accounts" is one of the three steps this test forces optional, so
    // it tests the refusal at least as directly as before.
    expect(navLockStep("/dashboard", r.steps)?.id).toBe("accounts");
  });

  it("the one ungated step CAN be relaxed, and that is all the toggle changes", () => {
    const base = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    const optional = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { publish: { optional: true } },
    });
    expect(optional.steps.find((s) => s.id === "publish")!.optional).toBe(true);
    // Shown, excluded from the count, never the next step. Nothing else moves.
    expect(optional.total).toBe(base.total);
    expect(optional.steps).toHaveLength(base.steps.length);
    expect(optional.nextStep?.id).not.toBe("publish");

    const hidden = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { publish: { hidden: true } },
    });
    expect(hidden.steps.find((s) => s.id === "publish")!.skipped).toBe(true);
    expect(hidden.total).toBe(base.total);
  });
});

describe("the Discord fail-open valve is out of reach", () => {
  const indeterminate: CreatorOnboardingSignals = {
    ...newCreator,
    discordJoined: false,
    discordIndeterminate: true,
  };

  it("an indeterminate membership answer still makes the step optional", () => {
    const r = buildCreatorOnboardingRoadmap(indeterminate, "FREE", {
      steps: { discord: { title: "Join us on Discord" } },
    });
    const step = r.steps.find((s) => s.id === "discord")!;
    expect(step.title).toBe("Join us on Discord");
    expect(step.optional).toBe(true);
    // The whole point: our own outage cannot wall a new signup out of the
    // accounts surface.
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, r.steps)?.id).not.toBe("discord");
  });

  it("no stored blob can turn the valve off — `false` is not representable", () => {
    // A hand-written database row is the realistic threat here, not the UI.
    const parsed = parseCreatorRoadmapOverrides({
      steps: { discord: { optional: false, hidden: false } },
    });
    expect(parsed.steps).toBeUndefined();

    const r = buildCreatorOnboardingRoadmap(indeterminate, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "discord")!.optional).toBe(true);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, r.steps)?.id).not.toBe("discord");
  });

  it("a DEFINITIVE refusal is still enforced, overrides or not", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...newCreator, discordJoined: false },
      "FREE",
      { steps: { discord: { title: "Renamed", optional: true, hidden: true } } },
    );
    const step = r.steps.find((s) => s.id === "discord")!;
    // `false`, not absent: the discord step always spells `optional` out from
    // `discordIndeterminate`. What matters is that the override did not raise
    // it, so assert the enforcement, not the key's shape.
    expect(step.optional).not.toBe(true);
    expect(step.skipped).toBe(false);
    expect(navLockStep(ACCOUNTS_SURFACE_PATH, r.steps)?.id).toBe("discord");
  });

  it("a step the code SKIPPED (gate not configured) cannot be un-skipped", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...newCreator, discordJoinConfigured: false },
      "FREE",
      { steps: { discord: { title: "Renamed" } } },
    );
    expect(r.steps.find((s) => s.id === "discord")!.skipped).toBe(true);
  });
});

describe("the parser is the trust boundary for a Json column", () => {
  it("refuses an href that is not an in-app path or an http(s) URL", () => {
    // The value is rendered into an `href` a creator clicks, so a stored
    // `javascript:` string would be stored XSS handed to the browser.
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "//evil.example.com/phish",
      "campaigns",
      "",
      "   ",
      null,
      7,
    ]) {
      expect(isSafeRoadmapHref(bad)).toBe(false);
    }
    for (const ok of ["/campaigns", "/posts/create?tab=planner", "https://ripple.example/x", "http://x.test"]) {
      expect(isSafeRoadmapHref(ok)).toBe(true);
    }
  });

  it("drops a refused href instead of storing it, keeping the code default", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: { campaign: { href: "javascript:alert(1)", title: "Renamed" } },
    });
    expect(parsed.steps?.campaign).toEqual({ title: "Renamed" });
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    // The CODE DEFAULT, which moved to the Auto Poster's deals tab on
    // 2026-08-27. The property is that a refused href falls back to the code
    // default rather than being stored, not what that default happens to be.
    expect(r.steps.find((s) => s.id === "campaign")!.href).toBe(DEALS_SURFACE_PATH);
  });

  it("caps title and description length", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: {
        campaign: { title: "t".repeat(500), description: "d".repeat(5000) },
      },
    });
    expect(parsed.steps!.campaign.title!.length).toBe(CREATOR_ROADMAP_TITLE_MAX);
    expect(parsed.steps!.campaign.description!.length).toBe(CREATOR_ROADMAP_DESCRIPTION_MAX);
  });

  it("an empty or whitespace-only value is a RESET, never stored copy", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: { campaign: { title: "   ", description: "" } },
    });
    expect(parsed.steps).toBeUndefined();
  });

  it("unknown keys are dropped, so a future shape cannot leak through", () => {
    const parsed = parseCreatorRoadmapOverrides({
      nope: 1,
      steps: { campaign: { title: "Renamed", navRules: ["/finances"], completed: true } },
    });
    expect(parsed).toEqual({ steps: { campaign: { title: "Renamed" } } });
  });

  // ⛳ FOUR PER-STEP LESSON CASES DELETED HERE 2026-09-16, and one RETARGETED
  // below. They pinned `lessonId`, the ordered `lessonIds` list and its cap —
  // fields the parser no longer reads at all. Owner, 2026-09-16: *"replace all
  // the entire onboarding vids with just this video, put it above the roadmap,
  // and get rid of all the other onboarding videos"*. There is one welcome
  // video for every creator and no per-step attachment, so there is no
  // behaviour left for those cases to describe. What the removal DID create is
  // pinned by the two cases below: the legacy blob production still holds, and
  // the single top-level id that replaced it.
});

/**
 * ⛳ THE 2026-09-16 REMOVAL, FROM THE PARSER'S SIDE.
 *
 * Owner: *"replace all the entire onboarding vids with just this video, put it
 * above the roadmap, and get rid of all the other onboarding videos"*.
 *
 * ⚠️ NO DATA MIGRATION SHIPPED WITH THAT, AND THAT IS DELIBERATE. Production's
 * `SiteSettings` row still carries nine per-step lesson attachments and an
 * `optionalVideoSteps` list. Dropping them on READ is what makes the removal
 * need no migration — so the tolerance is a TEST, not an accident, and the
 * first case here is the production blob itself.
 */
describe("the welcome video replaced every per-step video", () => {
  it("a stored LEGACY blob loses its videos and KEEPS the copy edit", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: {
        credits: { lessonIds: ["a", "b"], lessonId: "a" },
        discord: { lessonId: "x" },
        // The real copy override an admin saved beside them. It is the half
        // that must SURVIVE: dropping the video keys is worth nothing if the
        // owner's own words go with them.
        campaign: { title: "Set up your UGC deal" },
      },
      optionalVideoSteps: ["credits"],
    });
    expect(parsed).toEqual({ steps: { campaign: { title: "Set up your UGC deal" } } });
    // Spelled out, because `toEqual` above passes for the wrong reason if the
    // shape ever changes: no lesson fields anywhere, and no optionalVideoSteps.
    expect(JSON.stringify(parsed)).not.toContain("lesson");
    expect(parsed).not.toHaveProperty("optionalVideoSteps");
    // And a step whose ONLY stored override was a video leaves NO residue — the
    // next admin save writes the blob back without it.
    expect(parsed.steps).not.toHaveProperty("credits");
    expect(parsed.steps).not.toHaveProperty("discord");
  });

  it("`welcomeLessonId` round-trips; junk, empty and whitespace are refused", () => {
    expect(parseCreatorRoadmapOverrides({ welcomeLessonId: "clx123abc" })).toEqual({
      welcomeLessonId: "clx123abc",
    });
    for (const bad of [42, "", "   ", null, [], { id: "x" }, true]) {
      expect(
        parseCreatorRoadmapOverrides({ welcomeLessonId: bad }).welcomeLessonId,
        JSON.stringify(bad),
      ).toBeUndefined();
    }
  });

  it("an absurd id is capped, and an unknown key beside it is still dropped", () => {
    const parsed = parseCreatorRoadmapOverrides({
      welcomeLessonId: "x".repeat(500),
      welcomeLesson: "smuggled",
      welcomeVideoUrl: "https://evil.example/x.mp4",
    });
    expect(parsed.welcomeLessonId!.length).toBe(CREATOR_ROADMAP_LESSON_ID_MAX);
    expect(parsed).toEqual({ welcomeLessonId: "x".repeat(CREATOR_ROADMAP_LESSON_ID_MAX) });
  });

  it("it is TOP LEVEL and cannot be smuggled in per step", () => {
    // One video for EVERY creator. A per-step key naming it would re-create the
    // per-step attachment the owner deleted, one step at a time.
    const gated = [...CREATOR_ROADMAP_NAV_GATED_STEP_IDS][0];
    const parsed = parseCreatorRoadmapOverrides({
      steps: {
        publish: { welcomeLessonId: "clx123abc" },
        [gated]: { welcomeLessonId: "clx123abc", lessonId: "clx123abc" },
      },
    });
    expect(parsed.steps).toBeUndefined();
    expect(parsed.welcomeLessonId).toBeUndefined();
  });
});
