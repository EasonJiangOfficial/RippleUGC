/**
 * lib/pricing-legacy.ts — the LEGACY plan price and the rule for who gets it.
 *
 * Two independent hazards are guarded here, and they point in OPPOSITE
 * directions:
 *
 *   1. UNDER-REPORTING TODAY. Every paying Pro/Max account in production
 *      predates V2, so pricing them at the V2 list prices (which are not live)
 *      inflated admin revenue ~7x on MAX. The legacy price must actually apply
 *      to that whole cohort — including rows with a NULL price id, which no
 *      Stripe backfill can ever reach.
 *   2. OVER-APPLYING TOMORROW. Once V2 pricing is live, a genuine $349 MAX
 *      customer must NEVER be reported at $49. Three separate mechanisms stop
 *      that, and all three are asserted.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import {
  LEGACY_PLAN_PRICE_TABLES,
  LEGACY_PLAN_PRICE_VERSION,
  LEGACY_TIERS,
  V2_LIST_PRICING_LIVE_AT,
  isLegacyPlanTier,
  isLegacySubscriber,
  legacyMonthlyPriceCents,
  legacyMonthlyPriceDollars,
  legacyPlanPriceTable,
} from "@/lib/pricing-legacy";

const REPO_ROOT = path.join(__dirname, "..", "..");

describe("the legacy plan price", () => {
  it("is $49/mo for BOTH pre-V2 tiers (owner, 2026-08-08)", () => {
    expect(legacyMonthlyPriceCents("PRO")).toBe(4900);
    expect(legacyMonthlyPriceCents("MAX")).toBe(4900);
    expect(legacyMonthlyPriceDollars("PRO")).toBe(49);
    expect(legacyMonthlyPriceDollars("MAX")).toBe(49);
  });

  it("does not exist for tiers that cannot have a legacy subscriber", () => {
    // LITE shipped WITH the V2 restructure, so nothing can predate it. FREE and
    // ADMIN book no revenue at all.
    expect(legacyMonthlyPriceCents("LITE")).toBeNull();
    expect(legacyMonthlyPriceCents("FREE")).toBeNull();
    expect(legacyMonthlyPriceCents("ADMIN")).toBeNull();
    expect(legacyMonthlyPriceDollars("LITE")).toBeNull();
  });

  it("names exactly the two pre-V2 tiers", () => {
    expect([...LEGACY_TIERS]).toEqual(["PRO", "MAX"]);
    expect(isLegacyPlanTier("PRO")).toBe(true);
    expect(isLegacyPlanTier("MAX")).toBe(true);
    expect(isLegacyPlanTier("LITE")).toBe(false);
    expect(isLegacyPlanTier("ULTRA")).toBe(false);
  });
});

describe("the versioned table keeps a past figure explainable", () => {
  it("the CURRENT version is the newest published one", () => {
    const versions = LEGACY_PLAN_PRICE_TABLES.map((t) => t.version);
    expect(versions).toContain(LEGACY_PLAN_PRICE_VERSION);
    expect(Math.max(...versions)).toBe(LEGACY_PLAN_PRICE_VERSION);
  });

  it("every published version is unique, dated and FROZEN", () => {
    const versions = LEGACY_PLAN_PRICE_TABLES.map((t) => t.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const table of LEGACY_PLAN_PRICE_TABLES) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(Object.isFrozen(table.monthlyCents)).toBe(true);
      // A dated decision is what lets an old screenshot be explained.
      expect(table.decidedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(table.label.length).toBeGreaterThan(0);
    }
  });

  it("an UNKNOWN version throws instead of silently answering with today's price", () => {
    // Falling back to current would reproduce a historical figure with the
    // wrong number — the exact failure the versioning exists to prevent.
    expect(() => legacyPlanPriceTable(999)).toThrow(/Unknown legacy plan price version/);
    expect(() => legacyMonthlyPriceCents("MAX", 999)).toThrow();
  });

  it("v1 is reproducible by explicit version, not only by default", () => {
    expect(legacyPlanPriceTable(1).monthlyCents.MAX).toBe(4900);
    expect(legacyMonthlyPriceCents("MAX", 1)).toBe(4900);
  });
});

describe("who counts as a legacy subscriber", () => {
  // ── BEFORE V2 PRICING IS LIVE (production today) ──────────────────────────
  it("while V2 pricing is NOT live, every Pro/Max row is legacy — including one with no dates at all", () => {
    // This is the whole point: 110 of the paying MAX rows have a NULL price id
    // and no subscription object, so nothing except the tier can price them.
    expect(isLegacySubscriber({ plan: "MAX" }, null)).toBe(true);
    expect(isLegacySubscriber({ plan: "PRO" }, null)).toBe(true);
    expect(isLegacySubscriber({ plan: "MAX", subscriberSince: null }, null)).toBe(true);
  });

  it("a tier that shipped with V2 is never legacy, even before launch", () => {
    expect(isLegacySubscriber({ plan: "LITE" }, null)).toBe(false);
    expect(isLegacySubscriber({ plan: "FREE" }, null)).toBe(false);
    expect(isLegacySubscriber({ plan: "ADMIN" }, null)).toBe(false);
  });

  // ── AFTER V2 PRICING GOES LIVE (the expiry) ───────────────────────────────
  // The cutover is injected rather than mocked so BOTH regimes are pinned
  // permanently — this half of the contract keeps holding without an edit on
  // the day V2_LIST_PRICING_LIVE_AT is set.
  const LIVE_AT = new Date("2026-09-01T00:00:00Z");

  it("after launch, an account that PREDATES the cutover is still legacy", () => {
    expect(
      isLegacySubscriber(
        { plan: "MAX", subscriberSince: new Date("2026-06-01T00:00:00Z") },
        LIVE_AT,
      ),
    ).toBe(true);
  });

  it("after launch, a NEW subscriber is NOT legacy — a $349 MAX customer is never reported at $49", () => {
    expect(
      isLegacySubscriber(
        { plan: "MAX", subscriberSince: new Date("2026-09-02T00:00:00Z") },
        LIVE_AT,
      ),
    ).toBe(false);
    // The boundary instant itself belongs to the NEW world.
    expect(isLegacySubscriber({ plan: "MAX", subscriberSince: LIVE_AT }, LIVE_AT)).toBe(false);
  });

  it("after launch, an UNKNOWN date FAILS CLOSED to not-legacy", () => {
    // A missing date is not evidence of being old. Erring the other way would
    // silently discount every row whose createdAt failed to load.
    expect(isLegacySubscriber({ plan: "MAX" }, LIVE_AT)).toBe(false);
    expect(isLegacySubscriber({ plan: "MAX", subscriberSince: null }, LIVE_AT)).toBe(false);
    expect(
      isLegacySubscriber({ plan: "MAX", subscriberSince: new Date("nonsense") }, LIVE_AT),
    ).toBe(false);
  });

  it("the production default is the module constant, not a caller's choice", () => {
    // The injectable parameter is a TEST affordance; production must read
    // V2_LIST_PRICING_LIVE_AT. Asserting the default argument agrees with the
    // constant is what stops the two from drifting apart.
    expect(isLegacySubscriber({ plan: "MAX" })).toBe(
      isLegacySubscriber({ plan: "MAX" }, V2_LIST_PRICING_LIVE_AT),
    );
  });
});

// ─── The amount lives in ONE place ──────────────────────────────────────────

/** Strip `//`-to-EOL and block comments so prose about $49 is not a violation. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "__tests__") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectSourceFiles(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const SOURCE_FILES = ["lib", "app", "components", "scripts"].flatMap((root) =>
  collectSourceFiles(path.join(REPO_ROOT, root)),
);

describe("4900 is written down exactly once", () => {
  it("scans a non-trivial number of files (the walker itself is not broken)", () => {
    // A guard that cannot fail is worse than no guard.
    expect(SOURCE_FILES.length).toBeGreaterThan(500);
  });

  it("only lib/pricing-legacy.ts contains the legacy price literal", () => {
    // The lookarounds keep `34900` (the MAX list price in cents) and any longer
    // number from matching — only a standalone 4900 counts.
    const LITERAL = /(?<![\d_.])4900(?![\d_])/;
    const offenders = SOURCE_FILES.filter((file) =>
      LITERAL.test(stripComments(readFileSync(file, "utf8"))),
    ).map((file) => path.relative(REPO_ROOT, file));

    expect(
      offenders,
      "The legacy plan price is a versioned table in lib/pricing-legacy.ts. " +
        "Scattering 4900 makes a future price correction a grep, and makes a " +
        "past figure unexplainable. Import legacyMonthlyPriceCents() instead.",
    ).toEqual(["lib/pricing-legacy.ts"]);
  });
});
