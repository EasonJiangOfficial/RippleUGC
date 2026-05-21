import { describe, it, expect } from "vitest";
import { extractHook, buildEmbeddingInput } from "@/lib/inspiration/enrich";
import {
  heuristicFormat,
  normalizeFormatLabel,
  classifyFormat,
  KNOWN_FORMATS,
} from "@/lib/inspiration/classify";

describe("extractHook", () => {
  it("takes the first sentence of the transcript", () => {
    expect(
      extractHook("This changed my life. Then a lot more happened.", null),
    ).toBe("This changed my life.");
  });

  it("handles a transcript with no terminal punctuation", () => {
    const hook = extractHook("just a long run on transcript with no period", null);
    expect(hook).toBe("just a long run on transcript with no period");
  });

  it("caps an extremely long run-on transcript", () => {
    const longHook = extractHook("word ".repeat(100).trim(), null);
    expect(longHook).not.toBeNull();
    expect(longHook!.length).toBeLessThanOrEqual(181);
    expect(longHook!.endsWith("…")).toBe(true);
  });

  it("falls back to the first caption line when there is no transcript", () => {
    expect(extractHook(null, "POV: you found the best app\n#fyp #viral")).toBe(
      "POV: you found the best app",
    );
  });

  it("skips a caption line that is only hashtags", () => {
    expect(
      extractHook(null, "#fyp #viral #foryou\nThe real hook is here"),
    ).toBe("The real hook is here");
  });

  it("returns null when both transcript and caption are empty", () => {
    expect(extractHook(null, null)).toBeNull();
    expect(extractHook("   ", "   ")).toBeNull();
  });

  it("prefers the transcript over the caption", () => {
    expect(
      extractHook("Spoken hook here.", "Caption hook here"),
    ).toBe("Spoken hook here.");
  });

  it("collapses whitespace in the transcript", () => {
    expect(extractHook("Hello    there.   More.", null)).toBe("Hello there.");
  });
});

describe("buildEmbeddingInput", () => {
  it("orders hook, caption then transcript", () => {
    const input = buildEmbeddingInput({
      hook: "H",
      caption: "C",
      transcript: "T",
    });
    expect(input).toBe("Hook: H\nCaption: C\nTranscript: T");
  });

  it("omits missing parts", () => {
    expect(
      buildEmbeddingInput({ hook: "H", caption: null, transcript: null }),
    ).toBe("Hook: H");
  });

  it("returns an empty string when everything is null", () => {
    expect(
      buildEmbeddingInput({ hook: null, caption: null, transcript: null }),
    ).toBe("");
  });
});

describe("heuristicFormat", () => {
  it("classifies a tutorial", () => {
    expect(
      heuristicFormat({ hook: "How to edit your videos fast", caption: null, transcript: null }),
    ).toBe("Tutorial / how-to");
  });

  it("classifies an unboxing", () => {
    expect(
      heuristicFormat({ hook: null, caption: "just unbox this with me", transcript: null }),
    ).toBe("Product unboxing");
  });

  it("classifies a POV hook", () => {
    expect(
      heuristicFormat({ hook: "POV: it's your first day", caption: null, transcript: null }),
    ).toBe("POV hook");
  });

  it("classifies a listicle", () => {
    expect(
      heuristicFormat({ hook: "5 tips for better content", caption: null, transcript: null }),
    ).toBe("Listicle / tips");
  });

  it("falls back to Voiceover demo when there is content but no cue", () => {
    expect(
      heuristicFormat({ hook: "just vibing today", caption: null, transcript: null }),
    ).toBe("Voiceover demo");
  });

  it("returns null when there is no content at all", () => {
    expect(
      heuristicFormat({ hook: null, caption: null, transcript: null }),
    ).toBeNull();
  });

  it("always returns a known format label", () => {
    const out = heuristicFormat({
      hook: "before and after my transformation",
      caption: null,
      transcript: null,
    });
    expect(KNOWN_FORMATS).toContain(out as (typeof KNOWN_FORMATS)[number]);
  });
});

describe("normalizeFormatLabel", () => {
  it("matches a known label case-insensitively", () => {
    expect(normalizeFormatLabel("pov hook")).toBe("POV hook");
  });

  it("strips quotes and trailing punctuation", () => {
    expect(normalizeFormatLabel('"Storytime."')).toBe("Storytime");
  });

  it("returns null for an unknown label", () => {
    expect(normalizeFormatLabel("Interpretive dance")).toBeNull();
  });

  it("returns null for an empty string", () => {
    expect(normalizeFormatLabel("   ")).toBeNull();
  });
});

describe("classifyFormat", () => {
  it("uses the keyword heuristic — no LLM call (heuristic-only path)", async () => {
    const format = await classifyFormat({
      hook: "How to grow on TikTok",
      caption: null,
      transcript: null,
    });
    expect(format).toBe("Tutorial / how-to");
  });

  it("returns null when there is no content to classify", async () => {
    expect(
      await classifyFormat({ hook: null, caption: null, transcript: null }),
    ).toBeNull();
  });

  it("always returns a KNOWN_FORMATS label when there is content", async () => {
    const format = await classifyFormat({
      hook: "just chatting today",
      caption: null,
      transcript: null,
    });
    expect(KNOWN_FORMATS).toContain(format as (typeof KNOWN_FORMATS)[number]);
  });
});
