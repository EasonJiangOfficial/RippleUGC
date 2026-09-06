/**
 * journey-07 — THE SIDEBAR PRICED EVERY POST AT 0.5 CREDITS PER PLATFORM WHEN
 * ORDINARY POSTING IS FREE.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * the credits rail is on every creator screen and read, verbatim:
 *
 *     Costs:
 *     Post 0.5 credits per platform
 *     Edit 4 credits
 *
 * and its screen-reader line, also verbatim:
 *
 *     "A premium post costs 0.5 credits per platform, an edit costs 4 credits"
 *
 * Both are the price of `PREMIUM_POST` — the BOOSTED rail only. /credits, two
 * clicks away, states the truth on the same account: "Posting through the API
 * is free on every plan." A creator on a normal UGC deal was quoted a price for
 * the thing they do most, which is free, on every screen in the product.
 *
 * The spoken line also carried "premium", which the owner retired on
 * 2026-09-05: *"only 'boosted UGC deal' and 'boosted posting'; no premium
 * anything"*.
 *
 * INVARIANT: a price shown next to an action is the price of THAT action.
 *
 * ⚠️ MOVED TO THE NEW RULING 2026-09-05. This file used to assert the defect —
 * and its first case could never go green either way, because it tested a
 * regex against a hard-coded copy of the bad line rather than against the
 * source. It reads the source now, so it fails if the label regresses.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(
  path.join(process.cwd(), "components/credits/SidebarCredits.tsx"),
  "utf8",
);

/** The `costLines` array literal, read out of the source. */
const costLines = src.slice(
  src.indexOf("const costLines = ["),
  src.indexOf("];", src.indexOf("const costLines = [")),
);
/** The `costsSpoken` template, read out of the source. */
const spoken = src.slice(
  src.indexOf("const costsSpoken"),
  src.indexOf(";", src.indexOf("const costsSpoken")),
);

describe("journey-07 — the sidebar's cost lines", () => {
  it("names the boosted rail on the line that quotes its price", () => {
    // The figure is still the wire's, never restated.
    expect(costLines).toContain("credits(balance.postCostCredits)");
    // …and the label is the action that figure is the price OF.
    const postLine = costLines
      .split("\n")
      .find((l) => l.includes("balance.postCostCredits"));
    expect(postLine).toBeDefined();
    expect(/boost/i.test(postLine!)).toBe(true);
    // Never a bare "Post ..." again: that is the free action.
    expect(costLines).not.toContain("`Post ${credits(balance.postCostCredits)}");
  });

  it("says out loud that ordinary posting is free", () => {
    expect(/free/i.test(costLines)).toBe(true);
    expect(/free/i.test(spoken)).toBe(true);
  });

  it("carries no 'premium' in anything a creator reads (retired 2026-09-05)", () => {
    expect(/premium/i.test(costLines)).toBe(false);
    expect(/premium/i.test(spoken)).toBe(false);
  });
});
