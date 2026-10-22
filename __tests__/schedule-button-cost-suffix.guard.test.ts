/**
 * Guard: NO control that schedules a post shows a posting price.
 *
 * ═══ SPEC CHANGE, 2026-10-21 ═══════════════════════════════════════════════
 * This file used to require `PremiumPostCostSuffix` on both schedule buttons,
 * because a boosted post was charged PREMIUM_POST credits per platform (owner,
 * 2026-08-31: *"when it's on boosted why doesnt it show the total cost of
 * credits in the button"*).
 *
 * The owner retired that rail on 2026-10-21: *"disable the credits system
 * except for editing"* and *"for posting boosted posting no longer exists"*.
 * Posting is free on every plan, so a credit figure on a schedule control
 * would be a false price. The guard is inverted, not deleted: a third
 * schedule surface still belongs in the list.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Both files that own a control which creates a scheduled post. */
const SCHEDULE_SURFACES = [
  "components/posts/PlannerSlideout.tsx",
  "components/posts/composer/NewVideoComposer.tsx",
] as const;

const read = (rel: string) =>
  readFileSync(join(process.cwd(), rel), "utf8");

describe("no posting price on the control that schedules", () => {
  for (const rel of SCHEDULE_SURFACES) {
    it(`${rel} mounts no posting-cost suffix or note`, () => {
      const src = read(rel);
      expect(src).not.toMatch(/<PremiumPostCostSuffix\b/);
      expect(src).not.toMatch(/<PremiumPostCostNote\b/);
    });
  }
});
