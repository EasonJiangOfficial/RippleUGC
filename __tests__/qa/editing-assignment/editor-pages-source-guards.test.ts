/**
 * editing-assignment-06 / -07 — two /editor pages that break for the editors
 * who reach them (both are unlinked since 2026-08-27 but still served; see
 * app/editor/layout.tsx:143).
 *
 * -06 /editor/roadmap renders "Something went wrong" for EVERY editor (lane
 *     screenshot shot-E1-roadmap.png; app.log: "Functions cannot be passed
 *     directly to Client Components … lessonHref={function lessonHref}").
 *     Cause: app/editor/roadmap/page.tsx:61 passes a function prop from a
 *     server component.
 * -07 /editor/course 404s an APPROVED editor who has not pressed the onboarding
 *     acknowledgement, although app/editor/layout.tsx:94 exempts that path so
 *     they can reach it. Cause: app/editor/course/page.tsx:40 calls
 *     requireEditor() without allowIncompleteOnboarding.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("editing-assignment-06: the roadmap page hands a function to a client component", () => {
  it("app/editor/roadmap/page.tsx is a server component and must not pass lessonHref as a function literal", () => {
    const src = read("app/editor/roadmap/page.tsx");
    const isClient = /^\s*["']use client["']/m.test(src);
    const passesFunction = /lessonHref=\{\s*\(/.test(src);
    // FAILS TODAY
    expect(isClient || !passesFunction).toBe(true);
  });
});

describe("editing-assignment-07: the course page contradicts the layout's onboarding exemption", () => {
  it("a path in ONBOARDING_LOCK_EXEMPT_PATHS must call requireEditor({ allowIncompleteOnboarding: true })", () => {
    const layout = read("app/editor/layout.tsx");
    expect(layout).toMatch(/ONBOARDING_LOCK_EXEMPT_PATHS = \[[^\]]*"\/editor\/course"/);
    const page = read("app/editor/course/page.tsx");
    // FAILS TODAY: `requireEditor()` with no options → 403 → notFound() for the exempted editor.
    expect(page).toMatch(/requireEditor\(\s*\{[^}]*allowIncompleteOnboarding:\s*true/);
  });
});
