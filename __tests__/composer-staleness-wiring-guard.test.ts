/**
 * The composer's props are re-spelled field by field in
 * app/posts/create/page.tsx, so a flag the server starts sending stops there
 * unless it is named. That is not hypothetical: the first cut of the
 * dead-account fix computed `tokenExpired` in GET /api/campaigns and filtered
 * on it in the composer, and every unit test passed — while the running app
 * still listed the dead account as a live target, because this one mapping
 * dropped the field on the floor.
 *
 * A source guard, not a render test, because the defect IS the mapping's
 * shape. Asserting the rendered output would need the whole page mounted with
 * a fetch stub, and would still pass if someone re-broke it by rewriting the
 * mapping a different way.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(
  join(process.cwd(), "app/posts/create/page.tsx"),
  "utf8",
);

describe("app/posts/create/page.tsx forwards staleness to the composer", () => {
  it("names the flag in the ComposerAccount mapping", () => {
    const start = source.indexOf("<NewVideoComposer");
    expect(start).toBeGreaterThan(-1);
    // Scope to the WHOLE composer element, not a fixed byte window: the
    // mapping sits behind several long comment blocks now, and a fixed
    // window silently starts cutting the field it is meant to guard.
    const end = source.indexOf("</SectionErrorBoundary>", start);
    expect(end).toBeGreaterThan(start);
    const block = source.slice(start, end);
    expect(block).toContain("tokenExpired");
  });

  it("declares it on the account type it maps from", () => {
    expect(source).toMatch(/tokenExpired\?: boolean;/);
  });
});
