/**
 * The restore script must be safe to re-run after deploy. The new sweep writes
 * the same notification type, and a creator's own switch to normal posting
 * leaves the row exactly as the old sweep did (NORMAL, boostedAt null), so the
 * script is bounded to the OLD sweep's notices and to rows untouched since.
 * The script runs `main()` at import, so this pins the bounds on the source.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const SRC = fs.readFileSync(path.join(process.cwd(), "scripts/restore-lapsed-boosted-deals.ts"), "utf8");

it("reads only the old sweep's notices (its title), never the new sweep's", () => {
  expect(SRC).toMatch(/const OLD_SWEEP_TITLE = "Boosting stopped on ";/);
  expect(SRC).toMatch(/title: \{ startsWith: OLD_SWEEP_TITLE \}/);
});

it("restores only a deal untouched since its last old notice", () => {
  expect(SRC).toMatch(/updatedAt: \{ lte: untouchedUntil \}/);
  expect(SRC).toMatch(/new Date\(last\.getTime\(\) \+ UNTOUCHED_SLACK_MS\)/);
});
