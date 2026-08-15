/**
 * J7 — TOMBSTONE. This was the SOURCE-ORDER guard for the ultra brand-reassign
 * transaction (`app/api/admin/ultra/creators/[id]/brand/route.ts`).
 *
 * That route was DELETED on 2026-08-14 with the Ripple-operated managed-creator
 * program (owner: "the whole managed creators thing was for ultra plan" /
 * "delete it" / "VA and eidtor service should be on brand and community side not
 * ripple side"). It was the admin surface that moved a Ripple-managed creator
 * between brands, and it was reachable only from the admin "Managed Creators"
 * tab, which went in the same change.
 *
 * ═══ WHY THIS FILE IS INVERTED RATHER THAN DELETED ═════════════════════════
 * The guard's assertions are meaningless without their subject, but the RULES it
 * pinned are not. Two of them are cross-file invariants that outlive the route,
 * and losing the write-up is how a rebuilt reassign path re-earns the deadlock:
 *
 *   1. DELETE-FIRST. The departing-membership `brandMembership.deleteMany` must
 *      run BEFORE the applicant-scoped
 *      `communityOpportunityApplication.findMany` scan and BEFORE
 *      `forceDeclineMemberApplications`, so the decline reads the POST-delete
 *      snapshot (canonical membership → opportunity order) and the
 *      applicant-scoped scan catches in-window-created memberships.
 *   2. ALIGNED WITH lib/user-delete.ts. The membership `deleteMany` (BrandMembership
 *      locks) must run BEFORE the `User(creator)` write, giving the SAME
 *      {membership → User(creator)} acquisition order as user-delete's
 *      {lockMembershipRow → user.delete}. Two admin paths acquiring those two
 *      locks in opposite orders is a textbook deadlock, and it is invisible in a
 *      repo with no live-DB test harness.
 *   3. The creator-lifecycle advisory lock is the FIRST statement inside the
 *      transaction callback, the `orgChanged` decision is recomputed from an
 *      IN-tx re-read under that lock (never the pre-tx snapshot), and the brand
 *      flip is an eligibility CAS (`updateMany` + `...MANAGED_CREATOR_WHERE` +
 *      `role: "CREATOR"`), so a concurrent de-rostering rolls the reassign back.
 *
 * If a brand- or community-side reassign path is ever built (which is where the
 * owner wants this capability to live), re-derive a guard like the original from
 * the rules above rather than trusting review to catch the ordering.
 *
 * The live roster-teardown routes are enumerated and guarded by
 * `AUTHORIZED_DELETERS` in lib/va/__tests__/managed-fulfilment-entitlement.test.ts.
 */
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

const DELETED_ROUTE = path.join(
  REPO_ROOT,
  "app",
  "api",
  "admin",
  "ultra",
  "creators",
  "[id]",
  "brand",
  "route.ts",
);

describe("J7 ultra brand-reassign route — stays deleted", () => {
  it("the Ripple-side brand-reassign route is gone", () => {
    expect(
      existsSync(DELETED_ROUTE),
      "app/api/admin/ultra/creators/[id]/brand/route.ts came back. It was the " +
        "Ripple-run managed-creator brand-reassign surface, deleted 2026-08-14. " +
        "If this capability is being rebuilt, it belongs under /brand/team or " +
        "/community/team — and it needs its own lock-order guard. Read the " +
        "header of this file for the three rules the original pinned.",
    ).toBe(false);
  });

  it("the org-side roster surface that replaced it still exists", () => {
    // The owner kept the VA/editor product, org-side. This is the surviving
    // owner-facing roster route; it must not be collateral damage.
    expect(
      existsSync(
        path.join(REPO_ROOT, "app", "api", "brand", "team", "va-assignments", "route.ts"),
      ),
    ).toBe(true);
  });
});
