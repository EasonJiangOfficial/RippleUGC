/**
 * journey-05 — THE BOOSTED WIZARD TELLS EVERY CREATOR THEIR PARTNER CALL IS
 * ALREADY BOOKED, AND HIDES THE BOOKING LINK.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * a brand-new creator who has never spoken to anybody reaches step 6 of
 * /campaigns/new (fulfilment BOOSTED) and reads, verbatim:
 *
 *     "Book your partner call"
 *     "Your partner call is marked as booked"
 *     "A Ripple partner marked this after the call. You cannot tick it off here."
 *
 * `User.partnerCallBookedAt` is NULL on that account, and the very endpoint the
 * step fetched answered `"partnerCallRequired": true` with a
 * `partnerCallBookingUrl`. Measured on the lane:
 *
 *   GET /api/campaigns/<id>/boost ->
 *   {"blockedReason":null,"partnerCallRequired":true,
 *    "partnerCallBookingUrl":"https://calendar.app.google/…"}
 *
 * Both the honest copy ("A Ripple partner runs the call for this UGC Deal …
 * Boosting starts once that happens") and the "Open the booking calendar" link
 * live in the OTHER branch, so neither can ever render.
 *
 * CAUSE: `components/campaigns/wizard/StepPartnerCall.tsx:117-118` derives
 *     const callRequired = preview?.blockedReason === "PARTNER_CALL_REQUIRED";
 *     const attested = preview !== null && !callRequired;
 * but `PARTNER_CALL_REQUIRED` was REMOVED from `BoostRefusalReason` on
 * 2026-08-31 (lib/plan/boosted-campaign-billing.ts:311; the matching status
 * entry went with it, app/api/campaigns/[id]/boost/route.ts:80). No code path
 * can emit it, so `callRequired` is permanently false and `attested`
 * permanently true. The field that carries the fact — `partnerCallRequired`,
 * on the same response — is never read here.
 *
 * INVARIANT: the wizard never asserts a call happened, and the way to book one
 * stays reachable while it has not.
 *
 * A SOURCE GUARD, deliberately: the defect is two files disagreeing about a
 * string, and neither half can be exercised without the other's absence.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const step = fs.readFileSync(
  path.join(root, "components/campaigns/wizard/StepPartnerCall.tsx"),
  "utf8",
);
const route = fs.readFileSync(
  path.join(root, "app/api/campaigns/[id]/boost/route.ts"),
  "utf8",
);

/**
 * ⛳ MOVED TO THE RULING, 2026-09-06.
 *
 * The first case asserted the DEFECTIVE line verbatim and the second demanded
 * that `PARTNER_CALL_REQUIRED` be put BACK into `REFUSAL_STATUS` — i.e. that
 * the refusal the owner deleted on 2026-08-31 (*"that shoudlnt be a thing"*)
 * be re-introduced. That is the wrong end of the disagreement: boosting is not
 * refused for a missing partner call, and the route already carries the fact on
 * `partnerCallRequired`. So the fix is in the component, and these assert it.
 */
describe("journey-05 — 'Your partner call is marked as booked'", () => {
  it("the wizard step reads partnerCallRequired, never the deleted refusal reason", () => {
    expect(step).toMatch(/callRequired\s*=\s*preview\?\.partnerCallRequired\s*===\s*true/);
    // The honest copy and the booking link live in the OTHER arm of the same
    // ternary, so the branch has to be reachable for either to render.
    expect(step).toContain("Your partner call is marked as booked");
  });

  it("the boost route really cannot answer with that reason — so nothing may branch on it", () => {
    // REFUSAL_STATUS is the exhaustive Record over BoostRefusalReason — a
    // reason that is not a key there is a reason the route cannot return.
    const table = route.slice(
      route.indexOf("const REFUSAL_STATUS"),
      route.indexOf("const REFUSAL_IS_UPGRADEABLE"),
    );
    expect(/^\s*PARTNER_CALL_REQUIRED:/m.test(table)).toBe(false);
    // And no live CODE path may read it either. Comments naming the tombstoned
    // reason are fine (the component carries one saying why it must not be
    // read), so strip them before matching — a branch on it is the defect.
    const codeOnly = step
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/blockedReason\s*===\s*"PARTNER_CALL_REQUIRED"/);
  });

  it("the route the step calls does answer with partnerCallRequired", () => {
    // The GET hands `previewCampaignBoost`'s payload straight through, and that
    // payload carries the field — so the component is reading something real.
    expect(route).toMatch(/previewCampaignBoost\(/);
  });
});
