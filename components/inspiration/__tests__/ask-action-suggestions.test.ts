/**
 * The WRITE pills — generation, honesty, and routing.
 *
 * ⚠️ CUT FROM FOUR PILLS TO TWO ON 2026-09-02. Owner: *"Only choose four
 * options to keep"*, on the `ASK THE AGENT` panel. Kept: ADD and REMOVE.
 * Cut: "Plan a week of rows ... each with its reference attached" and "Take
 * the reference videos off my upcoming <deal> planner rows". Cutting a pill
 * does NOT cut a capability — both write tools are untouched and either can
 * still be asked for by typing.
 *
 * Three separate promises are pinned here, and they fail for three different
 * reasons on purpose:
 *
 *  1. GENERATED, NOT HARDCODED. The sentences name the creator's own campaign
 *     and niche, and name NOTHING when those fetches are empty. A pill naming
 *     a campaign the creator does not have is worse than no pill.
 *  2. NOTHING PROMISED THAT THE AGENT CANNOT DO. The agent has exactly two
 *     write tools (`propose_planner_rows`, `unplan_planner_rows`). Attaching a
 *     reference to a row that ALREADY EXISTS is not one of them, so no pill may
 *     offer it.
 *  3. EVERY SENTENCE ROUTES TO RESEARCH. The fast help path has no tools; a
 *     write pill that lands there gets an essay about doing it by hand, which
 *     is the exact failure the planner-writing feature exists to close.
 */
import { describe, it, expect } from "vitest";

import { buildAskActionSuggestions } from "../ask-shared";
import { classifyRippleAgentRoute } from "@/lib/agent/ripple-agent-route";

const CAMPAIGNS = [{ name: "Phrasly" }, { name: "Nexlev" }];
const NICHES = [{ name: "Study" }, { name: "Finance" }];

describe("buildAskActionSuggestions", () => {
  it("is built from the creator's own campaign and niche", () => {
    const texts = buildAskActionSuggestions({
      campaigns: CAMPAIGNS,
      niches: NICHES,
    }).map((s) => s.text);

    expect(texts.some((t) => t.includes("Phrasly"))).toBe(true);
    expect(texts.some((t) => t.includes("Study"))).toBe(true);
    // The owner's worked example, reproduced: quantity + campaign + niche +
    // window in one sentence, because that is every field the router extracts.
    const add = texts.find((t) => t.startsWith("Add "));
    expect(add).toBeDefined();
    expect(add).toContain("7");
    expect(add).toContain("Phrasly");
    expect(add).toContain("Study");
    expect(add).toContain("this week");
  });

  it("names no campaign and no niche when the creator has none", () => {
    const texts = buildAskActionSuggestions({}).map((s) => s.text);

    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      expect(t).not.toContain("Phrasly");
      expect(t).not.toContain("undefined");
      expect(t).not.toContain("null");
      // The fallbacks are true for everybody, never an invented name.
      expect(t.trim()).not.toMatch(/\s{2,}/);
    }
  });

  it("marks every action pill as a write", () => {
    for (const s of buildAskActionSuggestions({ campaigns: CAMPAIGNS })) {
      expect(s.kind).toBe("do");
    }
  });

  it("is exactly TWO pills — add and remove, the two ends of the same job", () => {
    // Cut from four to two on 2026-09-02, owner: "Only choose four options to
    // keep" — two writes and two questions, so the panel still shows both
    // kinds of thing the agent can do. Four writes would read as a bulk-edit
    // tool; four questions would hide that it can act at all.
    const texts = buildAskActionSuggestions({
      campaigns: CAMPAIGNS,
      niches: NICHES,
    }).map((t) => t.text.toLowerCase());

    expect(texts).toHaveLength(2);
    expect(texts[0].startsWith("add ")).toBe(true);
    expect(texts[1]).toContain("clear");
  });

  it("degrades readably when the creator has no UGC Deal and no niche", () => {
    // The pill is generated, so both tokens can be missing on a brand-new
    // account. It must still read as a sentence a creator would type.
    const texts = buildAskActionSuggestions({}).map((s) => s.text);

    expect(texts).toEqual([
      "Add 7 videos to my planner from the top trending videos this week",
      "Clear my empty planner rows that still have no videos on them",
    ]);
  });

  it("never offers to attach a reference to a row that already exists", () => {
    // `propose_planner_rows` attaches ONLY while adding a new row. There is no
    // attach-to-existing tool, so this wording would always fail.
    for (const s of buildAskActionSuggestions({
      campaigns: CAMPAIGNS,
      niches: NICHES,
    })) {
      expect(s.text.toLowerCase()).not.toMatch(
        /attach .*(to|onto) (my|the) (existing|current)/,
      );
    }
  });

  it("routes every action pill to the research path, which is where the tools live", () => {
    const sets = [
      buildAskActionSuggestions({ campaigns: CAMPAIGNS, niches: NICHES }),
      buildAskActionSuggestions({}),
    ];
    for (const set of sets) {
      for (const s of set) {
        expect(classifyRippleAgentRoute(s.text)).toBe("research");
      }
    }
  });
});
