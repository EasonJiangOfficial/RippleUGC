/**
 * lib/creator/__tests__/no-drive-onboarding.test.ts
 *
 * ═══ GOOGLE DRIVE IS NO LONGER A REQUIRED ONBOARDING STEP ══════════════════
 * Owner, 2026-08-08, verbatim:
 *
 *   "For the new onboarding flow don't require people to connect their Google
 *    Drive. I'm moving away from that onto just using Ripple."
 *
 * MOVING AWAY FROM IS A DIRECTION, NOT A DELETION. This file deliberately says
 * NOTHING about whether the Drive integration exists — it does, untouched
 * (DriveAutoPostSettings, the drive-watch cron, the batch-import routes, the
 * folder picker). What it pins is narrower and permanent: the creator
 * ONBOARDING ROADMAP must never again require, count, or nag about it.
 *
 * ═══ THE SECOND, MORE IMPORTANT PROPERTY ══════════════════════════════════
 * Removing a step from an ordered checklist is only safe if nothing GATES on
 * it. `NAV_RULES` maps routes → prerequisite step ids, and `navLockStep` FAILS
 * OPEN when a required step is missing from the roadmap — which is the right
 * behaviour for a half-loaded roadmap, and exactly why a rule pointing at a
 * DELETED step is invisible at runtime: the route silently stops being gated
 * (or, with a different fail policy, silently locks forever). No behavioural
 * test can see it.
 *
 * So the last describe block reads the rule table out of the SOURCE and checks
 * every step id it names still exists in the real roadmap. That generalises
 * past this lane: it catches the next step removal too.
 */
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildCreatorOnboardingRoadmap,
  requiresDriveForPlan,
  type CreatorOnboardingSignals,
  type CreatorOnboardingStepId,
} from "@/lib/creator/onboarding-roadmap-shared";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { isLiteEditingLocked } from "@/lib/editor/lite-editing-lock";

const SHARED_SRC_PATH = "lib/creator/onboarding-roadmap-shared.ts";

/** Every signal combination that ever influenced the Drive step. */
const DRIVE_SHAPED_SIGNALS: ReadonlyArray<Partial<CreatorOnboardingSignals>> = [
  {},
  { driveLinked: true },
  { driveLinked: false },
  { requiresDrive: true },
  { requiresDrive: true, driveLinked: false },
  { requiresDrive: true, driveLinked: true },
  { requiresDrive: false, driveLinked: true },
];

/** A creator at an arbitrary point in onboarding. */
function signals(over: Partial<CreatorOnboardingSignals> = {}): CreatorOnboardingSignals {
  return {
    campaignCount: 1,
    accountCount: 1,
    plannedPostCount: 0,
    publishedPostCount: 0,
    ...over,
  };
}

describe("requiresDriveForPlan is false for EVERY tier, trialing or not", () => {
  // PLAN_TIERS is derived from lib/plan-tiers.ts (THE one place the union is
  // written down), not hand-listed here — a tier added later is covered
  // automatically instead of quietly escaping the sweep.
  it.each(
    PLAN_TIERS.flatMap((plan) => [
      [plan, false] as const,
      [plan, true] as const,
    ]),
  )("plan=%s trialing=%s", (plan, isTrialing) => {
    expect(requiresDriveForPlan(plan, isTrialing)).toBe(false);
  });
});

describe("no roadmap, for any tier or signal shape, contains a Drive step", () => {
  const combos = PLAN_TIERS.flatMap((plan) =>
    DRIVE_SHAPED_SIGNALS.map((over) => ({ plan, over })),
  );

  it.each(combos)("plan=$plan signals=$over", ({ plan, over }) => {
    const r = buildCreatorOnboardingRoadmap(signals(over), plan);

    // No step id, and no user-visible copy, may reintroduce it.
    expect(r.steps.map((s) => s.id)).not.toContain("drive");
    for (const step of r.steps) {
      expect(`${step.title} ${step.description}`.toLowerCase()).not.toMatch(
        /google drive|posting source/,
      );
    }
    expect(r.requiresDrive).toBe(false);
  });

  // ⛳ REWRITTEN 2026-09-04. This case used to be "the STEP LIST is identical
  // across every tier and signal shape (Drive was the last tier-dependent
  // step)" and asserted ONE distinct shape across every combo.
  //
  // Owner, verbatim: *"I need to add, chekc out editing page to it for pro and
  // max plan"*. So the checklist has a tier-keyed step again, deliberately, and
  // the old assertion was pinning a statement that happened to be true after
  // the Drive deletion rather than a rule anybody chose.
  //
  // What this file is FOR is unchanged and is still asserted above: no tier and
  // no signal shape brings Drive back. What is asserted here now is the tighter
  // property — the ONLY thing a plan tier may change is the editing step.
  it("the only tier-dependent step is 'editing' (Drive left no tier dependence behind)", () => {
    const shapes = new Set(
      combos.map(({ plan, over }) =>
        buildCreatorOnboardingRoadmap(signals(over), plan)
          // ⛳ "credits" JOINED "editing" HERE 2026-09-05. There are now TWO
          // plan-keyed steps, keyed on different questions — does the plan
          // include editing (`isLiteEditingLocked`), and is the plan inside the
          // credit system (`isCreditMeteredPlan`, owner spec Q8). This case's
          // subject is unchanged: apart from the plan-keyed steps, every tier
          // gets a byte-identical checklist, which is what "Drive left no tier
          // dependence behind" means.
          .steps.filter((s) => s.id !== "editing" && s.id !== "credits")
          .map((s) => `${s.id}:${s.skipped}`)
          .join(","),
      ),
    );
    expect([...shapes]).toHaveLength(1);

    // And the editing step itself is present exactly on the tiers whose plan
    // includes editing — the same predicate the page guard and the sidebar row
    // read, so the checklist can never offer a step the page redirects away.
    for (const plan of PLAN_TIERS) {
      const editing = buildCreatorOnboardingRoadmap(signals(), plan).steps.find(
        (s) => s.id === "editing",
      );
      expect(editing, plan).toBeDefined();
      expect(editing?.skipped, plan).toBe(isLiteEditingLocked(plan));
    }
  });
});

describe("the two cohorts the owner asked about", () => {
  /**
   * ALREADY LINKED DRIVE (mid-roadmap). Must not regress: same denominator,
   * same numerator, same next thing to do. The ONLY observable difference is
   * the `driveLinked` fact itself, which is still reported.
   */
  it("a creator who already linked Drive sees no change in progress", () => {
    const linked = buildCreatorOnboardingRoadmap(
      signals({ driveLinked: true, requiresDrive: true, plannedPostCount: 2 }),
      "PRO",
    );
    const notLinked = buildCreatorOnboardingRoadmap(
      signals({ driveLinked: false, plannedPostCount: 2 }),
      "PRO",
    );

    expect(linked.driveLinked).toBe(true);
    expect(notLinked.driveLinked).toBe(false);
    expect(linked.done).toBe(notLinked.done);
    expect(linked.total).toBe(notLinked.total);
    expect(linked.pct).toBe(notLinked.pct);
    expect(linked.nextStep?.id).toBe(notLinked.nextStep?.id);
    expect(linked.focusMode).toBe(notLinked.focusMode);
  });

  /**
   * NEVER LINKED DRIVE. Under the old rules a PRO creator saw a permanently
   * incomplete "Connect posting source" row holding their percentage down and
   * owning `nextStep`. That must stop immediately, with no migration and no
   * user action.
   */
  it("a PRO creator who never linked Drive is no longer nagged, and can reach 100%", () => {
    const r = buildCreatorOnboardingRoadmap(
      signals({
        driveLinked: false,
        plannedPostCount: 1,
        publishedPostCount: 1,
        // ⛳ ADDED 2026-08-27 with the new "Use the inspiration library" step
        // (owner: *"use inspiration library should be a step just checking out
        // the inspriatoin library"*). This fixture's job is "a creator who has
        // done EVERYTHING except link Drive", so it has to gain each new
        // required step or it stops testing Drive at all — `nextStep` would
        // have been `inspiration`, not `null`, for a reason having nothing to
        // do with Drive. The property survives verbatim: a PRO creator who
        // never linked Drive still reaches 100% with nothing left to do.
        inspirationVisited: true,
        // ⛳ ADDED 2026-09-04 with the new "Check out the editing page" step
        // (owner: *"I need to add, chekc out editing page to it for pro and max
        // plan"*), for the SAME reason `inspirationVisited` was added above:
        // this fixture's job is "a PRO creator who has done EVERYTHING except
        // link Drive", and the step is PRO-only, so without it `nextStep` would
        // be "editing" for a reason having nothing to do with Drive.
        editingVisited: true,
        // ⛳ ADDED 2026-09-05: the two steps that came with the owner's videos.
        // This case is "a PRO creator can reach 100%", so every step that
        // applies to PRO — and PRO is credit-metered, so both of these do — has
        // to be satisfied for the assertion to still be about Drive.
        creditsVisited: true,
        financesVisited: true,
      }),
      "PRO",
    );
    expect(r.nextStep).toBeNull();
    expect(r.pct).toBe(100);
    expect(r.done).toBe(r.total);
  });
});

describe("the roadmap still names a way to get a video IN (Drive's old job)", () => {
  /**
   * A feature with no entry point is 0% reachable. Drive was the roadmap's
   * answer to "how do my videos get in"; deleting the step without naming a
   * replacement would have left the checklist silent on the single most
   * important thing a new creator has to do.
   *
   * The replacement is the direct upload that already existed:
   * /posts/create?tab=new → the composer's "Choose a video file" drop zone →
   * `POST /api/videos/presign` (a signed Supabase upload). That is "just using
   * Ripple".
   */
  const r = buildCreatorOnboardingRoadmap(signals(), "PRO");

  it("the publish step points at the composer tab, not a bare /posts/create", () => {
    const publish = r.steps.find((s) => s.id === "publish");
    expect(publish?.href).toBe("/posts/create?tab=new");
    expect(publish?.description.toLowerCase()).toContain("upload");
  });

  it("the plan step points at the PLANNER tab — the tab that writes the rows it waits on", () => {
    // `/posts/create` resolves an absent/unknown ?tab to "new" (the composer),
    // so a bare href sent "Open your planner" to a page that does not open the
    // planner — and `plannedPostCount` only moves when PostPlannerTable mounts
    // and POSTs /api/posts/ensure-daily. The step could not complete from its
    // own CTA, and it gates six routes.
    // The "plan" step was removed 2026-08-27 (owner: *"open planner shouldnt
    // even be a step"*). Inverted: it must stay gone, so a Drive-free rebuild
    // cannot quietly resurrect it.
    expect(r.steps.find((s) => s.id === "accounts")?.href).toBe(ACCOUNTS_SURFACE_PATH);
    expect(r.steps.some((s) => (s.id as string) === "plan")).toBe(false);
  });

  it("every step href is an in-app path, never an external or API URL", () => {
    for (const step of r.steps) {
      expect(step.href.startsWith("/"), step.id).toBe(true);
      expect(step.href.startsWith("/api/"), step.id).toBe(false);
    }
  });
});

describe("NAV_RULES cannot reference a step that does not exist", () => {
  /**
   * Read from source, because this is invisible at runtime: `navLockStep`
   * fails OPEN on a missing step, so a rule naming a deleted step neither
   * throws nor locks — it just quietly stops gating.
   *
   * COMMENTS ARE STRIPPED FIRST. The tombstone comments added by this very
   * change mention "drive" repeatedly; matching raw source would make this
   * test fail on prose, or (worse, once someone "fixes" it) pass on prose.
   */
  const src = fs.readFileSync(path.join(process.cwd(), SHARED_SRC_PATH), "utf8");

  function stripComments(input: string): string {
    return input
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  }

  const clean = stripComments(src);
  const navRulesBlock = clean.match(/const NAV_RULES[^=]*=\s*\{([\s\S]*?)\n\};/)?.[1];

  /**
   * Step ids named as PREREQUISITES. Keys in this table are route paths
   * (they start with "/") or a computed `[ACCOUNTS_SURFACE_PATH]`; every other
   * string literal in the block is a step id.
   */
  const referencedStepIds = [...(navRulesBlock ?? "").matchAll(/"([^"]+)"/g)]
    .map((m) => m[1])
    .filter((token) => !token.startsWith("/"));

  const realStepIds = new Set<string>(
    buildCreatorOnboardingRoadmap(
      // `partnerCallRequired` is no longer passed: the step it produced was
      // removed 2026-09-01 (owner: *"dont make this a step for onboarding"*),
      // so passing it would imply this set still depends on it. `discord` is
      // still configuration-gated and IS still named by the rule table, so it
      // is the one that has to be forced on here.
      signals({ discordJoinConfigured: true }),
      "PRO",
    ).steps.map((s) => s.id),
  );

  it("the rule table was actually found and parsed (guard against a vacuous pass)", () => {
    expect(navRulesBlock, "NAV_RULES block not found in " + SHARED_SRC_PATH).toBeTruthy();
    expect(referencedStepIds.length).toBeGreaterThan(0);
    // Sanity: the parse must see the prerequisites we know are there.
    expect(referencedStepIds).toContain("campaign");
    expect(referencedStepIds).toContain("accounts");
    // ⛳ WAS a duplicated "accounts" plus "partner-call". The partner-call step
    // was removed on 2026-09-01 (owner: *"dont make this a step for
    // onboarding"*) and its rule entry went with it, so the third prerequisite
    // this parse must see is "discord" — which is the id that is actually in
    // the table today, and keeps this guard non-vacuous.
    expect(referencedStepIds).toContain("discord");
  });

  it("every step id NAV_RULES names still exists in the roadmap", () => {
    for (const id of referencedStepIds) {
      expect(realStepIds.has(id), `NAV_RULES requires "${id}", which no roadmap step provides`).toBe(true);
    }
  });

  it("NO route is gated on a REMOVED step — the reason each removal left no locked page", () => {
    // ⛳ WIDENED 2026-09-01 from "drive" alone. "partner-call" was removed that
    // day (owner: *"dont make this a step for onboarding"*) and it DID name a
    // rule — `NAV_RULES[ACCOUNTS_SURFACE_PATH]` — so unlike "drive" and "plan"
    // its removal required editing the table too. That makes it the id this
    // guard most needs to cover: a rule left behind pointing at a deleted step
    // is precisely the "permanently locked page" failure described above.
    for (const removed of ["drive", "plan", "partner-call"]) {
      expect(referencedStepIds, removed).not.toContain(removed);
    }
    // Belt and braces: the union no longer admits it, so a rule would have to
    // be cast in. Prove the runtime table agrees with the type.
    expect(realStepIds.has("drive" as CreatorOnboardingStepId)).toBe(false);
  });
});
