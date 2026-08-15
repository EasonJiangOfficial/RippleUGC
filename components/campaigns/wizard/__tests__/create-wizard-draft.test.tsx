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
    expect(readCreateDraft()?.step).toBe(7);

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

  // Owner, 2026-08-14: "the first step should be choosing whether it's
  // boosted or normal" — Step 1 is the ONLY place this is set, so a resume
  // (page refresh, not just in-session Back/Forward) landing past Step 1
  // without carrying it forward would strand the creator at Review: Finish
  // permanently disabled, no picker in sight to fix it.
  it("round-trips the Step-1 fulfilment choice", () => {
    storeCreateDraft("camp1", 7, "BOOSTED");
    expect(readCreateDraft()).toEqual({ campaignId: "camp1", step: 7, fulfilment: "BOOSTED" });
  });

  it("omits fulfilment entirely while unset — never a default", () => {
    storeCreateDraft("camp1", 3);
    expect(readCreateDraft()).toEqual({ campaignId: "camp1", step: 3 });
    expect(readCreateDraft()?.fulfilment).toBeUndefined();
  });

  it("rejects a tampered/invalid fulfilment value rather than trusting it", () => {
    window.localStorage.setItem(
      CREATE_KEY,
      JSON.stringify({ campaignId: "camp1", step: 3, fulfilment: "FREE" }),
    );
    expect(readCreateDraft()?.fulfilment).toBeUndefined();
  });
});
