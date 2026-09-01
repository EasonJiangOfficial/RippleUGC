/**
 * ⛳ A PENDING BOOST MUST REACH THE SURFACES THAT DRAW THE MARK.
 *
 * Owner, 2026-08-27, reported one screenshot at a time: *"this is a boosted
 * campaign yet it says normal posting"*, *"on the right of the row of boosted
 * deals it should have the boosted tab"*, *"rows with boosted campaigns on the
 * post planner need the boosted tag too"*.
 *
 * ═══ WHY A SOURCE GUARD AND NOT ONLY RENDER TESTS ═════════════════════════
 * A deal picked as Boosted is PENDING until the partner call is marked:
 * `Campaign.boostRequestedAt` is set and `fulfilment` stays NORMAL. The
 * predicate that spans both states is `isPartnerRailCampaign`
 * (lib/plan/boosted-campaigns.ts). Converting a component to call it is only
 * HALF the fix, and the other half fails SILENTLY:
 *
 *   if the page that renders the component never forwards `boostRequestedAt`,
 *   the field is `undefined`, `isBoostPending` is false, and the converted
 *   predicate collapses back to exactly the `fulfilment === "BOOSTED"` check
 *   it replaced — green tests, unchanged screen.
 *
 * That had already happened: `PlannerSlideout.CampaignOption` declared
 * `boostRequestedAt` when it was converted, but `app/posts/create/page.tsx`
 * built its `campaigns` array without it, so the conversion was inert on the
 * only page that mounts it. A render test on the component cannot see that —
 * it passes its own props. This guard reads the WIRING.
 *
 * `GET /api/campaigns` uses `include:` with no `select`, so every Campaign
 * scalar (this one included) is already on the wire. Nothing here needs a new
 * query; the field only has to be named on the way down.
 *
 * ⚠️ IF YOU ARE HERE BECAUSE THIS IS RED: forward the field. Do NOT relax the
 * assertion, and do NOT "fix" it by reverting a surface to `fulfilment` raw —
 * that is the defect the owner reported three times.
 *
 * ⛔ AND DO NOT ADD THE GATES TO THIS LIST. `premiumRail` in the composer and
 * both batch panels, the connect-gate in AccountsContent, and the
 * boosted-picker route's `boosted` flag all read `fulfilment` raw ON PURPOSE:
 * they decide what is charged, counted, or allowed, and a pending deal has
 * been charged nothing. Those are tracked in their own docblocks.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/** Surfaces that DRAW the mark and must therefore call the shared predicate. */
const PREDICATE_READERS: ReadonlyArray<readonly [string, string]> = [
  ["components/campaigns/CampaignsPageContent.tsx", "the live UGC deals grid"],
  ["components/campaigns/CampaignCard.tsx", "the standalone deal card"],
  ["components/posts/composer/NewVideoComposer.tsx", "the composer deal picker"],
  /**
   * ⛳ ADDED 2026-08-27, NOT SUBSTITUTED. Owner: *"the dropdown needs to be
   * custom with the deal name, logo, and boosted status with the deal color
   * aswell, match it to similar to the single video plan flow"* — so the row
   * the single flow drew was EXTRACTED here and the batch step's dropdown now
   * mounts the same one. `NewVideoComposer.tsx` stays on this list (it still
   * reads the predicate for the premium-cost note beside "Schedule it"); this
   * is the file that now paints the mark, so it has to be pinned too. Removing
   * either entry is how the pending case silently stops showing.
   */
  ["components/posts/composer/DealOptionRow.tsx", "the shared deal row, both flows"],
  ["components/posts/PostPlannerTable.tsx", "the planner rows"],
  ["components/posts/PlannerSlideout.tsx", "the planner slideout"],
  ["app/campaigns/[id]/page.tsx", "the deal detail page"],
];

describe("a pending boost reaches every surface that draws the mark", () => {
  it.each(PREDICATE_READERS)(
    "%s reads isPartnerRailCampaign (%s)",
    (file) => {
      expect(read(file)).toContain("isPartnerRailCampaign");
    },
  );

  /**
   * The two `campaigns.map(...)` payloads this page builds — one for
   * `NewVideoComposer`, one for `PlannerSlideout`. Both name `fulfilment`, so
   * both must name its pending half; a map with one and not the other is the
   * exact silent no-op described above.
   */
  it("app/posts/create/page.tsx forwards boostRequestedAt wherever it forwards fulfilment", () => {
    const src = read("app/posts/create/page.tsx");
    const fulfilmentForwards = src.match(/fulfilment:\s*c\.fulfilment/g) ?? [];
    const pendingForwards = src.match(/boostRequestedAt:\s*c\.boostRequestedAt/g) ?? [];
    expect(fulfilmentForwards.length).toBeGreaterThan(0);
    expect(pendingForwards.length).toBe(fulfilmentForwards.length);
  });

  /**
   * A component cannot read a field its own prop type does not declare, and
   * TypeScript would strip it silently from an object literal. Pin the
   * declaration on each surface that owns a campaign wire type.
   */
  it.each([
    "components/campaigns/CampaignsPageContent.tsx",
    "components/campaigns/CampaignCard.tsx",
    "components/posts/composer/NewVideoComposer.tsx",
    "components/posts/PostPlannerTable.tsx",
    "components/posts/PlannerSlideout.tsx",
    "app/posts/create/page.tsx",
  ])("%s declares boostRequestedAt on its campaign type", (file) => {
    expect(read(file)).toMatch(/boostRequestedAt\?:\s*string\s*\|\s*null/);
  });
});
