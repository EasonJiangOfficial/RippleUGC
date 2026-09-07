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
    for (const guard of ["redirectIfLiteEditingLocked", "requireEditingAccess"]) {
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

describe("the onboarding video writer cannot ship a gate that does not gate", () => {
  const script = read("scripts/attach-onboarding-videos.mts");

  it("never writes an unmeasured duration into Lesson.durationSec", () => {
    // A null `durationSec` leaves `canFinishLesson` with no denominator, so ONE
    // request at playhead 1 finishes a mandatory step video of any length — and
    // an unconditional write also clobbered a good value on a re-run from a box
    // with no ffprobe.
    expect(
      /const durationSec = probeDurationSec\(file\);[\s\S]{0,600}?^\s+durationSec,/m.test(script),
    ).toBe(false);
    expect(script).toContain("durationSec === null ? {} : { durationSec }");
  });

  it("refuses the run when a video could not be measured at all", () => {
    expect(script).toContain("unmeasured.length > 0");
  });

  it("reads the folder, so a recording attached to no step cannot be dropped", () => {
    // The old summary printed `rows.length/MAPPING.length` — 7/7 by
    // construction — while two of the owner's nine recordings reached nobody.
    expect(script).toMatch(/readdirSync\(dir\)/);
    expect(script).toContain("attached to no ");
  });

  it("attaches the FIRST step of the sequence, which had no material at all", () => {
    const slugs = [...script.matchAll(/\{\s*slug:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(slugs).toContain("discord");
  });
});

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
