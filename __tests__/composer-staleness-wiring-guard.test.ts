/**
 * The composer's props are re-spelled field by field in
 * app/posts/create/page.tsx, so a flag the server starts sending stops there
 * unless it is named. That is not hypothetical: the first cut of the
 * dead-account fix computed `tokenExpired` / `needsProviderReconnect` in
 * GET /api/campaigns and filtered on them in the composer, and every unit
 * test passed — while the running app still listed the dead account as a
 * live target, because this one mapping dropped both fields on the floor.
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
  it("names both flags in the ComposerAccount mapping", () => {
    const start = source.indexOf("<NewVideoComposer");
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, start + 2000);
    expect(block).toContain("tokenExpired");
    expect(block).toContain("needsProviderReconnect");
  });

  it("declares them on the account type it maps from", () => {
    expect(source).toMatch(/tokenExpired\?: boolean;/);
    expect(source).toMatch(/needsProviderReconnect\?: boolean;/);
  });
});
