/**
 * onboarding-06 — TWO ROUTES ARE IN `NAV_RULES` WITH NO SERVER GUARD, AND ONE OF
 * THEM TICKS AN ONBOARDING STEP FOR THE CREATOR IT WAS SUPPOSED TO REFUSE.
 *
 * `lib/creator/onboarding-roadmap-shared.ts` states the invariant twice:
 *   "Every gated page keeps its own server-side `redirectIfCreatorNavLocked`
 *    check, which a direct URL cannot bypass."
 *   "⚠️ THIS IS CHROME, NOT A SECURITY BOUNDARY" (of the client bounce).
 *
 * At HEAD the guard is called from FIVE layouts — /tools, /dashboard/portfolio,
 * /inspiration, /finances, /referrals — and the commented-out call in
 * app/video-feedback/page.tsx. `/editing` and `/dashboard` are both in
 * `NAV_RULES` and neither has one. (The three `/posts/create?...` surfaces are
 * deliberately different: the doorway is ungateable and the TABS are locked
 * client-side; they are excluded below for that reason.)
 *
 * Measured on lane `ripplev2_qa_onboarding` (WORKER_ROLES: none), fresh from
 * `scripts/qa/infra/reset-lane-db.sh onboarding`, as
 * `roadmap-pro@qa.ripple.local` — a SYSTEM creator with 0 campaigns and 0
 * connected accounts, for whom `navLockStep("/editing", …)` returns the
 * `campaign` step and `navLockStep("/dashboard", …)` returns `accounts`:
 *
 *   GET /editing    -> 200, and User.editingVisitedAt = 2026-09-06T00:11:44.160Z
 *   GET /dashboard  -> 200
 *
 * So the "Check out the editing page" step — a rung of the sequence since the
 * 2026-09-04 rebuild — completes itself for a creator the rule table says may
 * not open the page. The stamp is correctly placed (it runs after /editing's
 * OWN two guards, plan and relationship, and those admitted a PRO creator); what
 * is missing is the nav guard, so nothing refuses.
 *
 * `/dashboard`'s only enforcement is the client `focusMode` header
 * (app/dashboard/page.tsx), which is keyed off `accounts.completed` in CODE and
 * not off `navRules` — so an admin who re-gates /dashboard changes the sidebar
 * padlock and nothing else.
 *
 * Mechanical, in the spirit of `lib/creator/__tests__/nav-rule-consumers.test.ts`:
 * every gateable route that a rule can name must have a server guard, so a route
 * added to the table later cannot ship gated-in-name-only.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultCreatorNavRules } from "@/lib/creator/onboarding-roadmap-shared";

const ROOT = process.cwd();

/** Every `redirectIfCreatorNavLocked("<href>")` call in app/, uncommented. */
function guardedRoutes(): Set<string> {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === "__tests__" || entry.startsWith(".")) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry)) continue;
      for (const line of readFileSync(full, "utf8").split("\n")) {
        if (/^\s*(\/\/|\*)/.test(line)) continue; // a commented-out call guards nothing
        const m = line.match(/redirectIfCreatorNavLocked\(\s*"([^"]+)"\s*\)/);
        if (m) found.add(m[1]);
      }
    }
  };
  walk(path.join(ROOT, "app"));
  return found;
}

/**
 * The Auto Poster's three query-keyed surfaces are locked in the client by
 * `navLockStep` inside a page that is itself ungateable by design — see
 * `CREATOR_UNGATEABLE_PATHS` and the NAV_RULES comment on the doorway.
 */
const CLIENT_LOCKED_BY_DESIGN = new Set([
  "/posts/create?accounts=1",
  "/posts/create?tab=new",
  "/posts/create?tab=planner",
]);

describe("onboarding-06: every gated route keeps its own server guard", () => {
  it("has a redirectIfCreatorNavLocked call for every NAV_RULES key", () => {
    const guarded = guardedRoutes();
    const missing = Object.keys(defaultCreatorNavRules())
      .filter((route) => !CLIENT_LOCKED_BY_DESIGN.has(route))
      .filter((route) => !guarded.has(route))
      .sort();
    expect(missing, `gated in NAV_RULES with no server guard: ${missing.join(", ")}`).toEqual([]);
  });
});
