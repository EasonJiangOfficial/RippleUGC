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
  PARTNER_CALL_PARTNER_MARKS_COPY,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  PARTNER_CALL_STEP_TITLE,
  PARTNER_CALL_SURFACE_PATH,
  BOOSTED_EMPTY_ACCOUNTS_COPY,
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
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0,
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
          boostedCampaignsAwaitingCallCount: 1,
          boostedCampaignsMissingAccountCount: 0,
        }).required,
      ).toBe(false);
    },
  );
});

describe("resolvePartnerCallState — who is actually held", () => {
  // `boostedCampaignsMissingAccountCount: 1` — "no accounts attached yet" is
  // modelled as ONE boosted campaign still missing one, not zero missing.
  //
  // ⚠️ RE-KEYED 2026-08-15: `selfAttestedBooked: false` became
  // `boostedCampaignsAwaitingCallCount: 1`. The signal stopped being "has this
  // USER ever attested" (one booking, for life) and became "how many of their
  // boosted campaigns still need a call". The translation throughout this file
  // is exact: `false` ⇒ `1` (one campaign still waiting), `true` ⇒ `0` (none
  // waiting). What that CANNOT express any more — deliberately — is "booked
  // once, therefore everything is covered", which is the whole point. The
  // per-campaign behaviour has its own suite:
  // app/api/creator/partner-call/__tests__/per-campaign-gate.test.ts.
  const configured = { bookingUrlConfigured: true, boostedCampaignsAwaitingCallCount: 1, boostedCampaignsMissingAccountCount: 1 };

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
      boostedCampaignsAwaitingCallCount: 0,
    });
    expect(state.satisfied).toBe(true);
    // `satisfiedBy` exists precisely so a surface can distinguish "they said
    // so" from "we can see it" — a bare boolean would let the UI render an
    // unverifiable claim as a confirmed fact.
    expect(state.satisfiedBy).toBe("self-attested");
  });
});

describe("EXISTING creators are not retroactively locked out", () => {
  it("a boosted-campaign creator whose boosted campaigns ALL already have an account is satisfied without attesting", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0,
    });
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("accounts win over attestation in the reported reason (the stronger evidence)", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 0,
      boostedCampaignsMissingAccountCount: 0,
    });
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("ZERO missing is the ONLY count that holds anyone — even ONE missing keeps the gate up", () => {
    for (const boostedCampaignsMissingAccountCount of [1, 2, 7]) {
      expect(
        resolvePartnerCallState({
          hasBoostedCampaign: true,
          bookingUrlConfigured: true,
          boostedCampaignsAwaitingCallCount: 1,
          boostedCampaignsMissingAccountCount,
        }).satisfied,
      ).toBe(false);
    }
    expect(
      resolvePartnerCallState({
        hasBoostedCampaign: true,
        bookingUrlConfigured: true,
        boostedCampaignsAwaitingCallCount: 1,
        boostedCampaignsMissingAccountCount: 0,
      }).satisfied,
    ).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("FINDING 1 (independent Codex review, 2026-08-14) — campaign A cannot borrow campaign B's state", () => {
  /**
   * The precise question the review asked: "can a creator satisfy the
   * boosted-campaign call requirement for campaign A using state that
   * belongs to campaign B, or to no campaign at all?"
   *
   * Answer, pinned here: NO, not any more. The SECOND correction (see
   * `resolvePartnerCallState`'s docblock) changed the escape hatch from "does
   * ANY boosted campaign of mine have an account" (bug: A's account could
   * satisfy B's requirement) to "are ALL of my boosted campaigns missing
   * nothing" (fixed: B being unset up keeps the count non-zero regardless of
   * A). This block is the direct, named regression test for that finding —
   * `boostedCampaignsMissingAccountCount` is computed by the caller as
   * `COUNT(boosted campaigns with NO live account)`, so "campaign A has an
   * account, campaign B does not" is modelled as `1` (B alone), not `0`.
   */
  it("campaign A already set up, campaign B (the one being gated) is NOT — the count is 1, gate stays up", () => {
    // The caller counts MISSING boosted campaigns. A is set up (contributes
    // 0), B is not (contributes 1) — the aggregate is 1, not 0, precisely
    // because a satisfied campaign cannot cancel out an unsatisfied one.
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true, // true because B (and A) exist
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 1, // B is missing an account
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("only when EVERY boosted campaign (A and B both) has an account does the count reach 0 and satisfy", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0, // neither A nor B is missing one
    });
    expect(state.satisfied).toBe(true);
    expect(state.satisfiedBy).toBe("accounts-already-attached");
  });

  it("'or to no campaign at all' — an unscoped account (campaignId: null) is not modelled as ANY boosted campaign's account, so it cannot zero the count", () => {
    // The caller's query (`connectedAccounts: { none: { disconnectedAt: null } }`
    // on the Campaign relation) only ever counts a campaign as "has an
    // account" via `ConnectedAccount.campaignId` pointing AT that campaign.
    // An account with `campaignId: null` participates in NO campaign's
    // relation, so it can never make a boosted campaign's "missing" count
    // drop — pinned here as: the ONLY way to reach `satisfied: true` is a
    // caller-computed `0`, never inferred from account existence in general.
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      // Even a creator drowning in unscoped/other-campaign accounts is
      // represented here as "1 boosted campaign still missing one" — the
      // signal has no OTHER way to see those accounts as relevant.
      boostedCampaignsMissingAccountCount: 1,
    });
    expect(state.satisfied).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("FINDING 1's .catch() sub-question — what does a zero/error count DO to the gate", () => {
  /**
   * The review asked specifically: does any caller treat a zero-or-error
   * count as "no boosted campaigns, so no call needed"? Traced precisely,
   * caller by caller (lib/creator/onboarding-roadmap.ts,
   * app/api/creator/partner-call/route.ts):
   *
   *   `hasBoostedCampaign`'s query `.catch(() => 0)` → `hasBoostedCampaign:
   *   false` → `required: false`. This IS "no boosted campaigns, so no call
   *   needed" — but it is FAILING CLOSED, not open, and this test proves why:
   *   it is a UX NUDGE ONLY. It never reaches `adminConnectAccountToCampaign`
   *   or `isAdminControlledConnect`, which independently re-read
   *   `Campaign.fulfilment` at the moment a bind is attempted and fail closed
   *   to CREATOR_CONNECTED on THEIR OWN error — so a false `required: false`
   *   here can, at worst, fail to show a card. It can never let a self-serve
   *   OAuth bind land on a campaign the driver can independently prove is
   *   boosted.
   *
   *   `boostedCampaignsMissingAccountCount`'s query `.catch(() => 1)` — the
   *   OPPOSITE direction, asserted below: this is the signal that GRANTS an
   *   escape hatch, so `0` (not an error, but ALSO not what an error may ever
   *   produce) is the one value that must be earned, never assumed.
   */
  it("required:false (from a failed hasBoostedCampaign query) is indistinguishable from 'genuinely no boosted campaigns' — BY DESIGN, because both skip only the nudge", () => {
    const genuinelyNone = resolvePartnerCallState({
      hasBoostedCampaign: false,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0,
    });
    const failedQuery = resolvePartnerCallState({
      // The caller's `.catch(() => 0)` produces this exact same `false` —
      // there is no THIRD "unknown" state this function can express, and
      // that is fine precisely because this predicate never gates the real
      // enforcement (see the describe block docblock).
      hasBoostedCampaign: false,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0,
    });
    expect(failedQuery).toEqual(genuinelyNone);
    expect(failedQuery.required).toBe(false);
  });

  it("a FAILED boostedCampaignsMissingAccountCount query must NEVER be able to produce 0 — the caller's fallback is 1, not 0", () => {
    // This function has no opinion on what a caller passes — the safety
    // property lives in the CALLER's `.catch(() => 1)`, pinned directly at
    // lib/creator/__tests__/onboarding-roadmap-server.test.ts and
    // app/api/creator/partner-call/__tests__/route.test.ts. This test states
    // the CONTRACT `resolvePartnerCallState` relies on: `0` always means
    // "positively confirmed nothing missing", never "we don't know".
    const ifCallerWronglyFellBackToZero = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0, // the WRONG fallback, if a caller used it
    });
    // Demonstrates WHY the caller's fallback direction matters: a 0 here,
    // whether earned or wrongly assumed, satisfies the gate. The caller
    // contract (fallback to 1, never 0) is what keeps this honest — verified
    // at the caller, not knowable from this pure function alone.
    expect(ifCallerWronglyFellBackToZero.satisfied).toBe(true);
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
        boostedCampaignsAwaitingCallCount: 1,
        boostedCampaignsMissingAccountCount: 0,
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
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 1,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE FIX, TWO PASSES (2026-08-14, same day) — the grandfather clause is SCOPED to boosted accounts, AND per-campaign-honest", () => {
  /**
   * BUG 1: the FIRST cut kept `accountCount` GLOBAL (a straight rename of the
   * pre-existing field, campaign-agnostic). Once NORMAL campaigns self-serve
   * OAuth freely — this SAME re-key — almost every returning creator has
   * SOME connected account somewhere, and a global count would satisfy the
   * partner-call gate for a BRAND NEW boosted campaign off an account that
   * has nothing to do with it.
   *
   * BUG 2 (caught by an independent review of the fix for bug 1): scoping to
   * "does ANY boosted campaign of mine have an account" was STILL wrong — a
   * creator with an ALREADY-SET-UP boosted campaign A and a BRAND NEW boosted
   * campaign B would read as satisfied on A's strength, even though B (the
   * one actually being gated) has nothing attached. See the "FINDING 1"
   * describe block above for the direct regression tests; this block covers
   * the bug-1 scenario and the owner's explicit requirement, re-expressed
   * under the CORRECT (bug-2-fixed) query semantics: `0` means "every boosted
   * campaign has an account", not "an account exists somewhere".
   */
  it("a creator with accounts ONLY on a NORMAL campaign, and one brand-new BOOSTED campaign with nothing attached — STILL required", () => {
    // This creator's NORMAL-campaign accounts don't touch the count at all
    // (the caller's query only counts BOOSTED campaigns). Their one boosted
    // campaign has no account yet, so the caller-computed count is 1.
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 1,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("owner requirement: a legacy creator picking WHICH campaign to keep boosted must redo the call for THAT one", () => {
    // Owner, verbatim: "Obviously the one they choose they'll need to reset
    // up the account connections on the call." Modelled as: whichever
    // boosted campaign(s) still lack an account keep the count above 0,
    // regardless of how many OTHER boosted campaigns this creator has
    // already set up.
    const oneStillUnset = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 1,
    });
    expect(oneStillUnset.required).toBe(true);
    expect(oneStillUnset.satisfied).toBe(false);
  });

  it("only when NOTHING is missing does the escape hatch fire — correctly scoped AND correctly per-campaign-honest", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 0,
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

  // RE-EXPRESSED 2026-08-26, not deleted. The invariant used to be "this note
  // must admit the CREATOR is the source" ("you told us"). The creator is no
  // longer the source of anything here — owner: *"on the creator side you cant
  // mark the call as booked from creator side, the admin partner can only do
  // that"* — so the invariant is now "this note must name the PARTNER as the
  // source, and must not hand the tick back to the creator".
  it("the booked note names the partner as the source, never the creator", () => {
    const note = PARTNER_CALL_SELF_ATTESTED_NOTE.toLowerCase();
    expect(note).toContain("partner");
    // It must not re-suggest a creator-side action that no longer exists.
    expect(note).not.toContain("you told us");
    expect(note).not.toContain("i've booked");
    // Still says where the truth comes from, and still never claims a machine
    // verified the booking.
    expect(note).toContain("call");
    for (const forbidden of ["confirmed", "verified", "we can see"]) {
      expect(note.includes(forbidden) && !note.includes("not")).toBe(false);
    }
  });

  it("the creator-facing copy says the partner marks it, and offers no tick", () => {
    const copy = PARTNER_CALL_PARTNER_MARKS_COPY.toLowerCase();
    expect(copy).toContain("partner");
    expect(copy).toContain("book");
    expect(copy).not.toContain("i've booked");
    // Frozen guard: no em dashes anywhere in user-visible copy.
    expect(PARTNER_CALL_PARTNER_MARKS_COPY).not.toContain("\u2014");
    expect(PARTNER_CALL_SELF_ATTESTED_NOTE).not.toContain("\u2014");
  });

  it("the surface path is a PAGE, and the API path is under /api", () => {
    expect(PARTNER_CALL_SURFACE_PATH).toBe("/settings");
    expect(PARTNER_CALL_API_PATH.startsWith("/api/")).toBe(true);
  });

  it("the step title is sentence case", () => {
    expect(PARTNER_CALL_STEP_TITLE).toBe("Book your partner call");
    expect(PARTNER_CALL_STEP_TITLE).not.toBe(PARTNER_CALL_STEP_TITLE.toUpperCase());
  });

  it("boosted empty-accounts copy never tells the creator to connect", () => {
    expect(BOOSTED_EMPTY_ACCOUNTS_COPY.toLowerCase()).not.toContain("connect an account");
    expect(BOOSTED_EMPTY_ACCOUNTS_COPY.toLowerCase()).toContain("partner");
  });
});

describe("trial offer — Settings card visible without a boosted campaign", () => {
  it("a trialing creator with no boosted campaign IS offered the book path", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: false,
      isTrialing: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 0,
      boostedCampaignsMissingAccountCount: 0,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
    expect(state.satisfiedBy).toBeNull();
  });

  it("a trialing creator with no booking URL is still not held (no stuck gate)", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: false,
      isTrialing: true,
      bookingUrlConfigured: false,
      boostedCampaignsAwaitingCallCount: 0,
      boostedCampaignsMissingAccountCount: 0,
    });
    expect(state.required).toBe(false);
    expect(state.satisfied).toBe(true);
  });

  it("isTrialing does not weaken the boosted pre-debit gate", () => {
    const state = resolvePartnerCallState({
      hasBoostedCampaign: true,
      isTrialing: true,
      bookingUrlConfigured: true,
      boostedCampaignsAwaitingCallCount: 1,
      boostedCampaignsMissingAccountCount: 1,
    });
    expect(state.required).toBe(true);
    expect(state.satisfied).toBe(false);
  });
});
