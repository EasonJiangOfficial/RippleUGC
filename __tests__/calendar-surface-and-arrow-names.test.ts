/**
 * Two source guards for the pair of defects fixed together in this file's
 * companion commit. Both are the kind that only misbehave in a real browser,
 * on a page no unit test renders, so they are checked at the source level —
 * the same shape as `__tests__/oauth-accounts-return-path.test.ts`.
 *
 *   1. The public landing page linked its "Calendar" tab at `/calendar`.
 *      `app/calendar/` does not exist and never did on this branch: the route
 *      404s. The calendar is a VIEW inside the Auto Poster's Planner tab.
 *      A prospective customer clicking the first page's demo hit a 404.
 *
 *   2. `PostCalendar`'s previous/next arrows were icon-only with no accessible
 *      name. The tell was `e2e/calendar.spec.ts`, which had to find the
 *      forward arrow by `svg.lucide-chevron-right`: a control a test cannot
 *      name is a control a screen reader cannot name.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (p: string) =>
  readFileSync(path.join(process.cwd(), p), "utf8");

/**
 * Comments stripped, so a guard hunting a dead route VALUE is not tripped by
 * prose ABOUT that route. The fix itself leaves a comment reading "There is no
 * `/calendar` route", and those backticks look exactly like a quoted link
 * target to a naive regex — which is how the first run of this guard failed
 * against a file that was already correct.
 */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("landing page's calendar tab does not link at the dead /calendar route", () => {
  const src = read("components/landing/InteractiveDemo.tsx");

  it('has no "/calendar" link target', () => {
    expect(stripComments(src)).not.toMatch(/["'`]\/calendar["'`]/);
  });

  it("points the calendar tab at the Planner tab, which hosts the view", () => {
    expect(src).toContain('calendar: "/posts/create?tab=planner"');
  });
});

describe("PostCalendar's icon-only controls carry accessible names", () => {
  const src = read("components/posts/PostCalendar.tsx");

  /**
   * Every `<button>` element, opening tag through `</button>`.
   *
   * NOT `/<button\b[^>]*>/` — an `onClick={() => …}` attribute contains a
   * literal `>`, so that regex stops mid-attribute and the className never
   * makes it into the match. The first draft of this file passed for exactly
   * that reason: it was searching truncated strings.
   */
  const buttons = src.split("<button").slice(1).map((chunk) => {
    const end = chunk.indexOf("</button>");
    return end === -1 ? chunk : chunk.slice(0, end);
  });

  it("finds the buttons at all (guards against the regex silently matching nothing)", () => {
    expect(buttons.length).toBeGreaterThan(5);
  });

  it("labels the previous/next arrows with the unit the view steps by", () => {
    expect(src).toContain("aria-label={`Previous ${viewMode}`}");
    expect(src).toContain("aria-label={`Next ${viewMode}`}");
  });

  it("labels the hover-revealed + buttons in the week and day views", () => {
    expect(src).toContain(
      'aria-label={`New post on ${format(d, "EEEE, MMMM d")} at ${format(set(d, { hours: hour }), "h:00 a")}`}',
    );
    expect(src).toContain(
      'aria-label={`New post at ${format(set(currentDate, { hours: hour }), "h:00 a")}`}',
    );
  });

  it("reveals those otherwise-invisible + buttons on keyboard focus", () => {
    // `opacity-0` plus a hover-only reveal makes a control that a keyboard
    // user can focus but cannot see. Every `opacity-0` reveal in this file
    // must therefore also answer to `focus:`. NOT `focus-visible:` — Chromium
    // withholds `:focus-visible` from a programmatically focused button, and
    // a control you cannot see at all is better shown once too often.
    const hidden = buttons.filter((b) => b.includes("opacity-0"));
    expect(hidden.length).toBeGreaterThan(0);
    for (const tag of hidden) {
      expect(tag).toContain("focus:opacity-100");
    }
  });

  it("keeps the chevron glyphs out of the accessibility tree", () => {
    for (const glyph of ["ChevronLeft", "ChevronRight"]) {
      const rendered = src.match(new RegExp(`<${glyph}\\b[^>]*>`, "g")) ?? [];
      expect(rendered.length).toBeGreaterThan(0);
      for (const tag of rendered) expect(tag).toContain('aria-hidden="true"');
    }
  });
});
