/**
 * SOURCE-SCAN GUARDS for three onboarding defects the QA sweep measured. Each
 * one is mechanical because the defect is a MISSING line, and a missing line is
 * what a behaviour test cannot see.
 *
 * They live in the GATE suite deliberately. The hunt tests that named these
 * findings live under `__tests__/qa/**`, which `vitest.config.ts` excludes, so
 * without these the fixes would be unguarded on every ordinary run.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultCreatorNavRules } from "@/lib/creator/onboarding-roadmap-shared";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

describe("a visit stamp sits behind its own route guard, in one module", () => {
  /**
   * ⚠️ THE SAME MODULE IS THE WHOLE POINT. A layout and its page render in
   * PARALLEL in the App Router, so a guard in the sibling layout does not stop
   * the page body — `/inspiration` stamped `inspirationVisitedAt` for a creator
   * it had just redirected to /roadmap, while `/finances` (guard and stamp in
   * one module) correctly refused. `redirect()` throws, so "after" only means
   * anything inside one function.
   */
  const STAMPERS = [
    { route: "/inspiration", file: "app/inspiration/layout.tsx", marker: "markInspirationVisited" },
    { route: "/finances", file: "app/finances/layout.tsx", marker: "markFinancesVisited" },
  ] as const;

  for (const { route, file, marker } of STAMPERS) {
    it(`${route}: ${marker} runs after redirectIfCreatorNavLocked("${route}")`, () => {
      const src = read(file);
      const guardAt = src.indexOf(`await redirectIfCreatorNavLocked("${route}")`);
      const stampAt = src.indexOf(`await ${marker}(`);
      expect(guardAt, `${file} does not await the ${route} nav guard`).toBeGreaterThanOrEqual(0);
      expect(stampAt, `${file} does not await ${marker}`).toBeGreaterThanOrEqual(0);
      expect(guardAt, `${marker} runs before the guard in ${file}`).toBeLessThan(stampAt);
    });
  }

  it("Editing still records a visit only after its current access guards", () => {
    const src = read("app/editing/page.tsx");
    const stamp = src.indexOf("await markEditingVisited(");
    // `redirectIfLiteEditingLocked` left this list 2026-10-21: the plan-only
    // lock refused LITE/FREE creators with an assigned editor, so
    // requireEditingAccess is now the page's one guard (owner: "only availbe
    // on max and pro plan unless assigned an editor").
    expect(src).not.toContain("await redirectIfLiteEditingLocked()");
    for (const guard of ["requireEditingAccess"]) {
      const at = src.indexOf(`await ${guard}()`);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(stamp);
    }
  });

  it("the page beside a stamping layout does not stamp as well", () => {
    // Two stamps would put one of them back in front of the guard.
    expect(read("app/inspiration/page.tsx")).not.toContain("markInspirationVisited(");
  });
});

describe("every gated route keeps its own server guard", () => {
  /** Uncommented `redirectIfCreatorNavLocked("<href>")` calls anywhere in app/. */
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
   * The Auto Poster's three query-keyed surfaces are locked in the CLIENT by
   * `navLockStep`, inside a page that is itself ungateable by design (see
   * `CREATOR_UNGATEABLE_PATHS`) — there is no server render to hang a guard on.
   *
   * ⛳ "/video-feedback" IS NOT LISTED HERE, and its absence is the assertion:
   * app/video-feedback/page.tsx is `redirect("/posts/create")` unconditionally
   * while the feature is closed, which refuses strictly more than the nav lock
   * would. Its guard is commented out beside the rest of the page body for the
   * day the feature returns; NAV_RULES keeps the key for exactly that day. It
   * is excluded by the "fully closed" case below rather than by name.
   */
  const CLIENT_LOCKED_BY_DESIGN = new Set([
    "/posts/create?accounts=1",
    "/posts/create?tab=new",
    "/posts/create?tab=planner",
  ]);

  /** A route whose page is an unconditional redirect refuses more, not less. */
  const FULLY_CLOSED = new Set(
    ["/video-feedback"].filter((route) => {
      const src = read(`app${route}/page.tsx`);
      return /^\s*redirect\(/m.test(src);
    }),
  );

  it("has a call for every NAV_RULES key that a server guard can protect", () => {
    const guarded = guardedRoutes();
    const missing = Object.keys(defaultCreatorNavRules())
      .filter((route) => !CLIENT_LOCKED_BY_DESIGN.has(route))
      .filter((route) => !FULLY_CLOSED.has(route))
      .filter((route) => !guarded.has(route))
      .sort();
    expect(missing, `gated in NAV_RULES with no server guard: ${missing.join(", ")}`).toEqual([]);
  });

  it("keeps dashboard guarded and removes the superseded Editing prerequisite", () => {
    const guarded = guardedRoutes();
    expect(guarded.has("/editing")).toBe(false);
    expect(guarded.has("/dashboard")).toBe(true);
  });
});

// ⛳ THE ONBOARDING VIDEO WRITER'S GUARDS MOVED (2026-09-16). Owner: *"get rid
// of all the other onboarding videos"*. `scripts/attach-onboarding-videos.mts`
// is deleted with the step videos it fed, so the three cases that read its
// MAPPING, its leftover-folder scan and its unmeasured-duration refusal have no
// subject left. The ONE property that survived the change — a null
// `probeDurationSec` must never overwrite a measured `Lesson.durationSec` — is
// pinned on the replacement in `scripts/__tests__/attach-welcome-video.test.ts`,
// which the default suite collects. It is not dropped, it lives beside the
// script it guards.

describe("the MANUAL backfill is bounded by the migration's own first run", () => {
  const SQL = read(
    "prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql",
  );

  it("does not bound the backfill by a hand-written instant", () => {
    // A literal typed on the day this was WRITTEN leaves every account created
    // between it and the day it is DEPLOYED in SYSTEM mode — an existing paying
    // creator walled behind steps they finished months ago.
    expect(SQL.match(/"createdAt"\s*<\s*TIMESTAMP\s*'([^']+)'/)).toBeNull();
  });

  it("keeps the closed-set property: a replay can never demote anybody", () => {
    // The bound is "did this column exist a statement ago", so on every run
    // after the first the UPDATE does not execute.
    expect(SQL).toContain("column_existed");
    expect(SQL).toMatch(/IF NOT column_existed THEN/);
    expect(SQL).toMatch(/roadmapMode"\s*=\s*'SYSTEM'/);
  });
});
