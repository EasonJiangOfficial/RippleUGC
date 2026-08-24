/**
 * Pin the Latest Posts empty-state locator in e2e/dashboard.spec.ts.
 *
 * PR #1501 rewrote the empty copy and swapped the centred poster for
 * ChartEmpty (`data-chart-empty="true"`). The spec kept matching the old
 * sentence, so the locator never hit and the empty-state half of the
 * assertion was dead. This guard fails in the unit suite if the spec
 * goes back to copy-matching, or if ChartEmpty loses the attribute the
 * spec keys on.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SPEC = path.join(process.cwd(), "e2e/dashboard.spec.ts");
const CHART_KIT = path.join(
  process.cwd(),
  "app/community/dashboard/charts/chart-kit.tsx",
);
const LATEST_POSTS = path.join(
  process.cwd(),
  "app/brand/dashboard/LatestPostsSection.tsx",
);

describe("e2e/dashboard.spec.ts Latest Posts empty locator", () => {
  const spec = readFileSync(SPEC, "utf8");

  it("does not match the pre-#1501 creators-sync sentence", () => {
    expect(spec).not.toContain(
      "No posts yet. Posts appear here as your creators' content syncs.",
    );
  });

  it("scopes ChartEmpty to the Latest Posts card, not the whole page", () => {
    expect(spec).toContain('data-dashboard-card="latestPosts"');
    expect(spec).toContain('[data-chart-empty="true"]');
  });

  it("filled branch locates list rows, not the old space-y-3 PostCard stack", () => {
    expect(spec).not.toContain("locator('.space-y-3");
    expect(spec).toContain("ul > li");
  });

  it("ChartEmpty still exposes the attribute the spec locates", () => {
    const kit = readFileSync(CHART_KIT, "utf8");
    expect(kit).toContain('data-chart-empty="true"');
  });

  it("Latest Posts empty body is still ChartEmpty, not the old poster copy", () => {
    const section = readFileSync(LATEST_POSTS, "utf8");
    expect(section).toContain("<ChartEmpty");
    expect(section).not.toContain(
      "No posts yet. Posts appear here as your creators' content syncs.",
    );
  });
});
