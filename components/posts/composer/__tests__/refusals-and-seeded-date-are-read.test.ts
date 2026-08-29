/**
 * THREE PLACES A REFUSAL OR A DATE WAS WRITTEN AND NEVER READ.
 *
 * Each of these shipped as a variable with no consumer, which is the failure
 * mode a type-checker cannot see and a render test only catches if someone
 * thinks to write it:
 *
 *   1. `NewVideoComposer` stored a plan/trial/accounts-gate refusal in
 *      `planRefusal` and mounted NOTHING. On a 403 the button un-busied and
 *      the screen did not change — no toast (the toast is the `else` branch),
 *      no panel, no error. It hit the creator with a campaign but no linked
 *      account, a state the composer itself documents as normal and common.
 *   2. `PostPlannerTable` rendered the same panel but only ever called
 *      `setPlanRefusal(null)`, so the persistent panel could not be raised —
 *      a plan-gated creator got the 4-second toast the panel replaces.
 *   3. `PostCalendar` pushed `?scheduledAt=` from eight create affordances and
 *      nothing read it, so "create on this day" pre-filled now + 60 minutes: a
 *      plausible WRONG date, which reads as answered and so is never checked.
 *
 * SOURCE GUARDS, deliberately, for the reason
 * `components/posts/__tests__/planner-load-failure-not-empty.test.ts` gives:
 * these are very heavy client components (drag-and-drop, polling, SSE,
 * framer-motion) and the repo already guards them statically. What is being
 * asserted here is WIRING — that a writer has a reader — which is exactly what
 * source text can prove.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const composer = read("../NewVideoComposer.tsx");
const planner = read("../../PostPlannerTable.tsx");
const calendar = read("../../PostCalendar.tsx");

describe("guards the guard: the three files were really read", () => {
  it("is non-trivial source, not an empty string from a moved path", () => {
    expect(composer.length).toBeGreaterThan(50_000);
    expect(planner.length).toBeGreaterThan(50_000);
    expect(calendar.length).toBeGreaterThan(10_000);
  });
});

describe("composer: a plan refusal reaches the screen", () => {
  it("still holds the refusal as state rather than a 4-second toast", () => {
    expect(composer).toContain("setPlanRefusal({ message, action })");
  });

  it("MOUNTS the notice — the half that was missing", () => {
    expect(composer).toMatch(/\{planRefusal && \(/);
    expect(composer).toContain("<PlanRefusalNotice");
    expect(composer).toContain('testId="composer-plan-refusal"');
    // Reads BOTH fields. A panel wired to the message but not the action is
    // the same dead end with extra chrome.
    expect(composer).toContain("title={planRefusal.message}");
    expect(composer).toContain("action={planRefusal.action}");
  });

  it("shares ONE decision function with the planner and the accounts screen", () => {
    // Never a second, hand-rolled "is this an upgrade error" test — that
    // re-derivation is what `lib/plan/refusal-action.ts` exists to end.
    expect(composer).toContain("planRefusalAction(");
    expect(planner).toContain("planRefusalAction(");
  });
});

describe("planner: the persistent refusal panel can actually be raised", () => {
  it("sets a real refusal, not only null", () => {
    expect(planner).toContain(
      "setPlanRefusal({ message: serverMessage, action })",
    );
  });

  it("still clears it when a row lands, so the wall is not sticky", () => {
    expect(planner).toContain("setPlanRefusal(null)");
  });

  it("keeps the toast for a refusal that names no route", () => {
    // A panel with no exit is a worse dead end than the toast it replaced, so
    // `planRefusalAction` returning null must fall back rather than render an
    // empty wall.
    expect(planner).toMatch(/else toast\.error\(serverMessage\)/);
  });
});

describe("planner: an offline load is a failure, not an empty planner", () => {
  it("marks the failure in the CATCH, not only on a non-ok response", () => {
    // The `!ok` branch always did this. The catch — offline, DNS, an aborted
    // request, a body that is not JSON — only logged, so `posts` stayed [] and
    // a creator with 140 rows was invited to re-create work that exists.
    const start = planner.indexOf("[planner-table] data fetch failed:");
    expect(start).toBeGreaterThan(-1);
    const branch = planner.slice(start, start + 1200);
    expect(branch).toContain("setLoadFailed(true)");
    // Guarded on the poll sequence exactly like the `!ok` branch, so a stale
    // poll cannot mark the current one failed.
    expect(branch).toMatch(/mySeq === fetchSeq\.current/);
  });
});

describe("calendar: create-on-this-day carries the day it was clicked", () => {
  it("routes every affordance through one helper", () => {
    expect(calendar).toContain("const openComposerAt = (when: Date) =>");
    // Both entry points delegate — a second hand-built router.push is how the
    // hour view and the day view drift apart.
    expect(calendar).toMatch(/handleCreateOnDate = \(date: Date\) => \{\s*openComposerAt\(/);
    expect(calendar).toMatch(
      /handleCreateOnHour = \(date: Date, hour: number\) => \{\s*openComposerAt\(/,
    );
  });

  it("states the tab instead of leaning on the page's fallback", () => {
    expect(calendar).toContain("/posts/create?tab=new&scheduledAt=");
  });

  it("has a READER on the composer side", () => {
    // This is the whole point: the parameter existed for months with nothing
    // reading it.
    expect(composer).toContain('.get("scheduledAt")');
    expect(composer).toContain("setScheduledAt(localDatetimeAt(ms))");
  });

  it("ignores a past day rather than seeding a guaranteed error", () => {
    // The calendar scrolls to any month, so "create on this day" on a past day
    // must fall back to the default the finish check can accept.
    expect(composer).toMatch(/if \(!Number\.isFinite\(ms\) \|\| ms <= Date\.now\(\)\) return;/);
  });
});
