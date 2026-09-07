/**
 * Pure-helper coverage for the JOIN wizard core:
 *   - interpretJoinResponse maps every join HTTP outcome to the right UI phase
 *     (ready / capped / notCreator / error), including the negative branches a
 *     wrong mapping would silently swallow (a 403 cap dead-ending, a 409 opening
 *     the wizard on a non-existent replica).
 *   - isStepReadOnly encodes the ADAPTIVE rule: a brand replica fixes hashtags/
 *     limit/pay (3,4,5), a standalone replica fixes nothing.
 *   - isStepSkipped/resolveVisibleStep encode the ONE step a brand replica
 *     never shows at all: name & color (BASICS_STEP, 2) — owner, 2026-08-14:
 *     "the first step should be choosing whether it's boosted or normal" moved
 *     the always-shown fulfilment choice to step 1, so the brand skip can no
 *     longer be a simple "floor" (it now sits in the MIDDLE of the range).
 *
 * Node env (side-effect-free functions).
 */
import { describe, it, expect } from "vitest";
import {
  JOIN_FIRST_STEP,
  isStepSkipped,
  resolveVisibleStep,
  isStepReadOnly,
  isBrandReplica,
  interpretJoinResponse,
  interpretPreviewResponse,
} from "@/components/campaigns/wizard/join-wizard-core";
import { BASICS_STEP, CONNECT_ACCOUNTS_STEP } from "@/components/campaigns/wizard/create-wizard-core";

describe("join-wizard-core · JOIN_FIRST_STEP", () => {
  it("is 1 — the fulfilment step, always the first VISIBLE step for BOTH cases", () => {
    // INVERTED (was 2, the CASE-A floor, before fulfilment led the wizard).
    // The normal-vs-boosted choice is never brand-owned, so it is never
    // skipped — CASE A's one skip is BASICS_STEP now, not step 1.
    expect(JOIN_FIRST_STEP).toBe(1);
  });
});

describe("join-wizard-core · isStepSkipped / resolveVisibleStep", () => {
  it("CASE A brand-sponsored skips ONLY BASICS_STEP (name & color is brand-owned)", () => {
    expect(isStepSkipped(true, BASICS_STEP)).toBe(true);
    expect(isStepSkipped(true, JOIN_FIRST_STEP)).toBe(false);
    expect(isStepSkipped(true, BASICS_STEP + 1)).toBe(false);
  });

  it("CASE B not-sponsored skips nothing", () => {
    for (const step of [1, 2, 3, 4, 5, 6, 7]) {
      expect(isStepSkipped(false, step)).toBe(false);
    }
  });

  it("resolveVisibleStep walks FORWARD over the skip (Continue from fulfilment lands on hashtags)", () => {
    expect(resolveVisibleStep(BASICS_STEP, true, 1)).toBe(BASICS_STEP + 1);
  });

  it("resolveVisibleStep walks BACKWARD over the skip (Back from hashtags lands on fulfilment)", () => {
    expect(resolveVisibleStep(BASICS_STEP, true, -1)).toBe(BASICS_STEP - 1);
  });

  it("resolveVisibleStep is a no-op for CASE B and for any non-skipped step", () => {
    expect(resolveVisibleStep(BASICS_STEP, false, 1)).toBe(BASICS_STEP);
    expect(resolveVisibleStep(CONNECT_ACCOUNTS_STEP, true, -1)).toBe(CONNECT_ACCOUNTS_STEP);
  });

  it("clamps an out-of-range target before resolving", () => {
    expect(resolveVisibleStep(0, true, 1)).toBe(1);
    expect(resolveVisibleStep(99, true, -1)).toBeGreaterThan(0);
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
  it("CASE A brand-sponsored fixes hashtags/limit/pay (3,4,5) but not fulfilment/connect/review (1,6,7)", () => {
    expect(isStepReadOnly(true, 3)).toBe(true);
    expect(isStepReadOnly(true, 4)).toBe(true);
    expect(isStepReadOnly(true, 5)).toBe(true);
    expect(isStepReadOnly(true, 1)).toBe(false);
    expect(isStepReadOnly(true, 6)).toBe(false);
    expect(isStepReadOnly(true, 7)).toBe(false);
  });

  it("CASE B not-sponsored (standalone OR community) fixes NOTHING — every step editable", () => {
    for (const step of [1, 2, 3, 4, 5, 6, 7]) {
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
