/**
 * lib/editor/__tests__/onboarding-roadmap-shared.test.ts
 *
 * Pure builder tests for the editor onboarding roadmap (v2/editor-discord-join).
 * Pins the THREE STATES the task exists to distinguish, per the owner:
 *   1. Discord bot NOT configured on our side (env missing) — not the
 *      editor's fault, SKIPPED so it can never lock every editor out forever.
 *   2. Bot configured, editor NOT in the guild — blocks, actionable.
 *   3. Editor already in the guild — complete, no button.
 * Plus PayPal + tax as independent, never-skippable steps, and the single
 * `isEditorOnboardingComplete` predicate.
 */
import { describe, it, expect } from "vitest";
import {
  buildEditorOnboardingRoadmap,
  isEditorOnboardingComplete,
  type EditorOnboardingSignals,
  type EditorOnboardingDiscordGate,
} from "@/lib/editor/onboarding-roadmap-shared";

function discordGate(overrides: Partial<EditorOnboardingDiscordGate> = {}): EditorOnboardingDiscordGate {
  return {
    allowed: false,
    reason: "not_in_guild",
    message: "Join the Ripple Discord with the account you connected.",
    joinUrl: "https://discord.gg/test",
    actionLabel: "Join the Discord",
    userActionable: true,
    ...overrides,
  };
}

function signals(overrides: Partial<EditorOnboardingSignals> = {}): EditorOnboardingSignals {
  return {
    discord: discordGate(),
    discordRequirement: "unmet",
    hasDestination: false,
    paypalEmailMasked: null,
    usPerson: null,
    hasTaxForm: false,
    taxSatisfied: false,
    ...overrides,
  };
}

describe("buildEditorOnboardingRoadmap — the Discord step's three states", () => {
  it("state 1: bot not configured — the step is SKIPPED, not blocking", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({
          allowed: false,
          reason: "not_configured",
          userActionable: false,
        }),
        discordRequirement: "not_required",
        hasDestination: true,
        taxSatisfied: true,
      }),
    );
    const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
    expect(discordStep.skipped).toBe(true);
    expect(discordStep.completed).toBe(false);
    // Skipped counts toward completion — total excludes it.
    expect(roadmap.total).toBe(2);
    expect(isEditorOnboardingComplete(roadmap)).toBe(true);
  });

  it("state 2: bot configured, editor NOT in the guild — blocks, and is counted", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({ allowed: false, reason: "not_in_guild", userActionable: true }),
        discordRequirement: "unmet",
        hasDestination: true,
        taxSatisfied: true,
      }),
    );
    const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
    expect(discordStep.skipped).toBe(false);
    expect(discordStep.completed).toBe(false);
    expect(roadmap.total).toBe(3);
    expect(isEditorOnboardingComplete(roadmap)).toBe(false);
    expect(roadmap.nextStep?.id).toBe("discord");
  });

  it("state 3: editor already in the guild — the step is done, and the gate carries the discord payload verbatim", () => {
    const gate = discordGate({ allowed: true, reason: "member", userActionable: false });
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: gate,
        discordRequirement: "met",
        hasDestination: true,
        taxSatisfied: true,
      }),
    );
    const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
    expect(discordStep.completed).toBe(true);
    expect(discordStep.skipped).toBe(false);
    expect(roadmap.discord).toEqual(gate);
    expect(isEditorOnboardingComplete(roadmap)).toBe(true);
  });

  /**
   * ⛔ REGRESSION — LAUNCH BLOCKER 1: A DISCORD OUTAGE LOCKED EVERY EDITOR OUT
   * OF WORK, AND THEREFORE OUT OF EARNING.
   *
   * The step used to be skipped ONLY on `not_configured`, so `bot_misconfigured`,
   * `rate_limited` and `unreachable` left it INCOMPLETE — which made
   * `roadmap.complete` false, which made `claimEditRequest` refuse
   * NOT_ONBOARDED. A rate limit on our bot token and no editor could claim any
   * job anywhere.
   *
   * Only a DEFINITIVE refusal is a statement about the human. This mirrors the
   * creator roadmap's escape valve EXACTLY (`CreatorOnboardingStep.optional`,
   * set from `!allowed && !discordJoinBlocks(gate)`): the step is still shown
   * and still honest, it is simply not ENFORCED.
   *
   * DO NOT "SIMPLIFY" THIS BY DELETING `optional` AND COUNTING THE STEP AGAIN.
   */
  it("REGRESSION (launch blocker 1): an INDETERMINATE Discord answer shows the step but NEVER blocks onboarding", () => {
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"] as const) {
      const roadmap = buildEditorOnboardingRoadmap(
        signals({
          discord: discordGate({ allowed: false, reason, userActionable: false }),
          discordRequirement: "indeterminate",
          hasDestination: true,
          taxSatisfied: true,
        }),
      );
      const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
      // Shown, and honestly incomplete — but not counted and not enforced.
      expect(discordStep.skipped, `reason=${reason} is a real step`).toBe(false);
      expect(discordStep.optional, `reason=${reason} must not be enforced`).toBe(true);
      expect(discordStep.completed, `reason=${reason} must not claim success`).toBe(false);
      expect(roadmap.total, `reason=${reason} must not count toward the bar`).toBe(2);
      expect(roadmap.nextStep, `reason=${reason} must not capture nextStep`).toBeNull();
      expect(
        isEditorOnboardingComplete(roadmap),
        `reason=${reason} must NOT block claiming`,
      ).toBe(true);
    }
  });

  it("REGRESSION (launch blocker 1): a DEFINITIVE refusal still blocks — the valve is not a hole", () => {
    for (const reason of ["not_linked", "not_in_guild"] as const) {
      const roadmap = buildEditorOnboardingRoadmap(
        signals({
          discord: discordGate({ allowed: false, reason, userActionable: true }),
          discordRequirement: "unmet",
          hasDestination: true,
          taxSatisfied: true,
        }),
      );
      const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
      expect(discordStep.optional ?? false, `reason=${reason} is enforced`).toBe(false);
      expect(roadmap.total, `reason=${reason} counts`).toBe(3);
      expect(roadmap.nextStep?.id, `reason=${reason} is the next thing`).toBe("discord");
      expect(
        isEditorOnboardingComplete(roadmap),
        `reason=${reason} MUST block claiming`,
      ).toBe(false);
    }
  });
});

describe("buildEditorOnboardingRoadmap — PayPal and tax are never skipped", () => {
  it("neither PayPal nor tax done, Discord skipped — nextStep is paypal, not discord", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({ allowed: false, reason: "not_configured" }),
        discordRequirement: "not_required",
      }),
    );
    expect(roadmap.nextStep?.id).toBe("paypal");
    expect(roadmap.total).toBe(2);
    expect(roadmap.done).toBe(0);
    expect(isEditorOnboardingComplete(roadmap)).toBe(false);
  });

  it("PayPal set, tax not satisfied — nextStep is tax", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({ allowed: true, reason: "member" }),
        discordRequirement: "met",
        hasDestination: true,
      }),
    );
    expect(roadmap.nextStep?.id).toBe("tax");
    expect(isEditorOnboardingComplete(roadmap)).toBe(false);
  });

  it("all three done — 100%, complete, no nextStep", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({ allowed: true, reason: "member" }),
        discordRequirement: "met",
        hasDestination: true,
        taxSatisfied: true,
      }),
    );
    expect(roadmap.pct).toBe(100);
    expect(roadmap.nextStep).toBeNull();
    expect(isEditorOnboardingComplete(roadmap)).toBe(true);
    expect(roadmap.trail.every((t) => t.completed)).toBe(true);
  });

  it("a US-person answer with no filed form does NOT satisfy the tax step (taxSatisfied is the gate, not hasTaxForm alone)", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({
        discord: discordGate({ allowed: true, reason: "member" }),
        discordRequirement: "met",
        hasDestination: true,
        usPerson: true,
        hasTaxForm: false,
        taxSatisfied: false,
      }),
    );
    expect(roadmap.steps.find((s) => s.id === "tax")!.completed).toBe(false);
  });
});
