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

  // Owner, 2026-08-14: "if I refresh mid creating campaign it should store my
  // answers and remember which step i was at" — including BEFORE the
  // campaign exists (Step 1 fulfilment / Step 2 name & color, never
  // submitted). `campaignId: null` is the pre-creation marker: there is
  // nothing to re-fetch or validate ownership of yet.
  it("round-trips a PRE-creation draft (campaignId: null)", () => {
    storeCreateDraft(null, 2, "NORMAL", { basicsDraft: { name: "Draft Name", color: "#111111" } });
    expect(readCreateDraft()).toEqual({
      campaignId: null,
      step: 2,
      fulfilment: "NORMAL",
      basicsDraft: { name: "Draft Name", color: "#111111" },
    });
  });

  it("round-trips the current-step live draft (hashtags/daily-limit), and omits it when absent", () => {
    storeCreateDraft("camp1", 3, "NORMAL", { stepDraft: { defaultHashtags: "#a #b" } });
    expect(readCreateDraft()?.stepDraft).toEqual({ defaultHashtags: "#a #b" });

    storeCreateDraft("camp1", 4, "NORMAL", { stepDraft: { dailyVideos: 5 } });
    expect(readCreateDraft()?.stepDraft).toEqual({ dailyVideos: 5 });

    // A later call with no stepDraft (e.g. goToStep leaving the step behind)
    // must not leave the PREVIOUS step's stale value sitting in storage —
    // every write REPLACES the whole record.
    storeCreateDraft("camp1", 5, "NORMAL");
    expect(readCreateDraft()?.stepDraft).toBeUndefined();
  });

  it("rejects a malformed basicsDraft/stepDraft rather than trusting them", () => {
    window.localStorage.setItem(
      CREATE_KEY,
      JSON.stringify({
        campaignId: "camp1",
        step: 2,
        basicsDraft: { name: 5, color: null },
        stepDraft: { defaultHashtags: 123, dailyVideos: "five" },
      }),
    );
    const draft = readCreateDraft();
    expect(draft?.basicsDraft).toBeUndefined();
    expect(draft?.stepDraft).toBeUndefined();
  });

  it("an empty stepDraft object round-trips as absent (never a phantom key)", () => {
    storeCreateDraft("camp1", 3, "NORMAL", { stepDraft: {} });
    expect(readCreateDraft()?.stepDraft).toBeUndefined();
  });

  // Owner, 2026-08-26: a UGC deal in the middle of creation must not exist as
  // a row. The answers to steps 3-5 therefore live HERE until the wizard
  // reaches the connect step — a refresh must not lose them, and a tampered
  // bag must not be trusted.
  it("round-trips the buffered pre-creation answers, and omits them when empty", () => {
    storeCreateDraft(null, 5, "NORMAL", {
      basicsDraft: { name: "Buffered", color: "#111111" },
      pending: { defaultHashtags: "#a", dailyVideos: 6 },
    });
    expect(readCreateDraft()).toEqual({
      campaignId: null,
      step: 5,
      fulfilment: "NORMAL",
      basicsDraft: { name: "Buffered", color: "#111111" },
      pending: { defaultHashtags: "#a", dailyVideos: 6 },
    });

    storeCreateDraft(null, 5, "NORMAL", { pending: {} });
    expect(readCreateDraft()?.pending).toBeUndefined();

    // Once the row exists the buffer is empty and must not linger.
    storeCreateDraft("camp1", 6, "NORMAL");
    expect(readCreateDraft()?.pending).toBeUndefined();
  });

  it("rejects a non-object pending bag rather than trusting it", () => {
    window.localStorage.setItem(
      CREATE_KEY,
      JSON.stringify({ campaignId: null, step: 4, pending: "everything" }),
    );
    expect(readCreateDraft()?.pending).toBeUndefined();
  });
});
