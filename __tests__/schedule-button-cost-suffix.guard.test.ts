/**
 * Guard: EVERY control that schedules a post carries the price on the button.
 *
 * ═══ WHAT BROKE, TWICE ═════════════════════════════════════════════════════
 * Owner, 2026-08-27: *"you need to mention the cost … I dont see a credit cost
 * for anythign right now in the ui"*. Owner again, 2026-08-31, on a boosted
 * composer with three accounts ticked and a plain blue button: *"when it's on
 * boosted why doesnt it show the total cost of credits in the button"*.
 *
 * Both times the fix landed on ONE surface. `PlannerSlideout` got
 * `PremiumPostCostSuffix` on its "Schedule Post" button;
 * `composer/NewVideoComposer` got only the SENTENCE above its "Schedule it"
 * button and no figure on the button itself. A price that appears on one
 * schedule control and not the other is the same defect, reported a third
 * time.
 *
 * ═══ WHY A SOURCE GUARD RATHER THAN A RENDER TEST ══════════════════════════
 * What the suffix RENDERS is already covered, thoroughly, and from the rate
 * table rather than a literal:
 *   components/credits/__tests__/action-cost-note.test.tsx  — the component
 *   components/posts/__tests__/post-rail-toggle-ui.test.tsx — the toggle moves
 *     the figure on the slide-out's real button
 * Neither can catch the actual regression, which is a surface that never
 * MOUNTS it. That is a wiring fact, so this asserts the wiring: both files
 * import the suffix and both mount it. It is a floor — a third schedule
 * surface should be added to the list, not the list deleted.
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

describe("the price is on the control that spends it", () => {
  for (const rel of SCHEDULE_SURFACES) {
    it(`${rel} mounts PremiumPostCostSuffix on its schedule button`, () => {
      const src = read(rel);
      expect(src).toContain("PremiumPostCostSuffix");
      expect(src).toMatch(/<PremiumPostCostSuffix\b/);
    });

    it(`${rel} derives the figure instead of typing one`, () => {
      const src = read(rel);
      // The unit price only ever arrives on the wire as
      // `balance.postCostCredits` and is multiplied inside the component. A
      // surface that types 0.5 / 1.5 into a schedule label has re-priced the
      // rate table, which is the bug class this repo has already paid for.
      const mounts = src.match(/<PremiumPostCostSuffix[\s\S]*?\/>/g) ?? [];
      expect(mounts.length).toBeGreaterThan(0);
      for (const mount of mounts) {
        expect(mount).not.toMatch(/\b0\.5\b|\b1\.5\b/);
        // Facebook shares the Instagram account but is a paid delivery. Pin
        // the live count's derivation, not the obsolete account-count syntax.
        const count = mount.match(/platformCount=\{(\w+)\}/)?.[1];
        expect(count).toBeDefined();
        const derived = src.match(new RegExp(`const ${count} = ([^\\n]+);`))?.[1] ?? "";
        if (rel.includes("NewVideoComposer")) {
          expect(count).toBe("billablePlatforms");
          // Billable Boosted targets only (every platform today, Snapchat included).
          expect(derived).toMatch(/^billableBoostedTargetCount\(accountIds\.map\([^\n]+\) \+ \(premiumRail \?/);
          expect(derived).toContain("accountIds.includes(a.id)");
          expect(derived).toContain('a.provider === "PARTNER"');
          expect(derived).toContain('a.platform === "INSTAGRAM"');
          // The deal value is not link-gated: the helper counts it only when the Page is linked.
          expect(derived).toContain("previewsFacebookCrosspost(facebookByAccount[a.id], a)");
        } else if (count === "existingBillablePlatforms") {
          expect(derived).toMatch(/^billableBoostedTargetCount\(\(existingPost\?\.targets \?\? \[\]\)\.map\(t => t\.connectedAccount\.platform\)\) \+/);
          expect(derived).toContain("existingPost?.premiumRail");
          expect(derived).toContain("existingPost.targets.filter");
          expect(derived).toContain('t.connectedAccount.platform === "INSTAGRAM"');
          // A pre-send NULL target follows the UGC deal (fbOn), a stored value is
          // the post's own choice; a sent target counts only what it stored.
          expect(derived).toContain("fbOn(t)");
          expect(src).toMatch(/const fbOn = \(t[^)]*\)[^=]*=>[\s\S]{0,400}previewsFacebookCrosspost\(t\.igFacebookCrosspost/);
          expect(src).toMatch(/const fbOn = [\s\S]{0,400}t\.igFacebookCrosspost === true/);
        } else {
          expect(count).toBe("scheduleBillablePlatforms");
          expect(derived).toMatch(/^billableBoostedTargetCount\(\[\.\.\.selectedAccounts\]\.map\([^\n]+\) \+ \(premiumRail \?/);
          expect(derived).toContain("selectedAccounts.has(a.id)");
          expect(derived).toContain('a.provider === "PARTNER"');
          expect(derived).toContain('a.platform === "INSTAGRAM"');
          expect(derived).toContain("previewsFacebookCrosspost(swelloInstagramByAccount[a.id], a)");
        }
        expect(derived).toMatch(/\.length : 0\)$/);
      }
    });
  }
});
