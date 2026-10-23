/**
 * /inspiration header simplification — owner pass, 2026-08.
 *
 * Walking the page he asked, screenshot by screenshot, for the SAME thing in
 * six places: "make the inspiration section more simple, remove the subtext
 * and mini text above the title" (page header), "remove live feed and video
 * counter" (Trending now), "remove your watchlist" (Tracked competitors),
 * "same with this remove the mini text and the counter of creators" (Popular
 * creators), "remove mini text" (Trending formats).
 *
 * The "mini text above the title" is <SectionHeader>'s `eyebrow`; the two
 * counters are its `meta`. Both props still EXIST, because
 * <AllCreatorsSection> passes both — that hub is an ADMIN surface mounted from
 * AdminInspirationTab and deliberately kept off /inspiration (pinned by
 * creators-hub-consolidation.test.ts in this directory), so the owner never
 * saw it and it was not his to lose. That asymmetry is the whole reason this
 * guard exists: "no eyebrows anywhere" would be wrong, and "no eyebrow in
 * TrendingNowSection.tsx" would be a hand-maintained list that rots the moment
 * a fifth section lands.
 *
 * So the set of files under scrutiny is DERIVED: transitively import-walk
 * <InspirationCreatorsPage> and keep whichever of those files renders a
 * <SectionHeader>. A new page section is covered the day it is added; the
 * admin hub is excluded because the import walk genuinely cannot reach it.
 *
 * Source is comment-stripped first (__tests__/design/strip-comments.ts) — the
 * prose above and the rationale comments left at each call site both name the
 * removed labels, and a guard that a comment can satisfy is not a guard.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { stripComments } from "@/__tests__/design/strip-comments";

const DIR = join(process.cwd(), "components", "inspiration");
const ENTRY = "InspirationCreatorsPage.tsx";

function read(file: string): string {
  return stripComments(readFileSync(join(DIR, file), "utf-8"));
}

/**
 * Transitive closure of relative imports from the page entry, restricted to
 * components/inspiration (the only directory that can render a SectionHeader).
 */
function pageReachableFiles(): Set<string> {
  const seen = new Set<string>();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = read(file);
    // `from "./Foo"` — the sibling-import form every section uses.
    for (const m of src.matchAll(/from\s+"\.\/([A-Za-z0-9_-]+)"/g)) {
      for (const ext of [".tsx", ".ts"]) {
        try {
          readFileSync(join(DIR, m[1] + ext), "utf-8");
          queue.push(m[1] + ext);
          break;
        } catch {
          // Not this extension — try the next.
        }
      }
    }
  }
  return seen;
}

/** Every `<SectionHeader ... />` element in `src`, as raw prop text. */
function sectionHeaderElements(src: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const start = src.indexOf("<SectionHeader", from);
    if (start === -1) break;
    let i = start + "<SectionHeader".length;
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (depth === 0 && c === "/" && src[i + 1] === ">") break;
      i += 1;
    }
    out.push(src.slice(start, i));
    from = i + 1;
  }
  return out;
}

const reachable = pageReachableFiles();
const pageSections = [...reachable]
  .filter((f) => f !== "SectionHeader.tsx")
  .filter((f) => sectionHeaderElements(read(f)).length > 0)
  .sort();

describe("/inspiration — the guard's own subject set is derived, not typed out", () => {
  it("reaches the four sections the owner screenshotted, via the page's imports", () => {
    // If this ever shrinks to nothing the assertions below would pass
    // vacuously, which is the failure mode that makes source guards useless.
    expect(pageSections).toEqual([
      "CampaignInspirationPanel.tsx",
      "PopularCreatorsSection.tsx",
      "TrendingFormatsSection.tsx",
      "TrendingNowSection.tsx",
    ]);
  });

  it("cannot reach the admin creators hub — that is why it keeps its label", () => {
    expect(reachable.has("AllCreatorsSection.tsx")).toBe(false);
  });
});

describe("/inspiration sections — no eyebrow, no counter pill", () => {
  it.each(pageSections)("%s passes no eyebrow to SectionHeader", (file) => {
    for (const el of sectionHeaderElements(read(file))) {
      expect(el).not.toMatch(/\beyebrow\s*=/);
    }
  });

  it.each(pageSections)("%s passes no meta to SectionHeader", (file) => {
    // `meta` is where both counters lived ("24 videos", "129 creators").
    for (const el of sectionHeaderElements(read(file))) {
      expect(el).not.toMatch(/\bmeta\s*=/);
    }
  });

  it("the two counter strings are gone from the sections that rendered them", () => {
    expect(read("TrendingNowSection.tsx")).not.toContain("{items.length} videos");
    expect(read("PopularCreatorsSection.tsx")).not.toContain(
      "{creators.length} creators",
    );
  });

  it("passes no description to SectionHeader either, since 2026-08-31", () => {
    // ⛔ HE ASKED. This assertion used to say the opposite — "deleting copy
    // nobody asked to delete is loss, not simplification" — and named itself
    // as the place a later decision would be recorded. This is that record:
    // one screenshot per section, captioned *"remove this subtext"* and
    // *"same with this"*, for all four of Trending now, Tracked competitors,
    // Popular creators and Trending formats.
    //
    // Inverted rather than deleted, for the same reason as the eyebrow and
    // meta guards above: a test that merely STOPS checking lets the sentence
    // grow back one line at a time.
    //
    // ⚠️ Nothing is orphaned. Every one of these four renders a grid, a
    // skeleton, an <ErrorRetry> or an <EmptyState> with its own copy directly
    // under the header in every state, so no bare heading stands over blank
    // space and no section had to be hidden.
    for (const file of pageSections) {
      for (const el of sectionHeaderElements(read(file))) {
        expect(el).not.toMatch(/\bdescription\s*=/);
      }
    }
  });
});

describe("SectionHeader — eyebrow survives as an OPTIONAL prop", () => {
  const src = read("SectionHeader.tsx");

  it("declares eyebrow optional rather than deleting it", () => {
    expect(src).toMatch(/eyebrow\?:\s*string/);
  });

  it("renders nothing at all when no eyebrow is supplied", () => {
    // Not `{eyebrow}` inside an always-rendered <p> — that would leave the
    // empty accent dot and the line's vertical space behind.
    expect(src).toMatch(/\{eyebrow\s*&&\s*\(/);
  });

  it("keeps meta optional for the one caller that still counts things", () => {
    expect(src).toMatch(/meta\?:/);
  });
});

describe("the admin creators hub keeps what the owner never saw", () => {
  const src = stripComments(
    readFileSync(join(DIR, "AllCreatorsSection.tsx"), "utf-8"),
  );

  it("still labels itself 'Admin tools' and still counts creators", () => {
    const [el] = sectionHeaderElements(src);
    expect(el).toMatch(/eyebrow="Admin tools"/);
    expect(el).toMatch(/\bmeta\s*=/);
  });
});

describe("/inspiration page header — title only", () => {
  const src = read(ENTRY);

  it("dropped the 'Research desk' eyebrow and its compass", () => {
    expect(src).not.toContain("Research desk");
    expect(src).not.toContain("Compass");
  });

  it("dropped the paragraph of subtext under the title", () => {
    expect(src).not.toContain("Ask the research agent");
  });

  it("still renders the title itself", () => {
    expect(src).toContain("Find your next");
  });
});

describe("AskPanel heading names the agent the plan actually gets", () => {
  // Only MAX reaches the research agent; PRO and Lite UGM students are answered
  // by the help agent, so an unconditional "Ask the research agent" misled them.
  const panel = read("AskPanel.tsx");
  it("promises research only when canResearch", () => {
    expect(panel).toContain('canResearch ? "Ask the research agent" : "Ask the Ripple assistant"');
    expect(panel).toContain('canResearch ? "Research console" : "Help console"');
  });
});
