/**
 * The WRITE pills — generation, honesty, and routing.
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

  it("covers add, detach and remove — the verbs the tools actually have", () => {
    const texts = buildAskActionSuggestions({
      campaigns: CAMPAIGNS,
      niches: NICHES,
    }).map((t) => t.text.toLowerCase());

    expect(texts.some((t) => t.startsWith("add "))).toBe(true);
    expect(texts.some((t) => t.includes("attached"))).toBe(true);
    expect(texts.some((t) => t.includes("take the reference"))).toBe(true);
    expect(texts.some((t) => t.includes("clear"))).toBe(true);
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
