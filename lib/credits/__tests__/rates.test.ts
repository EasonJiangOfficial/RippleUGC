/**
 * The versioned rate table (lib/credits/rates.ts).
 *
 * ═══ WHAT THIS FILE PINS, AND WHY IT WAS INVERTED ══════════════════════════
 * Spec Q1 (2026-07-30) said "1 credit = 1 post + warmup … / 4 credits for
 * editing", and this suite pinned exactly that. The owner's 2026-08-08 pricing
 * ladder replaced it:
 *
 *   "I keep the normal api posting for all plans"
 *   "posting + autowarmup should be coupled together and cost 2 in total and
 *    editing cost 4"
 *
 * So the assertions below were INVERTED rather than deleted, and the inversion
 * is the interesting part:
 *
 *   · "prices a post at exactly 1 credit"  →  a POST is not priceable AT ALL at
 *     the current version, and asking THROWS. The v1 price is still asserted,
 *     against an explicit version, because v1 ledger rows must reprice forever.
 *   · "every registered action in every version has a positive integer price"
 *     →  every action a version DOES price has a positive integer price, and an
 *     action a version does NOT price throws rather than resolving to 0. The old
 *     form asserted a totality that is now false by design; deleting it would
 *     have removed the only proof that an unpriced action is not free.
 */
import { describe, it, expect } from "vitest";
import {
  CREDIT_RATE_VERSION,
  CREDIT_RATE_TABLES,
  creditRateTable,
  priceCredits,
  isBillableAction,
  isCurrentBillableAction,
  BILLABLE_ACTIONS,
  CURRENT_BILLABLE_ACTIONS,
} from "@/lib/credits/rates";
import { UnknownRateVersionError, InvalidCreditEntryError } from "@/lib/credits/errors";

describe("credit rate table — the owner's prices (2026-08-08 ladder)", () => {
  it("prices a PREMIUM post — the partner's coupled warmup+post — at exactly 2 credits", () => {
    expect(priceCredits("PREMIUM_POST", 1)).toBe(2);
  });

  it("prices editing at exactly 4 credits — UNCHANGED by the ladder", () => {
    expect(priceCredits("EDIT", 1)).toBe(4);
  });

  it("⛔ the API posting rail has NO price at all, and asking for one THROWS", () => {
    // THE most important assertion in this file. LITE holds zero credits and is
    // outside the credit system, yet posts 40x/day — so a credit price on API
    // posting would mean LITE could not post. The absence is the product
    // decision, and it must fail LOUD rather than resolve to 0 (free work is the
    // cardinal metering failure) and rather than resolve to 1 (the retired v1
    // price, which would silently re-arm the charge this ladder removed).
    expect(() => priceCredits("POST" as never)).toThrow(InvalidCreditEntryError);
    // Explicitly at the CURRENT version, spelled out, so the throw cannot be
    // mistaken for an unknown-version error.
    expect(() => priceCredits("POST", 1, CREDIT_RATE_VERSION)).toThrow(
      InvalidCreditEntryError,
    );
    // And the message must say "not priced", not "invalid price" — the reader's
    // fix is "do not charge for this", not "correct the number".
    expect(() => priceCredits("POST", 1, CREDIT_RATE_VERSION)).toThrow(
      /is not priced in rate table v2/,
    );
  });

  it("WARMUP IS NOT SEPARATELY PRICED: the premium post is ONE coupled action, not POST + WARMUP", () => {
    // The owner coupled them ("cost 2 IN TOTAL"), and the partner does not sell
    // them apart. Two priced actions summing to 2 would make each independently
    // chargeable — either free work or a charge for nothing.
    expect(isBillableAction("WARMUP")).toBe(false);
    expect(() => priceCredits("WARMUP" as never)).toThrow(InvalidCreditEntryError);
    expect(CURRENT_BILLABLE_ACTIONS).not.toContain("WARMUP");
  });

  it("FAN-OUT DOES NOT MULTIPLY: unitCount counts billable OPERATIONS, so one premium post is 2 credits regardless of how many platforms it fans out to", () => {
    // There is no per-target dimension in the pricing function AT ALL — the
    // only lever is unitCount, which the scheduling layer must set from the
    // number of scheduled post GROUPS, never from PostTarget rows. This test
    // pins the absence of a fan-out multiplier: 1 premium post = 2 credits.
    expect(priceCredits("PREMIUM_POST")).toBe(2);
    expect(priceCredits("PREMIUM_POST", 1)).toBe(2);
    // Five separate premium posts is 10 — five TARGETS of ONE post is still 2,
    // and the caller expresses that by passing unitCount 1 (see debit.test.ts,
    // which proves the idempotency key makes a per-target caller charge once).
    expect(priceCredits("PREMIUM_POST", 5)).toBe(10);
  });

  it("defaults unitCount to 1", () => {
    expect(priceCredits("EDIT")).toBe(4);
  });

  it("scales linearly with unitCount", () => {
    expect(priceCredits("EDIT", 3)).toBe(12);
  });

  it("prices an EXTRA boosted campaign at 50 credits per month", () => {
    expect(priceCredits("BOOSTED_CAMPAIGN", 1)).toBe(50);
  });

  it("⚠️ 50 AND NOT 25: a boosted campaign at cost would be the worst thing a credit can buy", () => {
    // A boosted campaign costs the owner $25/month. Pricing it at 25 credits
    // ($25) is exactly break-even — and because credits are FUNGIBLE, that makes
    // it strictly the worst use of a credit in the whole table: $0 of margin per
    // credit against $0.125 for an edit and $0.40 for a premium post. Pricing
    // the thing the owner most wants sold at zero margin is the trap this pins.
    const CREDIT_CENTS = 100;
    const CAMPAIGN_COST_CENTS_PER_MONTH = 2500;
    const charged = priceCredits("BOOSTED_CAMPAIGN", 1) * CREDIT_CENTS;
    expect(charged).toBe(5000);
    expect(charged - CAMPAIGN_COST_CENTS_PER_MONTH).toBe(2500);
    // Margin PER CREDIT, the comparison that matters when credits are fungible.
    const perCredit = (chargedCents: number, costCents: number, credits: number) =>
      (chargedCents - costCents) / credits;
    expect(perCredit(5000, 2500, 50)).toBe(50); // boosted campaign — the best
    expect(perCredit(200, 120, 2)).toBe(40); // premium post
    expect(perCredit(400, 350, 4)).toBe(12.5); // edit — the worst
    expect(perCredit(2500, 2500, 25)).toBe(0); // …what 25 credits would have been
  });

  it("⚠️ THE 2 IS LOAD-BEARING: at 1 credit a premium post would lose money", () => {
    // The partner charges $0.20 per PLATFORM (~$0.53 a post); a credit is $1.00
    // (lib/credits/cash-value.ts). Encoded so "tidying" the 2 back to 1 turns
    // this red with the reason attached rather than quietly inverting the margin.
    const PARTNER_COST_CENTS_PER_PREMIUM_POST = 120;
    const CREDIT_CENTS = 100;
    const chargedCents = priceCredits("PREMIUM_POST", 1) * CREDIT_CENTS;
    expect(chargedCents).toBeGreaterThan(PARTNER_COST_CENTS_PER_PREMIUM_POST);
    expect(1 * CREDIT_CENTS).toBeLessThan(PARTNER_COST_CENTS_PER_PREMIUM_POST);
  });
});

describe("credit rate table — versioning (a historical charge must stay explainable)", () => {
  it("exposes a current version", () => {
    expect(CREDIT_RATE_VERSION).toBe(2);
  });

  it("every registered version is retrievable by number, so an entry stamped rateVersion=N can always be re-priced", () => {
    for (const table of CREDIT_RATE_TABLES) {
      expect(creditRateTable(table.version)).toEqual(table);
    }
  });

  it("prices against an EXPLICIT historical version, not just the current one", () => {
    // This is the property that keeps a past charge explainable: pass the
    // rateVersion stamped on the ledger entry and get the price that was
    // actually applied, even after the current table changes.
    expect(priceCredits("POST", 1, 1)).toBe(1);
    expect(priceCredits("EDIT", 1, 1)).toBe(4);
  });

  it("⛔ V1 IS UNTOUCHED BY THE LADDER — every v1 ledger row reprices to its ORIGINAL figure", () => {
    // The whole reason a new table is APPENDED rather than edited. Thousands of
    // `CreditLedgerEntry` rows carry `rateVersion: 1` and `action: "POST"`; they
    // were charged 1 credit and must keep reporting 1 credit forever.
    const v1 = creditRateTable(1);
    expect(v1.rates).toEqual({ POST: 1, EDIT: 4 });
    expect(priceCredits("POST", 3, 1)).toBe(3);
    // v2 is a DIFFERENT statement, not a patch on v1.
    expect(creditRateTable(2).rates).toEqual({
      EDIT: 4,
      PREMIUM_POST: 2,
      BOOSTED_CAMPAIGN: 50,
    });
  });

  it("EDIT did NOT move across the version bump — the editor pay rate depends on it", () => {
    // EDITOR_PAY_RATE_CENTS_V3 = 350 is derived as 4 credits - 0.50 retained.
    // If EDIT had moved in v2 that derivation would need a v4 pay rate.
    expect(priceCredits("EDIT", 1, 1)).toBe(priceCredits("EDIT", 1, 2));
  });

  it("refuses an unregistered rate version rather than silently falling back to current", () => {
    expect(() => creditRateTable(999)).toThrow(UnknownRateVersionError);
    expect(() => priceCredits("POST", 1, 999)).toThrow(UnknownRateVersionError);
  });

  it("version numbers are unique and the current version is registered", () => {
    const versions = CREDIT_RATE_TABLES.map((t) => t.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toContain(CREDIT_RATE_VERSION);
  });

  it("the current table is the HIGHEST registered version (a new table must bump, never insert below)", () => {
    expect(CREDIT_RATE_VERSION).toBe(Math.max(...CREDIT_RATE_TABLES.map((t) => t.version)));
  });
});

describe("credit rate table — input validation (fails CLOSED: never price to 0)", () => {
  it("rejects an unknown action instead of pricing it free", () => {
    // The cardinal failure for a metering system: an unpriced action must NOT
    // fall through to 0 credits and deliver free work.
    expect(() => priceCredits("NOT_A_REAL_ACTION" as never)).toThrow(InvalidCreditEntryError);
  });

  it("rejects a non-positive unitCount", () => {
    expect(() => priceCredits("PREMIUM_POST", 0)).toThrow(InvalidCreditEntryError);
    expect(() => priceCredits("PREMIUM_POST", -1)).toThrow(InvalidCreditEntryError);
  });

  it("rejects a fractional unitCount (credits are whole units)", () => {
    expect(() => priceCredits("PREMIUM_POST", 1.5)).toThrow(InvalidCreditEntryError);
  });

  it("every action a version DOES price has a positive integer price", () => {
    // ⬅️ INVERTED, not deleted. It used to iterate BILLABLE_ACTIONS over every
    // table and assert totality. Since v2 the action set is VERSIONED (v1 prices
    // POST, v2 does not), so totality is false BY DESIGN and the old loop would
    // have thrown. What still matters — and what this now checks — is that
    // nothing a table claims to price is priced at 0, a negative, or a fraction.
    for (const table of CREDIT_RATE_TABLES) {
      const priced = Object.keys(table.rates);
      expect(priced.length, `v${table.version} must price something`).toBeGreaterThan(0);
      for (const action of priced) {
        expect(isBillableAction(action), `${action} must be a known action`).toBe(true);
        const rate = priceCredits(action as never, 1, table.version);
        expect(Number.isInteger(rate), `${table.version}/${action} must be an integer`).toBe(true);
        expect(rate, `${table.version}/${action} must be > 0`).toBeGreaterThan(0);
      }
    }
  });

  it("an action a version does NOT price THROWS rather than resolving to 0", () => {
    // The other half of the inverted guard above. Derived from the tree, not
    // hand-listed: for every table, every historically-known action it omits
    // must be unpriceable at that version.
    for (const table of CREDIT_RATE_TABLES) {
      const omitted = BILLABLE_ACTIONS.filter((a) => !(a in table.rates));
      for (const action of omitted) {
        expect(
          () => priceCredits(action, 1, table.version),
          `v${table.version} must refuse to price ${action}`,
        ).toThrow(InvalidCreditEntryError);
      }
    }
    // And the set is not vacuous — v2 really does omit POST, so the loop above
    // is not silently passing over an empty list.
    expect(BILLABLE_ACTIONS.filter((a) => !(a in creditRateTable(2).rates))).toEqual([
      "POST",
    ]);
  });

  it("isBillableAction narrows every action EVER priced; isCurrentBillableAction only today's", () => {
    // The distinction is what lets a v1 ledger row stay repriceable while making
    // a NEW debit for the same action a compile error (DebitCreditsInput.action
    // is CurrentBillableAction).
    expect(isBillableAction("POST")).toBe(true);
    expect(isCurrentBillableAction("POST")).toBe(false);
    expect(isBillableAction("EDIT")).toBe(true);
    expect(isCurrentBillableAction("EDIT")).toBe(true);
    expect(isBillableAction("PREMIUM_POST")).toBe(true);
    expect(isCurrentBillableAction("PREMIUM_POST")).toBe(true);
    expect(isBillableAction("post")).toBe(false);
    expect(isBillableAction("WARMUP")).toBe(false);
  });

  it("CURRENT_BILLABLE_ACTIONS is DERIVED from the current table, never hand-listed", () => {
    expect([...CURRENT_BILLABLE_ACTIONS].sort()).toEqual(
      Object.keys(creditRateTable(CREDIT_RATE_VERSION).rates).sort(),
    );
    expect([...CURRENT_BILLABLE_ACTIONS].sort()).toEqual([
      "BOOSTED_CAMPAIGN",
      "EDIT",
      "PREMIUM_POST",
    ]);
  });
});
