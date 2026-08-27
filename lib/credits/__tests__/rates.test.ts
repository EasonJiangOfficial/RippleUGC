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
 *     →  every action a version DOES price has a positive HALF-CREDIT-MULTIPLE
 *     price (integer OR a clean .5), and an action a version does NOT price
 *     throws rather than resolving to 0. The old form asserted a totality that
 *     is now false by design; deleting it would have removed the only proof
 *     that an unpriced action is not free.
 *
 * ═══ 2026-08-12: PER-PLATFORM PREMIUM POST PRICING (RATE TABLE V3) ═════════
 * Owner: "0.5 credits for each platform so when they de-select platforms to
 * post on, it charges them less." Implemented LITERALLY — 0.5 credits per
 * platform target, at the SAME $1.00 cash value a credit always had. Credits
 * moved from Postgres `Int` to `Decimal` (see rates.ts's header) so 0.5 is an
 * exact, native value rather than something that needed rounding away.
 * `PREMIUM_POST` at v2 (2 credits, flat) is UNCHANGED and re-asserted below,
 * pinned against an explicit version, exactly like v1's `POST`. `EDIT` and
 * `BOOSTED_CAMPAIGN` did not move AT ALL across v2 → v3 — this is a genuinely
 * narrow change, not a redenomination.
 */
import { describe, it, expect } from "vitest";
import {
  CREDIT_RATE_VERSION,
  CREDIT_RATE_TABLES,
  creditRateTable,
  priceCredits,
  isBillableAction,
  isCurrentBillableAction,
  isHalfCreditMultiple,
  BILLABLE_ACTIONS,
  CURRENT_BILLABLE_ACTIONS,
} from "@/lib/credits/rates";
import { UnknownRateVersionError, InvalidCreditEntryError } from "@/lib/credits/errors";

describe("credit rate table — the owner's prices (v3, 2026-08-12 per-platform premium post pricing)", () => {
  it("prices a PREMIUM post at 0.5 credits PER PLATFORM TARGET — 1/2/3/4 platforms price to 0.5/1/1.5/2 credits", () => {
    // ⬅️ THE FEATURE. Deselecting platforms must charge less, linearly, with no
    // flat component. 4 platforms — the ceiling — costs EXACTLY v2's flat 2.
    expect(priceCredits("PREMIUM_POST", 1)).toBe(0.5);
    expect(priceCredits("PREMIUM_POST", 2)).toBe(1);
    expect(priceCredits("PREMIUM_POST", 3)).toBe(1.5);
    expect(priceCredits("PREMIUM_POST", 4)).toBe(2);
  });

  it("prices editing at exactly 4 credits — UNCHANGED across v2 → v3", () => {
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
      /is not priced in rate table v3/,
    );
  });

  it("WARMUP IS NOT SEPARATELY PRICED: the premium post is ONE coupled action, not POST + WARMUP", () => {
    // The owner coupled posting and autowarmup, and the partner does not sell
    // them apart. Two priced actions would make each independently chargeable —
    // either free work or a charge for nothing. Still true per-platform: a
    // platform target buys warmup+post together, not warmup alone.
    expect(isBillableAction("WARMUP")).toBe(false);
    expect(() => priceCredits("WARMUP" as never)).toThrow(InvalidCreditEntryError);
    expect(CURRENT_BILLABLE_ACTIONS).not.toContain("WARMUP");
  });

  it("PREMIUM_POST MULTIPLIES BY PLATFORM (inverted from v2's flat charge) — EDIT and BOOSTED_CAMPAIGN still do not", () => {
    // v3 flips the v2 invariant for PREMIUM_POST specifically. `unitCount` is
    // now the number of PostTarget rows (platforms), not post GROUPS — see
    // rates.ts's "FAN-OUT" section for exactly which actions multiply.
    expect(priceCredits("PREMIUM_POST", 5)).toBe(2.5);
    // EDIT: one edit request is one charge, however many platforms the edited
    // video eventually posts to. unitCount here counts edit OPERATIONS.
    expect(priceCredits("EDIT", 1)).toBe(4);
    expect(priceCredits("EDIT", 3)).toBe(12);
    // BOOSTED_CAMPAIGN: priced per campaign per month, not per platform.
    expect(priceCredits("BOOSTED_CAMPAIGN", 1)).toBe(30);
  });

  it("defaults unitCount to 1", () => {
    expect(priceCredits("EDIT")).toBe(4);
    expect(priceCredits("PREMIUM_POST")).toBe(0.5);
  });

  it("scales linearly with unitCount", () => {
    expect(priceCredits("EDIT", 3)).toBe(12);
  });

  it("prices an EXTRA boosted campaign at 30 credits per month", () => {
    // Owner ruling 2026-08-26: "for extra boosted campaigns make it 30".
    // Was 50. The v2 figure is frozen at 50 below — see the history tests.
    expect(priceCredits("BOOSTED_CAMPAIGN", 1)).toBe(30);
  });

  it("⚠️ ABOVE COST, NEVER AT IT: a boosted campaign at 25 would be the worst thing a credit can buy", () => {
    // A boosted campaign costs the owner $25/month. Pricing it AT 25 credits
    // ($25 at $1.00/credit) is exactly break-even — and because credits are
    // FUNGIBLE, that makes it strictly the worst use of a credit in the table.
    // Pricing the thing the owner most wants sold at zero margin is the trap
    // this pins, and the floor it pins is the COST, not any particular price.
    //
    // The price moved 50 → 30 on 2026-08-26 (owner: "for extra boosted
    // campaigns make it 30"). That is a deliberate thinning of the margin, so
    // this test now asserts the invariant rather than the figure: still above
    // cost, and no longer the best-margin thing to sell.
    const CREDIT_CENTS = 100;
    const CAMPAIGN_COST_CENTS_PER_MONTH = 2500;
    const credits = priceCredits("BOOSTED_CAMPAIGN", 1);
    const charged = credits * CREDIT_CENTS;

    expect(credits).toBe(30);
    expect(charged).toBeGreaterThan(CAMPAIGN_COST_CENTS_PER_MONTH);
    expect(charged - CAMPAIGN_COST_CENTS_PER_MONTH).toBe(500); // $5/month

    // Margin PER CREDIT, the comparison that matters when credits are fungible.
    const perCredit = (chargedCents: number, costCents: number, c: number) =>
      (chargedCents - costCents) / c;
    const boosted = perCredit(charged, CAMPAIGN_COST_CENTS_PER_MONTH, credits);
    const premiumPost = perCredit(50, 20, 0.5);
    const edit = perCredit(400, 350, 4);

    expect(boosted).toBeCloseTo(16.67, 1); // was 50 at the old price
    expect(premiumPost).toBe(60);
    expect(edit).toBe(12.5);

    // The ordering CHANGED with the price and that is the point worth pinning:
    // boosted is now mid-table, not the best thing to sell.
    expect(boosted).toBeLessThan(premiumPost);
    expect(boosted).toBeGreaterThan(edit);
    expect(perCredit(2500, 2500, 25)).toBe(0); // …what break-even would be
  });

  it("⚠️ THE PER-PLATFORM RATE IS LOAD-BEARING: a CONSTANT 60% margin at every fan-out", () => {
    // The partner charges $0.20 per PLATFORM; a credit is $1.00
    // (lib/credits/cash-value.ts, unchanged). Unlike v2's flat charge, margin
    // no longer depends on fan-out — 1 platform and 4 platforms both return 60%.
    const PARTNER_COST_CENTS_PER_PLATFORM = 20;
    const CREDIT_CENTS = 100;
    for (const platforms of [1, 2, 3, 4]) {
      const chargedCents = priceCredits("PREMIUM_POST", platforms) * CREDIT_CENTS;
      const costCents = platforms * PARTNER_COST_CENTS_PER_PLATFORM;
      expect(chargedCents).toBe(platforms * 50);
      expect((chargedCents - costCents) / chargedCents).toBeCloseTo(0.6, 5);
    }
    // And the 4-platform ceiling costs EXACTLY v2's flat price — nobody who
    // already posts everywhere pays a cent more under v3.
    expect(priceCredits("PREMIUM_POST", 4)).toBe(priceCredits("PREMIUM_POST", 1, 2));
  });
});

describe("isHalfCreditMultiple", () => {
  it("accepts 0.5 and every other clean half-credit value", () => {
    expect(isHalfCreditMultiple(0.5)).toBe(true);
    expect(isHalfCreditMultiple(1)).toBe(true);
    expect(isHalfCreditMultiple(1.5)).toBe(true);
    expect(isHalfCreditMultiple(2)).toBe(true);
    expect(isHalfCreditMultiple(0)).toBe(true);
    expect(isHalfCreditMultiple(-0.5)).toBe(true);
    expect(isHalfCreditMultiple(100.5)).toBe(true);
  });

  it("rejects anything that is not a multiple of 0.5", () => {
    expect(isHalfCreditMultiple(0.3)).toBe(false);
    expect(isHalfCreditMultiple(0.25)).toBe(false);
    expect(isHalfCreditMultiple(1.1)).toBe(false);
    expect(isHalfCreditMultiple(0.1 + 0.2)).toBe(false); // 0.30000000000000004
    expect(isHalfCreditMultiple(Number.NaN)).toBe(false);
    expect(isHalfCreditMultiple(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("credit rate table — versioning (a historical charge must stay explainable)", () => {
  it("exposes a current version", () => {
    expect(CREDIT_RATE_VERSION).toBe(3);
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
    expect(priceCredits("PREMIUM_POST", 1, 2)).toBe(2);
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

  it("⛔ V2 IS UNTOUCHED BY V3 — every v2 ledger row reprices to its ORIGINAL flat figure", () => {
    // The same discipline, one table later: a v2 PREMIUM_POST row was charged 2
    // credits FLAT (not per platform) and must keep reporting that forever, even
    // though v3 changed the SHAPE of the price (flat → per-platform).
    expect(priceCredits("PREMIUM_POST", 1, 2)).toBe(2);
    expect(priceCredits("EDIT", 1, 2)).toBe(4);
    expect(priceCredits("BOOSTED_CAMPAIGN", 1, 2)).toBe(50);
    // v3 changed PREMIUM_POST only — EDIT and BOOSTED_CAMPAIGN are IDENTICAL to
    // v2's, re-stated rather than inherited (see rates.ts).
    expect(creditRateTable(3).rates).toEqual({
      EDIT: 4,
      PREMIUM_POST: 0.5,
      BOOSTED_CAMPAIGN: 30,
    });
  });

  it("EDIT did not move across v2 → v3; BOOSTED_CAMPAIGN did, and v2 keeps its own figure", () => {
    expect(priceCredits("EDIT", 1, 2)).toBe(priceCredits("EDIT", 1, 3));

    // BOOSTED_CAMPAIGN moved 50 → 30 (owner, 2026-08-26). The versioned table
    // exists exactly so that change cannot reach a v2 ledger row: an invoice
    // already raised at 50 must still reprice to 50 forever.
    expect(priceCredits("BOOSTED_CAMPAIGN", 1, 2)).toBe(50);
    expect(priceCredits("BOOSTED_CAMPAIGN", 1, 3)).toBe(30);
    expect(priceCredits("BOOSTED_CAMPAIGN", 1, 2)).not.toBe(
      priceCredits("BOOSTED_CAMPAIGN", 1, 3),
    );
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

  it("rejects a fractional unitCount (platforms/edits/campaigns are whole units — only the PRICE may be a half-credit)", () => {
    expect(() => priceCredits("PREMIUM_POST", 1.5)).toThrow(InvalidCreditEntryError);
  });

  it("every action a version DOES price has a positive half-credit-multiple price", () => {
    // ⬅️ INVERTED, not deleted. It used to iterate BILLABLE_ACTIONS over every
    // table and assert totality. Since v2 the action set is VERSIONED (v1 prices
    // POST, v2 does not), so totality is false BY DESIGN and the old loop would
    // have thrown. What still matters — and what this now checks — is that
    // nothing a table claims to price is priced at 0, a negative, or an
    // arbitrary (non-half-credit) fraction.
    for (const table of CREDIT_RATE_TABLES) {
      const priced = Object.keys(table.rates);
      expect(priced.length, `v${table.version} must price something`).toBeGreaterThan(0);
      for (const action of priced) {
        expect(isBillableAction(action), `${action} must be a known action`).toBe(true);
        const rate = priceCredits(action as never, 1, table.version);
        expect(
          isHalfCreditMultiple(rate),
          `${table.version}/${action} must be a half-credit multiple`,
        ).toBe(true);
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
