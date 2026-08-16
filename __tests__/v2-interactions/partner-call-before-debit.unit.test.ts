/**
 * Partner-call gate before the 50-credit debit.
 *
 * Owner: a booked partner call is required for EVERY new boosted campaign,
 * and the gate must sit BEFORE the 50-credit charge.
 *
 * `resolvePartnerCallState` and `quoteCampaignBoost` are the two public
 * helpers a caller must compose. An unsatisfied gate plus a payable quote
 * is not a debit — the quote still names the price so the UI can show it.
 */
import { describe, expect, it } from "vitest";

import {
  resolvePartnerCallState,
  type PartnerCallSignals,
} from "@/lib/creator/partner-call";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  quoteCampaignBoost,
} from "@/lib/plan/boosted-campaigns";

function signals(over: Partial<PartnerCallSignals> = {}): PartnerCallSignals {
  return {
    hasBoostedCampaign: true,
    bookingUrlConfigured: true,
    selfAttestedBooked: false,
    boostedCampaignsMissingAccountCount: 1,
    ...over,
  };
}

/** The debit is legal only when the call gate is satisfied (or not required). */
function mayDebitBoost(args: {
  call: ReturnType<typeof resolvePartnerCallState>;
  quote: ReturnType<typeof quoteCampaignBoost>;
}): boolean {
  if (!args.quote.eligible) return false;
  if (args.call.required && !args.call.satisfied) return false;
  return true;
}

describe("unsatisfied partner call outranks a payable 50-credit quote", () => {
  it("a new boosted campaign with no attestation and a missing account cannot debit", () => {
    const call = resolvePartnerCallState(signals());
    const quote = quoteCampaignBoost("PRO", 1);
    expect(call.required).toBe(true);
    expect(call.satisfied).toBe(false);
    expect(quote.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(mayDebitBoost({ call, quote })).toBe(false);
  });

  it("self-attestation unlocks the debit; the quote is unchanged", () => {
    const blocked = resolvePartnerCallState(signals());
    const ready = resolvePartnerCallState(signals({ selfAttestedBooked: true }));
    const quote = quoteCampaignBoost("MAX", 3);
    expect(quote.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(mayDebitBoost({ call: blocked, quote })).toBe(false);
    expect(mayDebitBoost({ call: ready, quote })).toBe(true);
    expect(ready.satisfiedBy).toBe("self-attested");
  });

  it("every boosted campaign already having an account also unlocks the debit", () => {
    const call = resolvePartnerCallState(
      signals({ boostedCampaignsMissingAccountCount: 0, selfAttestedBooked: false }),
    );
    const quote = quoteCampaignBoost("PRO", 1);
    expect(call.satisfiedBy).toBe("accounts-already-attached");
    expect(mayDebitBoost({ call, quote })).toBe(true);
  });

  it("one sibling campaign set up does NOT satisfy a new campaign that still needs the call", () => {
    const call = resolvePartnerCallState(
      signals({ boostedCampaignsMissingAccountCount: 1, selfAttestedBooked: false }),
    );
    expect(call.required).toBe(true);
    expect(call.satisfied).toBe(false);
    expect(mayDebitBoost({ call, quote: quoteCampaignBoost("MAX", 3) })).toBe(false);
  });
});

describe("the gate is absent when it cannot be completed", () => {
  it("no booking URL ⇒ not required ⇒ a payable quote may debit (no locked-out user)", () => {
    const call = resolvePartnerCallState(signals({ bookingUrlConfigured: false }));
    expect(call.required).toBe(false);
    expect(call.satisfied).toBe(true);
    expect(mayDebitBoost({ call, quote: quoteCampaignBoost("PRO", 1) })).toBe(true);
  });

  it("no boosted campaign yet ⇒ the first-boost quote is still gated by plan, not by the call", () => {
    const call = resolvePartnerCallState(signals({ hasBoostedCampaign: false }));
    const quote = quoteCampaignBoost("PRO", 0);
    expect(call.required).toBe(false);
    expect(quote.chargeCredits).toBe(0);
    expect(mayDebitBoost({ call, quote })).toBe(true);
  });

  it("LITE is ineligible — the call gate must not be the thing that refuses them", () => {
    const call = resolvePartnerCallState(signals({ hasBoostedCampaign: false }));
    const quote = quoteCampaignBoost("LITE", 0);
    expect(quote.eligible).toBe(false);
    expect(mayDebitBoost({ call, quote })).toBe(false);
  });
});

describe("included vs paid slots — the call sits in front of BOTH", () => {
  it("an unsatisfied call blocks a FREE included boost as well as a paid extra", () => {
    const call = resolvePartnerCallState(signals());
    expect(mayDebitBoost({ call, quote: quoteCampaignBoost("PRO", 0) })).toBe(false);
    expect(mayDebitBoost({ call, quote: quoteCampaignBoost("PRO", 1) })).toBe(false);
  });
});
