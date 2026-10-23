/**
 * Landing page workflow strip — THE WHOLE STRIP IS GONE, and so is every
 * "Coming Soon" label it once carried.
 *
 * ═══ WHY THIS GUARD FLIPPED A SECOND TIME ══════════════════════════════════
 * Round one: the file PINNED `comingSoon: true` on "Editing" and "Warming Up
 * Account" and a 9px "Coming Soon" line on each. Owner directive 2026-08-08,
 * with a screenshot of this exact strip: *"in v2 remove commign soon from
 * everything"*. The flag, both render branches and the label were deleted and
 * this suite was inverted to pin their absence.
 *
 * Round two, and the reason this file reads the way it does now — owner,
 * 2026-09-03, pointing at the strip itself (the "WORKFLOW" eyebrow, "You
 * create. We handle the rest.", the six steps and the three stat cards):
 * *"get rid of this section"*. Then, for everything else between the hero and
 * the pricing block: *"lowkey get rid of everything ... except for the new
 * sections im telling you to make"*.
 *
 * ⛔ SO THIS SUITE IS NOT DELETED AND IS NOT SKIPPED, and that is deliberate.
 * The `comingSoon` flag has been re-added to this page ONCE already after
 * being removed, and the words it prints go straight to the marketing page.
 * A guard whose subject was deleted still has a job: it now proves the strip
 * did not quietly grow back, WITH its label, on a page nobody re-reads.
 *
 * ⚠️ WHAT MOVED, so a reader does not go looking for a hole:
 *   · The repo-wide "Coming Soon" ban (every live surface under `app/` +
 *     `components/`) lives in `__tests__/design/no-coming-soon.test.ts` and is
 *     derived from the tree. It is the stronger guard and it is untouched.
 *   · The 26 `workflow.*` catalogue keys are deleted from all five locales;
 *     `lib/i18n/__tests__/id-catalogue.test.ts` carries the ledger and the
 *     lowered floor.
 *
 * `app/LandingClient.tsx` is a heavy "use client" component (framer-motion,
 * browser-only nav state, a canvas hero), so a full jsdom render is both slow
 * and fragile. This mirrors the repo's static-source guard convention
 * (`landing-nav-no-marketplace.test.ts`, `landing-no-ai-feedback.test.ts`).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { stripComments } from "../../__tests__/design/strip-comments";

const raw = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");
// Comments are stripped for every LIVE-code assertion: the tombstone inside
// LandingClient, and this suite's own explanation, legitimately name the
// retired flag and the deleted copy while explaining why they are retired.
// Matching raw text would fail on prose — the repo's standing rule for source
// guards.
const source = stripComments(raw);

describe("the landing workflow strip is deleted (owner, 2026-09-03)", () => {
  it("the stripper still works on this file (guards the guard)", () => {
    // If stripComments ever returned "" (or ate the whole file), every
    // absence assertion below would pass vacuously. `stripComments` preserves
    // offsets by blanking rather than removing, so the lengths must match.
    expect(raw.length).toBeGreaterThan(20_000);
    expect(source.length).toBe(raw.length);
    // ⚠️ THE POSITIVE CONTROL IS NOW A SURVIVING SECTION, not a deleted one.
    // It used to be the Filming step literal, which is exactly the string this
    // file now forbids — a control has to be something that is still true.
    expect(source).toContain('id="pricing"');
    expect(source).toContain("<HeroRivers />");
    // Independent of this page's contents: the matcher DOES fire on live code
    // and does NOT fire on the same words in a comment.
    expect(stripComments("const x = { comingSoon: true };")).toMatch(/comingSoon/);
    expect(stripComments("// comingSoon\n/* Coming Soon */\n")).not.toMatch(
      /coming[^A-Za-z]{0,8}soon/i,
    );
  });

  it("no live code carries a comingSoon flag or a 'Coming Soon' label", () => {
    expect(source).not.toMatch(/comingSoon/);
    expect(source).not.toMatch(/coming[^A-Za-z]{0,8}soon/i);
    expect(source).not.toMatch(/>Coming Soon<\/p>/);
    // The render branches that read the flag are gone too — not just the data.
    expect(source).not.toMatch(/"comingSoon" in item/);
  });

  it("neither step list exists any more — no step data, in either copy", () => {
    // The strip shipped the SAME six steps twice: a desktop `TIMELINE_STEPS`
    // const and a mobile inline array. Both are gone, so neither the const nor
    // a single `step:` entry may survive.
    expect(source).not.toMatch(/TIMELINE_STEPS/);
    expect(source).not.toMatch(/TIMELINE_STEP_KEYS/);
    expect(source).not.toMatch(/\bstep:\s*"/);
    expect(source).not.toMatch(/\bautomated:\s*(true|false)/);
    for (const label of [
      "Finding Inspiration",
      "Filming",
      "Warming Up Account",
      "Tracking Payment",
      "Doesn't affect views",
    ]) {
      expect(source).not.toContain(label);
    }
  });

  it("the strip's own copy and its catalogue keys are gone from the page", () => {
    // Owner: *"get rid of this section"*, framing the eyebrow, the headline
    // and the three stat cards under it.
    for (const key of [
      "workflow.eyebrow",
      "workflow.headingLead",
      "workflow.headingAccent",
      "workflow.subhead",
      "workflow.stepsAutomated",
      "workflow.savedPerMonth",
      "workflow.extraEarning",
      "workflow.maxNote",
      "workflow.maxEarningsNote",
      "workflow.tagAutomated",
      "workflow.tagYou",
    ]) {
      expect(source).not.toContain(key);
    }
    // No `workflow.*` key at all, so a NEW one cannot be added back either.
    expect(source).not.toMatch(/["']workflow\./);
    expect(source).not.toContain("You create. We handle");
    // The animated stat counters the strip owned went with it.
    expect(source).not.toMatch(/AnimatedCounter/);
  });

  it("the four other sections named in the same walkthrough are gone too", () => {
    /**
     * ⚠️ ONE SUITE, FIVE SECTIONS, ON PURPOSE. They were deleted in a single
     * instruction and they share one failure mode: a revert of
     * `app/LandingClient.tsx` brings them ALL back at once. Splitting them
     * across five files would mean five reds saying the same thing, and four
     * of those files would have had to be invented today.
     *
     * Owner, verbatim, in order down the page: *"get rid of this too"*
     * (SCHEDULING), *"get rid of this"* (EARNINGS), *"and this"* (DASHBOARD),
     * *"and this get rid of it"* (AUTO-SCHEDULE).
     */
    for (const prefix of [
      "scheduling.",
      "earningsSection.",
      "dashboard.",
      "drive.",
      "more.",
      "finalCta.",
      "logos.",
    ]) {
      expect(source).not.toContain(`"${prefix}`);
    }
    for (const copy of [
      "Schedule once, publish",
      "dollar you earn",
      "command center",
      "Drop videos in Drive",
      "Now posting",
    ]) {
      expect(source).not.toContain(copy);
    }
    // The anchors those sections owned, and therefore the nav/footer links
    // that pointed at them. A link to a dead `#` anchor scrolls nowhere and
    // reports success, which is worse than no link.
    expect(source).not.toContain('id="features"');
    expect(source).not.toContain('id="how-it-works"');
    expect(source).not.toContain('href="#features"');
    expect(source).not.toContain('href="#how-it-works"');
    expect(source).not.toContain("nav.features");
    expect(source).not.toContain("nav.howItWorks");
    expect(source).not.toContain("footer.features");
    expect(source).not.toContain("footer.howItWorks");
  });

  it("what the owner KEPT is still mounted, in order", () => {
    /**
     * ⛔ THE POINT OF THIS CASE. Every assertion above is an absence, and a
     * file deleted down to `export default function () { return null }` would
     * satisfy all of them. Owner: *"lowkey get rid of everything EXCEPT for
     * the new sections im telling you to make"* — so the keep list is as much
     * of the instruction as the delete list, and it is pinned here by source
     * ORDER, not merely by presence.
     */
    // ⚠️ `<WordStack />` IS IN THIS LIST NOW. It is the one thing the owner
    // asked to be BUILT in the same instruction that deleted everything else
    // (*"except for the new sections im telling you to make"*), so a deletion
    // sweep that took it out with the rest would satisfy every absence above
    // and still be wrong. Its own behaviour is pinned by
    // `components/landing/__tests__/word-stack-motion.test.ts`; what this
    // line pins is that it is MOUNTED, and mounted between the hero and the
    // pricing block rather than anywhere else.
    const order = [
      "<nav",
      "<HeroRivers />",
      "<WordStack />",
      'id="pricing"',
      "<footer",
    ].map((needle) => {
      const at = source.indexOf(needle);
      expect(at, `${needle} is missing from the landing page`).toBeGreaterThan(-1);
      return at;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
