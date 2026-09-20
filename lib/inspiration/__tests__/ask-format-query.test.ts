/**
 * Format-aware Ask retrieval — owner report 2026-09-19.
 *
 * The agent must search HOOKS / SCRIPTS / format labels for whatever
 * opening the user described — not leftover caption keywords, and not
 * only the one "top three websites" listicle.
 */
import { describe, it, expect } from "vitest";
import {
  detectAskFormatPattern,
  rewriteAskVideoSearchQuery,
} from "@/lib/inspiration/ask-format-query";
import { classifyAskEntityIntent } from "@/lib/inspiration/ask-intent";
import { heuristicFormat } from "@/lib/inspiration/classify";

const OWNER_VIDEO_ASK = "Give me 5 top three website videos";
const OWNER_HOOK = "These are the top three websites you should check out";
const OWNER_SCRIPT_ASK =
  `The script usually starts something similar to: "${OWNER_HOOK}"`;

describe("detectAskFormatPattern", () => {
  it("reads leftover content after the request frame as the format to find", () => {
    const pattern = detectAskFormatPattern(OWNER_VIDEO_ASK);
    expect(pattern).not.toBeNull();
    expect(pattern!.kind).toBe("content");
    expect(pattern!.hook.toLowerCase()).toContain("top three website");
    expect(pattern!.consumedTokens).toEqual(
      expect.arrayContaining(["three", "website", "websites"]),
    );
    expect(pattern!.needles.some((n) => /top three website/i.test(n))).toBe(
      true,
    );
  });

  it("lifts a pasted hook/script as the thing to search for", () => {
    const pattern = detectAskFormatPattern(OWNER_SCRIPT_ASK);
    expect(pattern).not.toBeNull();
    expect(pattern!.kind).toBe("example");
    expect(pattern!.hook).toBe(OWNER_HOOK);
    expect(pattern!.needles.some((n) => n.includes("top three websites"))).toBe(
      true,
    );
  });

  it.each([
    ["Give me 5 POV first day of school videos", "pov first day of school"],
    ["Show me get ready with me videos", "get ready with me"],
    ["Find day in the life study videos", "day in the life study"],
    [
      "Find videos like stop scrolling if you hate your job",
      "stop scrolling if you hate your job",
    ],
    [
      "Pull storytime videos that start with so this happened",
      "so this happened",
    ],
  ])("understands a different format: %s", (ask, fragment) => {
    const pattern = detectAskFormatPattern(ask);
    expect(pattern, ask).not.toBeNull();
    expect(pattern!.hook.toLowerCase()).toContain(fragment);
  });

  it("does not steal a real view-ranking ask", () => {
    expect(
      detectAskFormatPattern("Find the top 10 viral videos from this week"),
    ).toBeNull();
    expect(
      detectAskFormatPattern("What are the most popular vids for Phrasly right now?"),
    ).toBeNull();
    expect(detectAskFormatPattern("who are the top creators")).toBeNull();
  });
});

describe("rewriteAskVideoSearchQuery", () => {
  it("embeds the leftover content as a Hook: line so it matches video embeddings", () => {
    const rewritten = rewriteAskVideoSearchQuery(OWNER_VIDEO_ASK);
    expect(rewritten).toMatch(/^Hook:/);
    expect(rewritten.toLowerCase()).toContain("top three website");
    expect(rewritten).not.toMatch(/^Give me 5/i);
  });

  it("uses the pasted hook as the embedding text", () => {
    const rewritten = rewriteAskVideoSearchQuery(OWNER_SCRIPT_ASK);
    expect(rewritten).toContain(`Hook: ${OWNER_HOOK}`);
  });

  it("rewrites any described opening, not only listicles", () => {
    const rewritten = rewriteAskVideoSearchQuery(
      "Give me 5 POV first day of school videos",
    );
    expect(rewritten).toMatch(/^Hook:/);
    expect(rewritten.toLowerCase()).toContain("pov first day of school");
  });

  it("leaves a bare topic ask untouched", () => {
    expect(rewriteAskVideoSearchQuery("Phrasly")).toBe("Phrasly");
  });
});

describe("classifyAskEntityIntent: format vs popularity", () => {
  it("does not view-rank a described-format ask", () => {
    const intent = classifyAskEntityIntent(OWNER_VIDEO_ASK);
    expect(intent.entity).toBe("video");
    expect(intent.popularityRanked).toBe(false);
    expect(
      classifyAskEntityIntent("Give me 5 POV first day of school videos")
        .popularityRanked,
    ).toBe(false);
  });

  it("still view-ranks a request for the top videos", () => {
    expect(
      classifyAskEntityIntent("What are the most popular vids for Phrasly right now?")
        .popularityRanked,
    ).toBe(true);
    expect(
      classifyAskEntityIntent("Find the top 10 viral videos from this week")
        .popularityRanked,
    ).toBe(true);
  });
});

describe("heuristicFormat: spoken top-N hooks", () => {
  it("labels a 'top three websites' hook as a listicle", () => {
    expect(
      heuristicFormat({
        hook: OWNER_HOOK,
        caption: null,
        transcript: null,
      }),
    ).toBe("Listicle / tips");
  });
});
