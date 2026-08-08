/**
 * lib/creator/__tests__/partner-call.test.ts
 *
 * The partner-call gate's whole rule set, tested as PURE functions. Three
 * properties matter more than the rest, and each has its own describe block:
 *
 *   1. The tier rule is DERIVED from lib/plan/publish-routing.ts, not copied.
 *      The gate exists because a human publishes for those plans; if the
 *      routing table ever changes, the gate must follow it in the same commit.
 *   2. NO BOOKING URL ⇒ NO GATE. A forced step with no destination is a
 *      locked-out user.
 *   3. AN EXISTING CREATOR WITH ACCOUNTS IS NEVER RETROACTIVELY BLOCKED.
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

describe("planNeedsPartnerCall is the publish-routing rule, not a second copy of it", () => {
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

  it("LITE and FREE are NEVER asked to book — they auto-publish via Post-for-Me", () => {
    // The owner's brief called this out specifically: gating a plan that does
    // not need a partner would be pure obstruction. LITE keeps the Post-for-Me
    // pipeline (spec Q4, verbatim: "for lite it uses postforme still"), FREE is
    // the lapsed-trial/coaching state.
    expect(planNeedsPartnerCall("LITE")).toBe(false);
    expect(planNeedsPartnerCall("FREE")).toBe(false);
    expect(PLAN_PUBLISH_ROUTING.LITE).toBe("AUTO_PUBLISH");
    expect(PLAN_PUBLISH_ROUTING.FREE).toBe("AUTO_PUBLISH");
  });

  it("ADMIN is never asked either (staff keep a testable end-to-end publish path)", () => {
    expect(planNeedsPartnerCall("ADMIN")).toBe(false);
  });
});

describe("resolvePartnerCallState — NO BOOKING URL MEANS NO GATE", () => {
  it("a handoff plan with NO configured URL is not required and is satisfied", () => {
    // THE most dangerous failure mode in this lane: if an unconfigured booking
    // URL produced `required: true, satisfied: false`, every PRO/MAX creator
    // would be held behind a step with nowhere to go the moment an admin
    // blanked the field.
    const state = resolvePartnerCallState({
      plan: "PRO",
      bookingUrlConfigured: false,
      selfAttestedBooked: false,
      accountCount: 0,
    });
    expect(state.required).toBe(false);
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBeNull();
  });

  it.each(PLAN_TIERS)(
    "%s with no configured URL is never required, whatever the plan",
    (plan: PlanTier) => {
      expect(
        resolvePartnerCallState({
          plan,
          bookingUrlConfigured: false,
          selfAttestedBooked: false,
          accountCount: 0,
        }).required,
      ).toBe(false);
    },
  );
});

describe("resolvePartnerCallState — who is actually held", () => {
  const configured = { bookingUrlConfigured: true, selfAttestedBooked: false, accountCount: 0 };

  it("a NEW PRO creator with no accounts and no attestation IS held", () => {
    const state = resolvePartnerCallState({ ...configured, plan: "PRO" });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("a NEW MAX creator is held on the same terms", () => {
    expect(resolvePartnerCallState({ ...configured, plan: "MAX" }).satisfied).toBe(false);
  });

  it.each(["FREE", "LITE", "ADMIN"] as const)(
    "%s is never held even with the URL configured",
    (plan) => {
      const state = resolvePartnerCallState({ ...configured, plan });
      expect(state.required).toBe(false);
      expect(state.satisfied).toBe(true);
    },
  );

  it("self-attestation satisfies the gate and is LABELLED as self-attested", () => {
    const state = resolvePartnerCallState({
      ...configured,
      plan: "PRO",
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
  it("a PRO creator who ALREADY has a connected account is satisfied without attesting", () => {
    const state = resolvePartnerCallState({
      plan: "PRO",
      bookingUrlConfigured: true,
      selfAttestedBooked: false,
      accountCount: 1,
    });
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("accounts win over attestation in the reported reason (the stronger evidence)", () => {
    const state = resolvePartnerCallState({
      plan: "MAX",
      bookingUrlConfigured: true,
      selfAttestedBooked: true,
      accountCount: 3,
    });
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("zero accounts is the ONLY count that holds anyone", () => {
    for (const accountCount of [1, 2, 7]) {
      expect(
        resolvePartnerCallState({
          plan: "PRO",
          bookingUrlConfigured: true,
          selfAttestedBooked: false,
          accountCount,
        }).satisfied,
      ).toBe(true);
    }
    expect(
      resolvePartnerCallState({
        plan: "PRO",
        bookingUrlConfigured: true,
        selfAttestedBooked: false,
        accountCount: 0,
      }).satisfied,
    ).toBe(false);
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
