/**
 * THE PRICING SURFACES MUST TELL THE TRUTH ABOUT POSTING AND CREDITS.
 *
 * ⬅️ 2026-10-21 — THERE IS ONE RAIL NOW. Boosted (phone) posting has ended
 * (owner: "boosted posting no longer exists"), and credits are for editing
 * only (owner: "Editing only, no refund").
 *
 * ⬅️ 2026-10-23 — PLANS DO NOT SELL CREDITS AT ALL. Owner: *"Just offer
 * editing services for Pro and Max. Don't offer any credits."* The posting
 * sentence ("Posting is free on every plan. Credits are only for editing.")
 * and the credits comparison row existed to stop a buyer reading "N credits /
 * month" beside "N posts / day" as a posting budget. With no credit count on
 * any plan surface that reading is impossible, so the sentence, its tip and
 * the row are gone, and this file now pins the opposite property:
 *
 *   POSTING   On EVERY plan, bounded by `PLAN_LIMITS[plan].postsPerDay`, and
 *             priced at ZERO credits — `POST` is not a current billable action
 *             (lib/credits/rates.ts), so no top-up can raise the cap.
 *   CREDITS   Named on NO plan surface (landing cards, /pricing, /pricing/decide).
 *             Credit packs for extra edits are a separate purchase, not a
 *             plan feature, and are explained in the FAQ and on /credits.
 *
 * ═══ WHY IT SCANS FILES RATHER THAN RENDERING ══════════════════════════════
 * The three surfaces are heavy client pages. Their own suites render them;
 * this guard pins the audited source each surface uses so none can quietly
 * re-type a plan line of its own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as planFeatures from "@/lib/plan-features";
import * as pricingDisplay from "@/lib/pricing-display";
import {
  NON_PHONE_POSTING_FEATURE,
  PLAN_FEATURES,
  PLAN_LIMITS,
} from "@/lib/plan-features";
import {
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_LINES,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  SOLD_TIERS,
} from "@/lib/pricing-display";
import { CURRENT_BILLABLE_ACTIONS } from "@/lib/credits/rates";

const REPO_ROOT = path.resolve(__dirname, "../..");

/** The three surfaces that quote a price to a customer. */
const PRICING_SURFACES = [
  "app/LandingClient.tsx",
  "app/pricing/page.tsx",
  "app/pricing/decide/page.tsx",
] as const;

/** STRIP COMMENTS — the old rails are discussed at length in docblocks on all three. */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const SURFACE_CODE = new Map<string, string>(
  PRICING_SURFACES.map((f) => [
    f,
    codeOnly(readFileSync(path.join(REPO_ROOT, f), "utf8")),
  ]),
);

describe("the scan is not vacuous", () => {
  it("read three real surfaces and comment-stripping left the code", () => {
    expect(SURFACE_CODE.size).toBe(3);
    for (const [file, code] of SURFACE_CODE) {
      expect(code.length, file).toBeGreaterThan(2000);
      expect(code, file).toContain("PRICING");
    }
  });
});

describe("no pricing surface sells or explains credits (owner, 2026-10-23)", () => {
  it("none of the three surfaces renders a credits sentence, tip or footnote", () => {
    for (const [file, code] of SURFACE_CODE) {
      expect(code, file).not.toContain("PLAN_RAILS");
      expect(code, file).not.toContain("plan.railsSummary");
      expect(code, file).not.toContain("PostingRailsNote");
      expect(code, file).not.toContain("CreditsTip");
      expect(code, file).not.toContain("DECIDE_POSTING_OPTIONS_SUMMARY");
    }
  });

  it("the rails summary, its tip and the credits helper are gone from the shared modules", () => {
    for (const mod of [planFeatures, pricingDisplay] as Record<string, unknown>[]) {
      expect(mod).not.toHaveProperty("PLAN_RAILS_SUMMARY");
      expect(mod).not.toHaveProperty("PLAN_RAILS_SUMMARY_NO_CREDITS");
      expect(mod).not.toHaveProperty("PLAN_RAILS_TIP");
      expect(mod).not.toHaveProperty("creditsLineIndex");
    }
  });

  it("the comparison table has no credits row, on any tier", () => {
    expect(PLAN_FEATURES.filter((r) => /credit/i.test(r.name))).toHaveLength(0);
    for (const row of PLAN_FEATURES) {
      for (const tier of SOLD_TIERS) {
        expect(String(row[tier]).toLowerCase(), `${row.name} ${tier}`).not.toContain("credit");
      }
    }
  });

  it("no card line, highlight, tagline or bullet names a credit, on any sold tier", () => {
    for (const tier of SOLD_TIERS) {
      const text = [
        PLAN_CARD_TAGLINES[tier],
        ...PLAN_CARD_HIGHLIGHTS[tier],
        ...PLAN_LANDING_INCLUDED[tier],
        ...PLAN_CARD_LINES[tier].get,
        ...PLAN_CARD_LINES[tier].not,
      ]
        .join(" | ")
        .toLowerCase();
      expect(text, tier).not.toContain("credit");
    }
  });

  it("each surface reads its plan rows from the shared modules, not a literal", () => {
    expect(SURFACE_CODE.get("app/LandingClient.tsx")!).toContain("planLines(t, card.key)");
    expect(SURFACE_CODE.get("app/pricing/page.tsx")!).toContain("tierDeltaFeatures(CARD_FEATURES");
    expect(SURFACE_CODE.get("app/pricing/decide/page.tsx")!).toContain("PLAN_CARD_LINES[c.key]");
  });
});

describe("posting is free on every plan, and the table says what it governs", () => {
  it("the posts row is INCLUDED, with its enforced cap, on every sold tier", () => {
    const row = PLAN_FEATURES.find((r) => r.name === NON_PHONE_POSTING_FEATURE);
    expect(row, "no posts-per-day row in PLAN_FEATURES").toBeDefined();
    for (const tier of SOLD_TIERS) {
      expect(row![tier]).toBe(`${PLAN_LIMITS[tier].postsPerDay} / day`);
    }
  });

  it("the posting rail really is unpriced — the table is not just claiming it", () => {
    expect(
      (CURRENT_BILLABLE_ACTIONS as readonly string[]).includes("POST"),
      "a post now costs credits; every 'posting is free' claim is false",
    ).toBe(false);
  });
});

describe("the plan CARDS carry no supplier vocabulary", () => {
  // Found in a sweep once: PRO's tagline read "the credits to run the
  // phone-farm rail". Pinned by the SAME rule the boosted-campaign benefit copy
  // states outright (lib/plan/boosted-campaigns.ts).
  it("taglines and bullets say nothing about phone farms, partner rails or boosting", () => {
    for (const [tier, tagline] of Object.entries(PLAN_CARD_TAGLINES)) {
      expect(tagline.toLowerCase(), tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment|boost|premium/,
      );
    }
    for (const tier of SOLD_TIERS) {
      const bullets = [
        ...PLAN_CARD_HIGHLIGHTS[tier],
        ...PLAN_LANDING_INCLUDED[tier],
      ]
        .join(" | ")
        .toLowerCase();
      expect(bullets, tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment|boost|premium/,
      );
    }
  });

  it("the MAX card still differs from PRO by more than a single number", () => {
    // The defect this lane exists to fix, pinned. Before 2026-08-08 both cards
    // read [Unlimited campaigns · N posts/day · AI research agent] and the ONLY
    // visible difference was 60 vs 100.
    const pro = new Set(PLAN_CARD_HIGHLIGHTS.pro);
    const differing = PLAN_CARD_HIGHLIGHTS.max.filter((b) => !pro.has(b));
    expect(differing.length).toBeGreaterThan(1);
  });
});
