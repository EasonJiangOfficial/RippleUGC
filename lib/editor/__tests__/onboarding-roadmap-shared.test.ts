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
      signals({ discord: gate, hasDestination: true, taxSatisfied: true }),
    );
    const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
    expect(discordStep.completed).toBe(true);
    expect(discordStep.skipped).toBe(false);
    expect(roadmap.discord).toEqual(gate);
    expect(isEditorOnboardingComplete(roadmap)).toBe(true);
  });

  it("every OTHER refusal reason (bot_misconfigured, rate_limited, unreachable) blocks — only not_configured skips", () => {
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"] as const) {
      const roadmap = buildEditorOnboardingRoadmap(
        signals({
          discord: discordGate({ allowed: false, reason, userActionable: false }),
          hasDestination: true,
          taxSatisfied: true,
        }),
      );
      const discordStep = roadmap.steps.find((s) => s.id === "discord")!;
      expect(discordStep.skipped, `reason=${reason} must not skip`).toBe(false);
      expect(isEditorOnboardingComplete(roadmap), `reason=${reason} must block`).toBe(false);
    }
  });
});

describe("buildEditorOnboardingRoadmap — PayPal and tax are never skipped", () => {
  it("neither PayPal nor tax done, Discord skipped — nextStep is paypal, not discord", () => {
    const roadmap = buildEditorOnboardingRoadmap(
      signals({ discord: discordGate({ allowed: false, reason: "not_configured" }) }),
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
        hasDestination: true,
        usPerson: true,
        hasTaxForm: false,
        taxSatisfied: false,
      }),
    );
    expect(roadmap.steps.find((s) => s.id === "tax")!.completed).toBe(false);
  });
});
