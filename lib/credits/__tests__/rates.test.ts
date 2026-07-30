/**
 * The versioned rate table (lib/credits/rates.ts).
 *
 * Spec Q1, verbatim: "1 credit = 1 post + warmup across all posting platforms /
 * 4 credits for editing". The point of a TABLE rather than scattered literals is
 * that spec Q1 leaves the action set genuinely open (research asks?
 * transcription? thumbnail heal? standalone warmup?), so a new billable action
 * must be priceable WITHOUT a schema change — and an old charge must stay
 * explainable after a price change.
 */
import { describe, it, expect } from "vitest";
import {
  CREDIT_RATE_VERSION,
  CREDIT_RATE_TABLES,
  creditRateTable,
  priceCredits,
  isBillableAction,
  BILLABLE_ACTIONS,
} from "@/lib/credits/rates";
import { UnknownRateVersionError, InvalidCreditEntryError } from "@/lib/credits/errors";

describe("credit rate table — the owner's prices", () => {
  it("prices a post (INCLUDING warmup) at exactly 1 credit", () => {
    expect(priceCredits("POST", 1)).toBe(1);
  });

  it("prices editing at exactly 4 credits", () => {
    expect(priceCredits("EDIT", 1)).toBe(4);
  });

  it("FAN-OUT DOES NOT MULTIPLY: unitCount counts billable OPERATIONS, so one post is 1 credit regardless of how many platforms it fans out to", () => {
    // There is no per-target dimension in the pricing function AT ALL — the
    // only lever is unitCount, which the scheduling layer must set from the
    // number of scheduled post GROUPS, never from PostTarget rows. This test
    // pins the absence of a fan-out multiplier: 1 post = 1 credit, full stop.
    expect(priceCredits("POST")).toBe(1);
    expect(priceCredits("POST", 1)).toBe(1);
    // Five separate posts is 5 — five TARGETS of ONE post is still 1, and the
    // caller expresses that by passing unitCount 1 (see debit.test.ts, which
    // proves the idempotency key makes a per-target caller charge once anyway).
    expect(priceCredits("POST", 5)).toBe(5);
  });

  it("defaults unitCount to 1", () => {
    expect(priceCredits("EDIT")).toBe(4);
  });

  it("scales linearly with unitCount", () => {
    expect(priceCredits("EDIT", 3)).toBe(12);
  });
});

describe("credit rate table — versioning (a historical charge must stay explainable)", () => {
  it("exposes a current version", () => {
    expect(CREDIT_RATE_VERSION).toBe(1);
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
    expect(() => priceCredits("POST", 0)).toThrow(InvalidCreditEntryError);
    expect(() => priceCredits("POST", -1)).toThrow(InvalidCreditEntryError);
  });

  it("rejects a fractional unitCount (credits are whole units)", () => {
    expect(() => priceCredits("POST", 1.5)).toThrow(InvalidCreditEntryError);
  });

  it("every registered action in every version has a positive integer price", () => {
    for (const table of CREDIT_RATE_TABLES) {
      for (const action of BILLABLE_ACTIONS) {
        const rate = table.rates[action];
        expect(Number.isInteger(rate), `${table.version}/${action} must be an integer`).toBe(true);
        expect(rate, `${table.version}/${action} must be > 0`).toBeGreaterThan(0);
      }
    }
  });

  it("isBillableAction narrows only real actions", () => {
    expect(isBillableAction("POST")).toBe(true);
    expect(isBillableAction("EDIT")).toBe(true);
    expect(isBillableAction("post")).toBe(false);
    expect(isBillableAction("WARMUP")).toBe(false);
  });
});
