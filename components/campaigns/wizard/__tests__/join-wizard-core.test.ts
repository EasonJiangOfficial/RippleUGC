/**
 * Pure-helper coverage for the JOIN wizard core:
 *   - interpretJoinResponse maps every join HTTP outcome to the right UI phase
 *     (ready / capped / notCreator / error), including the negative branches a
 *     wrong mapping would silently swallow (a 403 cap dead-ending, a 409 opening
 *     the wizard on a non-existent replica).
 *   - isStepReadOnly encodes the ADAPTIVE rule: a brand replica fixes steps 2-4,
 *     a standalone replica fixes nothing.
 *
 * Node env (side-effect-free functions).
 */
import { describe, it, expect } from "vitest";
import {
  JOIN_FIRST_STEP,
  joinFirstStep,
  isStepReadOnly,
  isBrandReplica,
  interpretJoinResponse,
  interpretPreviewResponse,
} from "@/components/campaigns/wizard/join-wizard-core";

describe("join-wizard-core · JOIN_FIRST_STEP", () => {
  it("is 2 — CASE A's first step / the pre-load fallback", () => {
    expect(JOIN_FIRST_STEP).toBe(2);
  });
});

describe("join-wizard-core · joinFirstStep", () => {
  it("CASE A brand-sponsored → 2 (step 1 name/color is brand-owned, skipped)", () => {
    expect(joinFirstStep(true)).toBe(2);
  });
  it("CASE B not-sponsored (standalone OR community) → 1 (step 1 shown, editable)", () => {
    expect(joinFirstStep(false)).toBe(1);
  });
});

describe("join-wizard-core · interpretJoinResponse", () => {
  it("201 created with a campaignId → ready on that replica", () => {
    expect(
      interpretJoinResponse(true, 201, { campaignId: "camp-1", message: "Joined" }),
    ).toEqual({ kind: "ready", campaignId: "camp-1" });
  });

  it("200 already-linked with a campaignId → ready on that replica", () => {
    expect(
      interpretJoinResponse(true, 200, { campaignId: "camp-2" }),
    ).toEqual({ kind: "ready", campaignId: "camp-2" });
  });

  it("a 2xx with NO campaignId is an error, never a wizard on an unknown row", () => {
    const out = interpretJoinResponse(true, 200, { message: "ok" });
    expect(out.kind).toBe("error");
  });

  it("403 { upgradeRequired: true } → capped (never a dead-end)", () => {
    expect(
      interpretJoinResponse(false, 403, {
        error: "Campaign limit reached.",
        upgradeRequired: true,
      }),
    ).toEqual({ kind: "capped" });
  });

  it("403 WITHOUT upgradeRequired → notCreator, carrying the server message", () => {
    const out = interpretJoinResponse(false, 403, {
      error: "Only creator accounts can join a brand campaign.",
    });
    expect(out).toEqual({
      kind: "notCreator",
      message: "Only creator accounts can join a brand campaign.",
    });
  });

  it("409 name-conflict → error (wizard must NOT open), carrying the message", () => {
    const out = interpretJoinResponse(false, 409, {
      error: "You already have a campaign with this name linked to another brand.",
    });
    expect(out).toEqual({
      kind: "error",
      message:
        "You already have a campaign with this name linked to another brand.",
    });
  });

  it("404 master-gone / own-campaign → error with the server message", () => {
    const out = interpretJoinResponse(false, 404, {
      error: "This campaign is no longer active.",
    });
    expect(out).toEqual({
      kind: "error",
      message: "This campaign is no longer active.",
    });
  });

  it("a bodyless 500 → error with a safe default (no crash on null body)", () => {
    const out = interpretJoinResponse(false, 500, null);
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.message.length).toBeGreaterThan(0);
  });

  // R2 #6: a 400 field-validation failure returns `error` as a zod fieldErrors
  // OBJECT ({ field: string[] }), not a string. The old string-only extraction
  // dropped it → generic retry copy. The wizard must surface WHICH field to fix.
  it("400 with a zod fieldErrors OBJECT → error carrying the concrete field message", () => {
    const out = interpretJoinResponse(false, 400, {
      error: {
        cpmTiers: ["Duplicate views thresholds are not allowed"],
        defaultHashtags: ["Maximum 5 hashtags allowed"],
      },
    });
    expect(out.kind).toBe("error");
    if (out.kind === "error") {
      // Both concrete messages are surfaced — never the generic default.
      expect(out.message).toContain("Duplicate views thresholds are not allowed");
      expect(out.message).toContain("Maximum 5 hashtags allowed");
      expect(out.message).not.toContain("Please try again");
    }
  });

  it("400 with an EMPTY fieldErrors object → falls back to the safe default", () => {
    const out = interpretJoinResponse(false, 400, { error: {} });
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.message.length).toBeGreaterThan(0);
  });

  it("400 with a STRING error (e.g. PAY_INVALID) → carries that message verbatim", () => {
    const out = interpretJoinResponse(false, 400, {
      error:
        "Choose either view bonuses or CPM pay, not both. One bonus type per campaign for now.",
    });
    expect(out).toEqual({
      kind: "error",
      message:
        "Choose either view bonuses or CPM pay, not both. One bonus type per campaign for now.",
    });
  });
});

describe("join-wizard-core · isBrandReplica", () => {
  it("brandSponsored true → true (CASE A)", () => {
    expect(isBrandReplica(true)).toBe(true);
  });
  it("brandSponsored false → false (CASE B — standalone OR community)", () => {
    expect(isBrandReplica(false)).toBe(false);
  });
});

describe("join-wizard-core · isStepReadOnly", () => {
  it("CASE A brand-sponsored fixes hashtags/limit/pay (2,3,4) but not accounts/review (5,6)", () => {
    expect(isStepReadOnly(true, 2)).toBe(true);
    expect(isStepReadOnly(true, 3)).toBe(true);
    expect(isStepReadOnly(true, 4)).toBe(true);
    expect(isStepReadOnly(true, 5)).toBe(false);
    expect(isStepReadOnly(true, 6)).toBe(false);
  });

  it("CASE B not-sponsored (standalone OR community) fixes NOTHING — every step editable", () => {
    for (const step of [2, 3, 4, 5, 6]) {
      expect(isStepReadOnly(false, step)).toBe(false);
    }
  });
});

describe("join-wizard-core · interpretPreviewResponse — brandSponsored", () => {
  // parseWizardCampaign needs at least id + name to succeed.
  const base = { id: "master-a", name: "Acme Open" };

  it("brand-linked master WITH brandSponsored:true → ready, brandSponsored true (locked)", () => {
    const out = interpretPreviewResponse(true, 200, {
      ...base,
      brandId: "brand-7",
      brandSponsored: true,
    });
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") expect(out.brandSponsored).toBe(true);
  });

  it("COMMUNITY-org master (brandId set) WITH brandSponsored:false → ready, brandSponsored false (editable)", () => {
    const out = interpretPreviewResponse(true, 200, {
      ...base,
      brandId: "community-org-1",
      brandSponsored: false,
    });
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") expect(out.brandSponsored).toBe(false);
  });

  it("FAIL CLOSED: a brand-linked master with NO brandSponsored flag → sponsored (locked)", () => {
    const out = interpretPreviewResponse(true, 200, {
      ...base,
      brandId: "brand-7",
    });
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") expect(out.brandSponsored).toBe(true);
  });

  it("a STANDALONE master (brandId null) → never sponsored, even with no flag", () => {
    const out = interpretPreviewResponse(true, 200, { ...base, brandId: null });
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") expect(out.brandSponsored).toBe(false);
  });
});
