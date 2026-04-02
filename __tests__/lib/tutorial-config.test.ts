/**
 * Tests for lib/tutorial-config.ts
 *
 * Validates the tutorial step configuration without importing any
 * browser-specific code. driver.js types are available as devDependencies.
 */
import { describe, it, expect } from "vitest";
import {
  allTutorialSteps,
  tutorialStepsByPhase,
  dashboardSteps,
} from "../../lib/tutorial-config";
import { PHASE_ORDER, TOTAL_PHASES } from "../../lib/tutorial-state";
import type { TutorialPhase } from "../../lib/tutorial-state";

// ─── allTutorialSteps ─────────────────────────────────────────────────────────

describe("allTutorialSteps", () => {
  it("has the correct total step count", () => {
    // dashboard(7) + campaigns(3) + campaign-detail(4) + create-post(8)
    // + calendar(2) + finances(3) + accounts(4) + settings(4) = 35
    expect(allTutorialSteps).toHaveLength(35);
  });

  it("every step has a phase field", () => {
    for (const step of allTutorialSteps) {
      expect(step.phase).toBeDefined();
      expect(typeof step.phase).toBe("string");
    }
  });

  it("every step has a popover field", () => {
    for (const step of allTutorialSteps) {
      expect(step.popover).toBeDefined();
    }
  });

  it("every step's phase field is a valid TutorialPhase", () => {
    const validPhases = new Set<string>(PHASE_ORDER);
    for (const step of allTutorialSteps) {
      expect(validPhases.has(step.phase)).toBe(true);
    }
  });

  it("steps with an element selector use the data-tutorial attribute format", () => {
    const stepsWithElement = allTutorialSteps.filter((s) => s.element);
    for (const step of stepsWithElement) {
      // All element selectors must be in the form [data-tutorial="..."]
      expect(step.element).toMatch(/^\[data-tutorial="[^"]+"\]$/);
    }
  });

  it("contains at least one step for every phase in PHASE_ORDER", () => {
    const phasesInSteps = new Set(allTutorialSteps.map((s) => s.phase));
    for (const phase of PHASE_ORDER) {
      expect(phasesInSteps.has(phase)).toBe(true);
    }
  });
});

// ─── tutorialStepsByPhase ─────────────────────────────────────────────────────

describe("tutorialStepsByPhase", () => {
  it(`has an entry for all ${TOTAL_PHASES} phases`, () => {
    expect(Object.keys(tutorialStepsByPhase)).toHaveLength(TOTAL_PHASES);
  });

  it("each phase has at least 1 step", () => {
    for (const phase of PHASE_ORDER) {
      const steps = tutorialStepsByPhase[phase];
      expect(steps.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("every step within a phase has the correct phase field", () => {
    for (const phase of PHASE_ORDER) {
      for (const step of tutorialStepsByPhase[phase]) {
        expect(step.phase).toBe(phase);
      }
    }
  });

  it("dashboard phase has 7 steps", () => {
    expect(tutorialStepsByPhase.dashboard).toHaveLength(7);
  });

  it("campaigns phase has 3 steps", () => {
    expect(tutorialStepsByPhase.campaigns).toHaveLength(3);
  });

  it("campaign-detail phase has 4 steps", () => {
    expect(tutorialStepsByPhase["campaign-detail"]).toHaveLength(4);
  });

  it("create-post phase has 8 steps", () => {
    expect(tutorialStepsByPhase["create-post"]).toHaveLength(8);
  });

  it("calendar phase has 2 steps", () => {
    expect(tutorialStepsByPhase.calendar).toHaveLength(2);
  });

  it("finances phase has 3 steps", () => {
    expect(tutorialStepsByPhase.finances).toHaveLength(3);
  });

  it("accounts phase has 4 steps", () => {
    expect(tutorialStepsByPhase.accounts).toHaveLength(4);
  });

  it("settings phase has 4 steps", () => {
    expect(tutorialStepsByPhase.settings).toHaveLength(4);
  });

  it("sum of all phase step counts equals allTutorialSteps length", () => {
    const total = PHASE_ORDER.reduce(
      (sum, phase) => sum + tutorialStepsByPhase[phase].length,
      0
    );
    expect(total).toBe(allTutorialSteps.length);
  });
});

// ─── Phase order in allTutorialSteps ─────────────────────────────────────────

describe("Phase order in allTutorialSteps", () => {
  /**
   * Extracts the ordered list of unique phases as they first appear in
   * allTutorialSteps. This verifies the flat array is in the expected order.
   */
  function extractPhaseOrder(
    steps: typeof allTutorialSteps
  ): TutorialPhase[] {
    const seen = new Set<TutorialPhase>();
    const order: TutorialPhase[] = [];
    for (const step of steps) {
      if (!seen.has(step.phase)) {
        seen.add(step.phase);
        order.push(step.phase);
      }
    }
    return order;
  }

  it("phases appear in the correct order matching PHASE_ORDER", () => {
    expect(extractPhaseOrder(allTutorialSteps)).toEqual(PHASE_ORDER);
  });

  it("all dashboard steps come before any campaigns step", () => {
    const lastDashboard = allTutorialSteps
      .map((s, i) => (s.phase === "dashboard" ? i : -1))
      .filter((i) => i >= 0)
      .at(-1)!;
    const firstCampaigns = allTutorialSteps.findIndex(
      (s) => s.phase === "campaigns"
    );
    expect(lastDashboard).toBeLessThan(firstCampaigns);
  });

  it("all settings steps are at the end", () => {
    const firstSettings = allTutorialSteps.findIndex(
      (s) => s.phase === "settings"
    );
    // Every step from firstSettings onward should be in settings phase
    const tail = allTutorialSteps.slice(firstSettings);
    expect(tail.every((s) => s.phase === "settings")).toBe(true);
  });
});

// ─── dashboardSteps backward-compat export ────────────────────────────────────

describe("dashboardSteps (backward compatibility export)", () => {
  it("exists and is defined", () => {
    expect(dashboardSteps).toBeDefined();
  });

  it("has the same length as tutorialStepsByPhase.dashboard (7)", () => {
    expect(dashboardSteps).toHaveLength(7);
  });

  it("references the same steps as tutorialStepsByPhase.dashboard", () => {
    for (let i = 0; i < dashboardSteps.length; i++) {
      // Compare popover titles to confirm they are the same objects
      expect((dashboardSteps[i] as any).popover?.title).toBe(
        tutorialStepsByPhase.dashboard[i].popover?.title
      );
    }
  });
});

// ─── Element selector format validation ──────────────────────────────────────

describe("Element selector format", () => {
  it("all selectors that exist use data-tutorial attributes (not class or id)", () => {
    const stepsWithElement = allTutorialSteps.filter((s) => s.element);
    expect(stepsWithElement.length).toBeGreaterThan(0); // ensure we're actually checking something
    for (const step of stepsWithElement) {
      // Must start with [data-tutorial=" and end with "]
      expect(step.element).toMatch(/^\[data-tutorial="[^"]+"\]$/);
      // Must NOT use class selector
      expect(step.element).not.toMatch(/^\./);
      // Must NOT use id selector
      expect(step.element).not.toMatch(/^#/);
    }
  });

  it("data-tutorial attribute values are non-empty strings", () => {
    const stepsWithElement = allTutorialSteps.filter((s) => s.element);
    for (const step of stepsWithElement) {
      const el = step.element as string;
      const match = el.match(/\[data-tutorial="([^"]+)"\]/);
      expect(match).not.toBeNull();
      expect(match![1].length).toBeGreaterThan(0);
    }
  });
});
