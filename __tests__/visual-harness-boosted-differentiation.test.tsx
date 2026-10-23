import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("per-post rail picker stays gone", () => {
  it("PremiumRailControl is deleted — the campaign owns the rail", () => {
    expect(
      existsSync(
        path.join(
          process.cwd(),
          "components/posts/composer/PremiumRailControl.tsx",
        ),
      ),
    ).toBe(false);
  });
});
