// @vitest-environment jsdom
/**
 * Draft-resume persistence for the create-your-own wizard.
 *
 * These are the namespaced SIBLING of onboarding's storeStep/readStoredStep —
 * they MUST NOT share onboarding's localStorage key (a collision would let a
 * create-wizard draft hijack onboarding resume, and vice versa). Adversarial
 * focus: key isolation, step clamping on read, and malformed/partial payloads.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  readCreateDraft,
  storeCreateDraft,
  clearCreateDraft,
} from "@/components/campaigns/wizard/create-wizard-core";

const CREATE_KEY = "ripple-create-campaign-progress";
const ONBOARDING_KEY = "ripple-onboarding-progress";

describe("create-wizard draft persistence", () => {
  beforeEach(() => window.localStorage.clear());

  it("round-trips a draft under its OWN key, never onboarding's", () => {
    storeCreateDraft("camp1", 3);
    expect(readCreateDraft()).toEqual({ campaignId: "camp1", step: 3 });
    // Isolation: the create draft lives under the create key only.
    expect(window.localStorage.getItem(CREATE_KEY)).toContain("camp1");
    expect(window.localStorage.getItem(ONBOARDING_KEY)).toBeNull();
  });

  it("does not disturb an existing onboarding draft", () => {
    window.localStorage.setItem(
      ONBOARDING_KEY,
      JSON.stringify({ campaignId: "onb", step: 4 }),
    );
    storeCreateDraft("camp1", 2);
    clearCreateDraft();
    // Onboarding's marker is untouched by the create wizard's clear.
    expect(window.localStorage.getItem(ONBOARDING_KEY)).toBe(
      JSON.stringify({ campaignId: "onb", step: 4 }),
    );
  });

  it("clamps the step on write and on read", () => {
    storeCreateDraft("camp1", 99);
    expect(readCreateDraft()?.step).toBe(6);

    // Injected out-of-range step is clamped when read too.
    window.localStorage.setItem(
      CREATE_KEY,
      JSON.stringify({ campaignId: "camp1", step: 0 }),
    );
    expect(readCreateDraft()?.step).toBe(1);
  });

  it("returns null for absent, malformed, or partial drafts", () => {
    expect(readCreateDraft()).toBeNull();

    window.localStorage.setItem(CREATE_KEY, "not json{");
    expect(readCreateDraft()).toBeNull();

    window.localStorage.setItem(CREATE_KEY, JSON.stringify({ campaignId: "x" }));
    expect(readCreateDraft()).toBeNull();

    window.localStorage.setItem(CREATE_KEY, JSON.stringify({ step: 3 }));
    expect(readCreateDraft()).toBeNull();
  });

  it("clear removes the draft", () => {
    storeCreateDraft("camp1", 2);
    clearCreateDraft();
    expect(readCreateDraft()).toBeNull();
  });
});
