/**
 * The composer's scheduling-step notice, wired end to end.
 *
 * Owner, verbatim: *"for the scheduling section of the plan post flow, if the
 * person selected auto editing, mention how editing might take up to 24 hours
 * and to take that into account when scheduling."*
 *
 * ═══ WHY THIS IS A SOURCE GUARD AND NOT A RENDER TEST ══════════════════════
 * Reaching the `schedule` step of the Plan path in a DOM requires walking six
 * screens AND having at least one INGREDIENT STAGED — and `assets` is internal
 * composer state filled only by a presign → PUT → server-minted-key upload
 * round trip. Simulating that to observe one `<p>` would test the upload mock,
 * not the rule.
 *
 * So the rule itself is a pure predicate with its own exhaustive test
 * (`__tests__/lib/planner/composer-steps.test.ts` — every combination of path ×
 * toggle × asset count), and this file pins the two things that predicate
 * cannot: that the composer actually CALLS it, and that the copy is rendered
 * BEHIND it rather than unconditionally.
 *
 * ⚠️ VISUAL VERIFICATION IS NOT CLAIMED. Nobody has seen this notice on screen;
 * these assertions are about the source, and the appearance of the paragraph
 * (placement, spacing, contrast) needs a screenshot.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * ⚠️ COMMENTS ARE STRIPPED FIRST, INCLUDING THE COMPOSER'S OWN LONG DOCBLOCK
 * ABOUT THIS EXACT FEATURE. Without it a guard here could be satisfied by
 * prose while the JSX said something else entirely — the failure mode that has
 * caught this repo before.
 */
const CODE = readFileSync(
  join(process.cwd(), "components/posts/composer/NewVideoComposer.tsx"),
  "utf8",
)
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("the composer wires the notice to the shared rule", () => {
  it("guards the guard — the stripped source is still the composer", () => {
    // If comment-stripping ever ate the file, every assertion below would be
    // vacuous.
    expect(CODE).toContain("export function NewVideoComposer");
    expect(CODE).toContain('step === "schedule"');
    expect(CODE.length).toBeGreaterThan(10_000);
  });

  it("imports the copy from the module that enforces the hold it describes", () => {
    // The promise ("won't go out until the edit is back") and the enforcement
    // live in one file, so they cannot drift into a lie.
    expect(CODE).toMatch(
      /import\s*\{\s*AUTO_EDIT_SCHEDULE_NOTICE\s*\}\s*from\s*["']@\/lib\/posts\/edit-gates["']/,
    );
  });

  it("derives visibility from the pure predicate, not from an inline condition", () => {
    expect(CODE).toMatch(/showsAutoEditScheduleNotice/);
    expect(CODE).toMatch(
      /const\s+autoEditNoticeVisible\s*=\s*showsAutoEditScheduleNotice\(/,
    );
  });

  it("passes the predicate the three inputs that decide it", () => {
    const call = CODE.slice(
      CODE.indexOf("showsAutoEditScheduleNotice(", CODE.indexOf("const autoEditNoticeVisible")),
    ).slice(0, 300);
    expect(call).toMatch(/\bpath\b/);
    expect(call).toMatch(/\bautoEdit\b/);
    expect(call).toMatch(/assetCount:\s*assets\.length/);
  });

  it("renders the copy ONLY behind that flag — never unconditionally", () => {
    // The regression this exists to catch: someone drops the `&&` while tidying
    // JSX and every creator starts being told their post waits 24 hours.
    const uses = [...CODE.matchAll(/AUTO_EDIT_SCHEDULE_NOTICE/g)];
    // One import + exactly one render site.
    expect(uses).toHaveLength(2);
    expect(CODE).toMatch(
      /\{autoEditNoticeVisible\s*&&\s*\([\s\S]{0,200}?AUTO_EDIT_SCHEDULE_NOTICE/,
    );
  });

  it("puts the notice on the schedule step, where the owner asked for it", () => {
    const scheduleStep = CODE.indexOf('{step === "schedule" && (');
    expect(scheduleStep).toBeGreaterThan(-1);
    const notice = CODE.indexOf("autoEditNoticeVisible &&", scheduleStep);
    expect(notice).toBeGreaterThan(scheduleStep);
    // Inside that step's block, not floating after it.
    expect(notice - scheduleStep).toBeLessThan(1200);
  });

  it("uses semantic type + colour tokens, never a raw hex", () => {
    // `text-control` is the 12px UI voice the V2 type rule established for
    // anything sitting under a control.
    const render = CODE.slice(
      CODE.indexOf("autoEditNoticeVisible &&"),
      CODE.indexOf("autoEditNoticeVisible &&") + 400,
    );
    expect(render).toMatch(/text-control/);
    expect(render).toMatch(/text-themed-/);
    expect(render).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
