/**
 * onboarding-02 — A CREATOR BOUNCED OFF /inspiration IS CREDITED WITH VISITING IT.
 *
 * `/inspiration` is gated by `NAV_RULES` on the `accounts` step, and its guard
 * `redirectIfCreatorNavLocked("/inspiration")` lives in `app/inspiration/layout.tsx`.
 * The step's ONLY completion signal, `markInspirationVisited`, is called from
 * `app/inspiration/page.tsx`. In the App Router a layout and its page render in
 * PARALLEL, so the layout's `redirect()` does not stop the page body running.
 *
 * Measured on lane `ripplev2_qa_onboarding` (WORKER_ROLES: none), fresh from
 * `scripts/qa/infra/reset-lane-db.sh onboarding`, as
 * `roadmap-pro@qa.ripple.local` (SYSTEM mode, 0 campaigns, 0 connected
 * accounts, so `navLockStep("/inspiration", …)` returns the `accounts` step):
 *
 *   GET /inspiration  ->  User.inspirationVisitedAt = 2026-09-06T00:04:35.802Z
 *   GET /finances     ->  User.financesVisitedAt    = null
 *
 * Same creator, same lock, same step. `/finances` refuses to credit the visit
 * because its guard and its stamp are in ONE file in guard-then-stamp order
 * (`app/finances/layout.tsx`); `/inspiration` credits it because they are in two
 * files that run at the same time.
 *
 * `app/editing/page.tsx` states the rule for its own two guards and asserts it
 * (`app/__tests__/gated-creator-layouts.test.tsx`, `gateOrder`), and its comment
 * says "/inspiration stamps first because it has no guard to wait for" — that
 * sentence is false at HEAD; the guard is in the sibling layout.
 *
 * WHY IT MATTERS MORE SINCE THE SEQUENTIAL REBUILD. Before, ticking this step
 * moved a percentage. Now the step is a rung in a sequence a creator may not
 * skip, and `completed` is exactly what SYSTEM mode reads to decide a step is
 * `done`. A creator who was refused the page walks past the step that page
 * exists to teach.
 *
 * This is a MECHANICAL source scan, the same shape as
 * `lib/creator/__tests__/nav-rule-consumers.test.ts`: every visit stamp must be
 * written in the same module as the route's nav guard, after it. It stays red
 * until the stamp moves into `app/inspiration/layout.tsx` (below the guard) or
 * the guard moves into the page above the stamp.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

/** route -> [the file that stamps the step, the marker it calls] */
const STAMPED_ROUTES = [
  // ⛳ THE STAMPER MOVED, WHICH IS THE FIX — page.tsx → layout.tsx, below the
  // guard, exactly the shape /finances already had. The assertion below is
  // unchanged and is what still has to hold: guard and stamp in ONE module, in
  // that order. Pointing this row at page.tsx after the move would assert the
  // stamp is in a file that no longer stamps, which proves nothing.
  { route: "/inspiration", stamper: "app/inspiration/layout.tsx", marker: "markInspirationVisited" },
  { route: "/finances", stamper: "app/finances/layout.tsx", marker: "markFinancesVisited" },
] as const;

describe("onboarding-02: a visit stamp must sit behind its own route guard", () => {
  for (const { route, stamper, marker } of STAMPED_ROUTES) {
    it(`${route}: ${marker} runs after redirectIfCreatorNavLocked("${route}") in the SAME module`, () => {
      const src = read(stamper);
      const guardAt = src.indexOf(`redirectIfCreatorNavLocked("${route}")`);
      const stampAt = src.indexOf(`${marker}(`);

      // The stamp is in this file by construction (that is what makes it the
      // stamper); the guard must be too, and must come first. A guard in a
      // SIBLING module is not an ordering at all — App Router renders layouts
      // and pages in parallel.
      expect(guardAt, `${stamper} does not call the ${route} nav guard`).toBeGreaterThanOrEqual(0);
      expect(stampAt).toBeGreaterThanOrEqual(0);
      expect(guardAt, `${marker} runs before the guard in ${stamper}`).toBeLessThan(stampAt);
    });
  }

  it("app/editing/page.tsx no longer claims /inspiration has no guard to wait for", () => {
    const src = read("app/editing/page.tsx");
    expect(src).not.toContain("/inspiration stamps first because it has no guard");
  });
});
