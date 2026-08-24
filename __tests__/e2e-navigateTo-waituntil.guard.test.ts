/**
 * `e2e/helpers.ts#navigateTo` must not wait for networkidle.
 *
 * WHY: Playwright's default test timeout is 30s. The first navigation after
 * a nuked `.next` spends that budget in Next's compile, and the failure lands
 * on whichever spec happens to touch a heavy route first. Readiness is the
 * caller's `expect(...).toBeVisible({ timeout })`.
 *
 * Source guard so it fails in the unit suite rather than a 16-minute
 * Playwright run. Sibling of `__tests__/e2e-single-login-helper.test.ts`.
 */

import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

const HELPERS = path.join(process.cwd(), "e2e", "helpers.ts");

describe("navigateTo does not wait for networkidle", () => {
  it("page.goto uses waitUntil: domcontentloaded", () => {
    const source = fs.readFileSync(HELPERS, "utf8");
    const start = source.indexOf("export async function navigateTo(");
    expect(start, "e2e/helpers.ts no longer exports `navigateTo`").toBeGreaterThan(
      -1,
    );
    const rest = source.slice(start);
    const end = rest.indexOf("\nexport ");
    const body = end === -1 ? rest : rest.slice(0, end);

    expect(body).toContain("waitUntil: 'domcontentloaded'");
    expect(body).not.toMatch(/waitUntil:\s*['"]networkidle['"]/);
  });
});
