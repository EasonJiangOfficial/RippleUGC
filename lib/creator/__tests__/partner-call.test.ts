/**
 * lib/creator/__tests__/partner-call.test.ts
 *
 * The partner-call gate's whole rule set, tested as PURE functions.
 *
 * ⚠️ RE-KEYED 2026-08-14: the gate used to fire on PLAN TIER
 * (`planNeedsPartnerCall`, PRO/MAX). It now fires on `hasBoostedCampaign` — a
 * fact about the creator's CAMPAIGNS. See lib/creator/partner-call.ts's
 * module header for the full before/after. The describe blocks below that
 * used to assert "PRO/MAX IS held, regardless of campaigns" are INVERTED, not
 * deleted — see "THE LOOSENING" describe block, which asserts the opposite
 * explicitly and pins the historical rule (`planNeedsPartnerCall`) alongside
 * the new one so the flip is a readable diff.
 *
 * Four properties matter more than the rest, and each has its own describe
 * block:
 *   1. `planNeedsPartnerCall` — the OLD, now-unused rule — is still DERIVED
 *      from lib/plan/publish-routing.ts, not copied. Kept as a tombstone.
 *   2. NO BOOKING URL ⇒ NO GATE. A forced step with no destination is a
 *      locked-out user.
 *   3. AN EXISTING CREATOR WITH ACCOUNTS IS NEVER RETROACTIVELY BLOCKED.
 *   4. THE LOOSENING: a boosted-campaign-less creator is NEVER held, however
 *      generous their plan.
 */
import { describe, it, expect } from "vitest";
import {
  PARTNER_CALL_API_PATH,
  PARTNER_CALL_BOOKING_URL_SETTING,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  PARTNER_CALL_STEP_TITLE,
  PARTNER_CALL_SURFACE_PATH,
  planNeedsPartnerCall,
  resolvePartnerCallState,
} from "@/lib/creator/partner-call";
import {
  EXTERNAL_HANDOFF_PLANS,
  PLAN_PUBLISH_ROUTING,
} from "@/lib/plan/publish-routing";
import { PLAN_TIERS, type PlanTier } from "@/lib/plan-tiers";

describe("planNeedsPartnerCall — the OLD rule, kept as a tombstone (unused by the live gate)", () => {
  // DERIVED FROM THE TREE: iterating PLAN_TIERS (the one canonical union)
  // rather than listing "PRO", "MAX" here means a tier added to the product
  // without a decision about the call fails THIS test, instead of silently
  // inheriting "no call needed".
  it.each(PLAN_TIERS)("%s agrees with PLAN_PUBLISH_ROUTING", (plan: PlanTier) => {
    expect(planNeedsPartnerCall(plan)).toBe(
      PLAN_PUBLISH_ROUTING[plan] === "EXTERNAL_HANDOFF",
    );
  });

  it("is exactly the handoff plan set (PRO + MAX today)", () => {
    const needing = PLAN_TIERS.filter(planNeedsPartnerCall);
    expect(needing).toEqual([...EXTERNAL_HANDOFF_PLANS]);
    // Pinned literally as well, so a change to the routing table shows up here
    // as a readable diff and not only as a tautology that re-passes.
    expect(needing).toEqual(["PRO", "MAX"]);
  });

  it("LITE and FREE were NEVER asked, ADMIN never either — unchanged facts, just no longer the gate", () => {
    expect(planNeedsPartnerCall("LITE")).toBe(false);
    expect(planNeedsPartnerCall("FREE")).toBe(false);
    expect(planNeedsPartnerCall("ADMIN")).toBe(false);
  });
});

describe("resolvePartnerCallState — NO BOOKING URL MEANS NO GATE", () => {
  it("a boosted campaign with NO configured URL is not required and is satisfied", () => {
    // THE most dangerous failure mode in this lane: if an unconfigured booking
    // URL produced `required: true, satisfied: false`, every boosted-campaign
    // creator would be held behind a step with nowhere to go the moment an
    // admin blanked the field.
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: false,
      selfAttestedBooked: false,
      boostedCampaignAccountCount: 0,
    });
    expect(state.required).toBe(false);
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBeNull();
  });

  it.each([true, false])(
    "hasBoostedCampaign=%s with no configured URL is never required",
    (hasBoostedCampaign) => {
      expect(
        resolvePartnerCallState({
          hasBoostedCampaign,
          bookingUrlConfigured: false,
          selfAttestedBooked: false,
          boostedCampaignAccountCount: 0,
        }).required,
      ).toBe(false);
    },
  );
});

describe("resolvePartnerCallState — who is actually held", () => {
  const configured = { bookingUrlConfigured: true, selfAttestedBooked: false, boostedCampaignAccountCount: 0 };

  it("a creator with a BOOSTED campaign, no accounts, no attestation IS held", () => {
    const state = resolvePartnerCallState({ ...configured, hasBoostedCampaign: true });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("a creator with NO boosted campaign is never held, even with the URL configured", () => {
    const state = resolvePartnerCallState({ ...configured, hasBoostedCampaign: false });
    expect(state.required).toBe(false);
    expect(state.satisfied).toBe(true);
  });

  it("self-attestation satisfies the gate and is LABELLED as self-attested", () => {
    const state = resolvePartnerCallState({
      ...configured,
      hasBoostedCampaign: true,
      selfAttestedBooked: true,
    });
    expect(state.satisfied).toBe(true);
    // `satisfiedBy` exists precisely so a surface can distinguish "they said
    // so" from "we can see it" — a bare boolean would let the UI render an
    // unverifiable claim as a confirmed fact.
    expect(state.satisfiedBy).toBe("self-attested");
  });
});

describe("EXISTING creators are not retroactively locked out", () => {
  it("a boosted-campaign creator who ALREADY has a connected account is satisfied without attesting", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      boostedCampaignAccountCount: 1,
    });
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("accounts win over attestation in the reported reason (the stronger evidence)", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: true,
      boostedCampaignAccountCount: 3,
    });
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("zero accounts is the ONLY count that holds anyone", () => {
    for (const boostedCampaignAccountCount of [1, 2, 7]) {
      expect(
        resolvePartnerCallState({
          hasBoostedCampaign: true,
          bookingUrlConfigured: true,
          selfAttestedBooked: false,
          boostedCampaignAccountCount,
        }).satisfied,
      ).toBe(true);
    }
    expect(
      resolvePartnerCallState({
        hasBoostedCampaign: true,
        bookingUrlConfigured: true,
        selfAttestedBooked: false,
        boostedCampaignAccountCount: 0,
      }).satisfied,
    ).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE LOOSENING (2026-08-14) — a PRO/MAX creator with no boosted campaign is no longer gated", () => {
  /**
   * ⚠️ INVERTS the pre-2026-08-14 behaviour. The OLD `resolvePartnerCallState`
   * took a `plan` field and computed `required = planNeedsPartnerCall(plan) &&
   * bookingUrlConfigured` — so `plan: "PRO"` alone, with a configured URL, was
   * enough to hold a creator with ZERO campaigns, boosted or not. That code
   * path no longer exists: `PartnerCallSignals` has no `plan` field at all, so
   * a regression back to plan-tier gating is a COMPILE ERROR here, not a
   * silent behaviour change — this test is the belt to that braces.
   */
  it("planNeedsPartnerCall('PRO') is still true (the OLD rule, unchanged)...", () => {
    expect(planNeedsPartnerCall("PRO")).toBe(true);
    expect(planNeedsPartnerCall("MAX")).toBe(true);
  });

  it("...but a PRO/MAX creator with NO boosted campaign is NOT required to book, on the CURRENT rule", () => {
    for (const hasBoostedCampaign of [false]) {
      const state = resolvePartnerCallState({
        hasBoostedCampaign,
        bookingUrlConfigured: true,
        selfAttestedBooked: false,
        boostedCampaignAccountCount: 0,
      });
      expect(state.required).toBe(false);
      expect(state.satisfied).toBe(true);
      expect(state.satisfiedBy).toBeNull();
    }
  });

  it("the loosening only ever ADDS reach — a boosted-campaign creator is exactly as held as before", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      boostedCampaignAccountCount: 0,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE FIX (2026-08-14, same day) — the grandfather clause is SCOPED to boosted accounts, not global", () => {
  /**
   * The bug this closes: the FIRST cut of the re-key kept `accountCount` as a
   * GLOBAL, campaign-agnostic count (a straight rename of the pre-existing
   * field). Once NORMAL campaigns self-serve OAuth freely — this SAME re-key
   * — almost every returning creator has SOME connected account somewhere,
   * and a global count would satisfy the partner-call gate for a BRAND NEW
   * boosted campaign off the strength of an account that has nothing to do
   * with it. `PartnerCallSignals` no longer even HAS an `accountCount` field
   * — only `boostedCampaignAccountCount` — so this is a compile-time
   * guarantee, not just a runtime one, but the scenario is worth pinning at
   * the behavioural level too.
   */
  it("a creator with accounts on a NORMAL campaign is STILL required to book the call for a NEW boosted one", () => {
    // The exact scenario: this creator has live connected accounts (from a
    // NORMAL campaign, self-served, no call needed there) — but ZERO of them
    // are bound to a BOOSTED campaign. `hasBoostedCampaign: true` because
    // they just created one. The grandfather clause must NOT fire on the
    // strength of the NORMAL-campaign accounts.
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      // The caller (lib/creator/onboarding-roadmap.ts) computes this by
      // filtering ConnectedAccount to campaigns matching BOOSTED_CAMPAIGN_WHERE
      // — a NORMAL-campaign account is excluded by construction, so this is
      // correctly 0 even though the creator's GLOBAL account count is > 0.
      boostedCampaignAccountCount: 0,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("owner requirement: a legacy creator picking WHICH campaign to keep boosted must redo the call for it", () => {
    // Owner, verbatim: "Obviously the one they choose they'll need to reset
    // up the account connections on the call." Modelled here as: this
    // creator has accounts bound to campaign A (already boosted, already set
    // up) but is now being asked about campaign B, which just became their
    // chosen boosted campaign and has NOTHING attached yet.
    // `boostedCampaignAccountCount` answers "any boosted campaign of mine",
    // an aggregate the module header documents as a residual, bounded gap —
    // but it must NEVER be satisfied by accounts that are not on a boosted
    // campaign AT ALL, which is what this pins.
    const noBoostedAccountsYet = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      boostedCampaignAccountCount: 0,
    });
    expect(noBoostedAccountsYet.required).toBe(true);
    expect(noBoostedAccountsYet.satisfied).toBe(false);
  });

  it("an account bound to a boosted campaign DOES satisfy it — the escape hatch still works, correctly scoped", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      boostedCampaignAccountCount: 1,
    });
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });
});

describe("the constants the rest of the feature is wired to", () => {
  it("the booking URL comes from a SIBLING setting, never brandCalendlyUrl", () => {
    // brandCalendlyUrl books a BRAND demo and lives in the admin's brand
    // BILLING group. Repointing it at a creator onboarding call would send
    // paying creators into a sales funnel and make the two links impossible to
    // change independently.
    expect(PARTNER_CALL_BOOKING_URL_SETTING).toBe("partnerCallBookingUrl");
    expect(PARTNER_CALL_BOOKING_URL_SETTING).not.toBe("brandCalendlyUrl");
  });

  it("the self-attested note never claims the booking was verified", () => {
    const note = PARTNER_CALL_SELF_ATTESTED_NOTE.toLowerCase();
    expect(note).toContain("you told us");
    for (const forbidden of ["confirmed", "verified", "we can see"]) {
      expect(note.includes(forbidden) && !note.includes("not")).toBe(false);
    }
    // The positive property: it says WHERE the truth actually comes from.
    expect(note).toContain("on the call");
  });

  it("the surface path is a PAGE, and the API path is under /api", () => {
    expect(PARTNER_CALL_SURFACE_PATH).toBe("/settings");
    expect(PARTNER_CALL_API_PATH.startsWith("/api/")).toBe(true);
  });

  it("the step title is sentence case", () => {
    expect(PARTNER_CALL_STEP_TITLE).toBe("Book your partner call");
    expect(PARTNER_CALL_STEP_TITLE).not.toBe(PARTNER_CALL_STEP_TITLE.toUpperCase());
  });
});
