/**
 * lib/__tests__/money-doc-comments.test.ts
 *
 * V2 gap audit "can follow" — doc drift inside money files: comments citing a
 * stale credit rate, allotment, or list price mislead the next reader who
 * trusts the comment over re-deriving the number. This pins the CORRECTED
 * comments against the REAL constants they describe, so the two cannot drift
 * apart silently again — a source-scan (grep the comment text) cross-checked
 * against the real exported value, per the fix brief's own guidance that this
 * shape of test is legitimate here.
 *
 * Fixed 2026-08-15:
 *   - PremiumRailControl.tsx said "1 credit PER PLATFORM" (real: 0.5).
 *   - credit-topup.ts said "PRO's monthly allotment is 100" (real: 90).
 *   - pricing-legacy.ts / stripe.ts said Pro list price "$129" (real: $149).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { creditRateTable } from "@/lib/credits/rates";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

function read(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, "..", "..", relPath), "utf8");
}

describe("PremiumRailControl.tsx platformCount comment matches PREMIUM_POST's real rate", () => {
  it("cites the SAME number RATE_TABLE_V3.PREMIUM_POST actually charges", () => {
    const rate = creditRateTable().rates.PREMIUM_POST;
    expect(rate).toBe(0.5); // pin the real (current, v3) rate itself, not just the comment
    const src = read("components/posts/composer/PremiumRailControl.tsx");
    expect(src).toMatch(/PREMIUM_POST` now costs 0\.5 credit PER PLATFORM/);
    // The stale claim must be GONE, not merely superseded elsewhere in the file.
    expect(src).not.toMatch(/costs 1 credit PER PLATFORM/);
  });
});

describe("credit-topup.ts's sizing-rationale comment matches PRO's real monthly allotment", () => {
  it("cites 90 (MONTHLY_CREDIT_ALLOTMENT.PRO), not the stale 100", () => {
    expect(MONTHLY_CREDIT_ALLOTMENT.PRO).toBe(90); // pin the real allotment
    const src = read("lib/stripe/credit-topup.ts");
    expect(src).toMatch(/PRO's monthly allotment moved to 90/);
    // The old false claim ("PRO's monthly allotment is 100") must be gone —
    // note CREDIT_TOPUP_PACK_CREDITS = 100 legitimately still appears (the
    // NUMBER was never wrong, only the comment's claim about what it equals).
    expect(src).not.toMatch(/PRO's monthly allotment is 100/);
    // The constant itself is UNCHANGED — the brief says fix the comment, not
    // the pack size, pending an owner call.
    expect(src).toMatch(/CREDIT_TOPUP_PACK_CREDITS = 100/);
  });
});

describe("pricing-legacy.ts and stripe.ts cite Pro's REAL list price ($149), not the stale $129", () => {
  it("MONTHLY_LIST_PRICE.pro really is 149 (what the comments now claim)", () => {
    expect(MONTHLY_LIST_PRICE.pro).toBe(149);
  });

  it("pricing-legacy.ts's present-tense V2-restructure mentions say $149", () => {
    const src = read("lib/pricing-legacy.ts");
    expect(src).toMatch(/Lite \$49 \/ Pro \$149 \/ Max \$349/g);
    // The historical citation of commit 15a3d026's ORIGINAL launch price is a
    // correct record of history (that commit really did ship $129) and is
    // deliberately left alone — assert it is still there, unchanged, so a
    // future pass doesn't "fix" a correct historical fact into a wrong one.
    expect(src).toMatch(/15a3d026 \(V2, not live\)\s+Lite \$49 · Pro \$129 · Max \$349/);
  });

  it("stripe.ts's LEGACY price id comment says $149", () => {
    const src = read("lib/stripe.ts");
    expect(src).toMatch(/now \$49\/\$149\/\$349/);
    expect(src).not.toMatch(/\$49\/\$129\/\$349/);
  });
});
