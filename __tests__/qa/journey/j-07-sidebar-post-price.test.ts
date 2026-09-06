/**
 * journey-07 — THE SIDEBAR PRICES EVERY POST AT 0.5 CREDITS PER PLATFORM WHEN
 * ORDINARY POSTING IS FREE.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * the credits rail is on every creator screen and reads, verbatim:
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
 * is free on every plan." A creator on a normal UGC deal is quoted a price for
 * the thing they do most, which is free, on every screen in the product.
 *
 * The spoken line also carries "premium", which the owner retired on
 * 2026-09-05: *"only 'boosted UGC deal' and 'boosted posting'; no premium
 * anything"*.
 *
 * CAUSE: components/credits/SidebarCredits.tsx:224-231 — `costLines` labels
 * `balance.postCostCredits` (= `priceCredits("PREMIUM_POST")`) as "Post", and
 * `costsSpoken` names it "A premium post".
 *
 * INVARIANT: a price shown next to an action is the price of THAT action.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(
  path.join(process.cwd(), "components/credits/SidebarCredits.tsx"),
  "utf8",
);

describe("journey-07 — the sidebar's cost lines", () => {
  it("FAILS: the visible line calls the boosted price 'Post'", () => {
    expect(src).toContain("`Post ${credits(balance.postCostCredits)} per platform`");
    const line = "`Post ${credits(balance.postCostCredits)} per platform`";
    expect(
      /boost/i.test(line),
      "the rail quotes the PREMIUM_POST rate as the price of 'Post', while " +
        "ordinary API posting costs nothing on every plan",
    ).toBe(true);
  });

  it("FAILS: the spoken line still says 'premium', retired 2026-09-05", () => {
    const spoken = src.slice(src.indexOf("const costsSpoken"), src.indexOf("const costsSpoken") + 220);
    expect(spoken).toContain("A premium post costs");
    expect(
      /premium/i.test(spoken),
      "owner 2026-09-05: only 'boosted UGC deal' and 'boosted posting'; no " +
        "premium anything",
    ).toBe(false);
  });
});
