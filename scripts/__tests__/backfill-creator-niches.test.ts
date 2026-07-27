/**
 * Unit tests for the pure helpers in scripts/backfill-creator-niches.ts:
 * `buildCreatorTextSignal`, `buildClassifyPrompt`, `parseClassifyResponse`.
 *
 * No database is touched — none of these functions do I/O. Importing the
 * module does import `@/lib/prisma` transitively (mirroring
 * scripts/dedupe-trend-videos.ts's own top-level import + bare `main()`
 * call, already proven safe in this suite — see
 * scripts/__tests__/dedupe-trend-videos-plan.test.ts), but the functions
 * under test here never call it.
 */
import { describe, it, expect } from "vitest";
import {
  buildCreatorTextSignal,
  buildClassifyPrompt,
  parseClassifyResponse,
  MAX_VIDEOS_PER_CREATOR,
  type NicheOption,
  type CreatorForClassification,
  type VideoTextSignal,
} from "../backfill-creator-niches";

describe("buildCreatorTextSignal", () => {
  it("returns null when there are no videos at all", () => {
    expect(buildCreatorTextSignal([])).toBeNull();
  });

  it("returns null when every video has caption/hook/transcript all null (un-enriched)", () => {
    const videos: VideoTextSignal[] = [
      { caption: null, hook: null, transcript: null },
      { caption: null, hook: null, transcript: null },
    ];
    expect(buildCreatorTextSignal(videos)).toBeNull();
  });

  it("includes hook, caption, and transcript labeled per video", () => {
    const videos: VideoTextSignal[] = [
      { caption: "my caption", hook: "my hook", transcript: "my transcript" },
    ];
    const result = buildCreatorTextSignal(videos);
    expect(result).toContain("Hook: my hook");
    expect(result).toContain("Caption: my caption");
    expect(result).toContain("Transcript: my transcript");
  });

  it("skips a video that contributes nothing, but keeps the others", () => {
    const videos: VideoTextSignal[] = [
      { caption: null, hook: null, transcript: null },
      { caption: "second video caption", hook: null, transcript: null },
    ];
    const result = buildCreatorTextSignal(videos);
    expect(result).toBe("Caption: second video caption");
  });

  it("truncates an individual field so one long field can't crowd out the rest", () => {
    const longCaption = "x".repeat(2000);
    const videos: VideoTextSignal[] = [
      { caption: longCaption, hook: null, transcript: null },
    ];
    const result = buildCreatorTextSignal(videos)!;
    // MAX_FIELD_CHARS is 400 — the module doesn't export the constant, so
    // pin behavior instead of the literal: the line is dramatically shorter
    // than the full 2000-char caption.
    expect(result.length).toBeLessThan(500);
    expect(result.length).toBeGreaterThan(0);
  });

  it("caps at MAX_VIDEOS_PER_CREATOR videos, ignoring the rest", () => {
    const videos: VideoTextSignal[] = Array.from(
      { length: MAX_VIDEOS_PER_CREATOR + 5 },
      (_, i) => ({ caption: `caption-${i}`, hook: null, transcript: null }),
    );
    const result = buildCreatorTextSignal(videos)!;
    const lineCount = result.split("\n").length;
    expect(lineCount).toBe(MAX_VIDEOS_PER_CREATOR);
    expect(result).toContain(`caption-${MAX_VIDEOS_PER_CREATOR - 1}`);
    expect(result).not.toContain(`caption-${MAX_VIDEOS_PER_CREATOR}`);
  });
});

describe("buildClassifyPrompt", () => {
  const creator: CreatorForClassification = {
    id: "c1",
    platform: "INSTAGRAM",
    username: "fitgal",
    displayName: "Fit Gal",
  };
  const niches: NicheOption[] = [
    { id: "n1", name: "Fitness", description: "Workout content" },
    { id: "n2", name: "Cooking", description: null },
  ];

  it("includes the creator's handle, platform, and display name", () => {
    const prompt = buildClassifyPrompt(creator, "some signal", niches);
    expect(prompt).toContain("@fitgal");
    expect(prompt).toContain("INSTAGRAM");
    expect(prompt).toContain("Fit Gal");
  });

  it("omits the display-name quote when displayName is null", () => {
    const prompt = buildClassifyPrompt(
      { ...creator, displayName: null },
      "some signal",
      niches,
    );
    expect(prompt).not.toContain('— "');
  });

  it("lists every niche id and name, including one with no description", () => {
    const prompt = buildClassifyPrompt(creator, "some signal", niches);
    expect(prompt).toContain("id: n1");
    expect(prompt).toContain("name: Fitness");
    expect(prompt).toContain("description: Workout content");
    expect(prompt).toContain("id: n2");
    expect(prompt).toContain("name: Cooking");
  });

  it("embeds the text signal verbatim", () => {
    const prompt = buildClassifyPrompt(creator, "UNIQUE_SIGNAL_TOKEN", niches);
    expect(prompt).toContain("UNIQUE_SIGNAL_TOKEN");
  });

  it("instructs the model to return null rather than guess, and asks for JSON only", () => {
    const prompt = buildClassifyPrompt(creator, "some signal", niches);
    expect(prompt.toLowerCase()).toContain("null");
    expect(prompt).toContain("Return ONLY the JSON.");
  });
});

describe("parseClassifyResponse", () => {
  const validIds = new Set(["n1", "n2"]);

  it("returns the nicheId when it is present and valid", () => {
    const result = parseClassifyResponse(
      JSON.stringify({ nicheId: "n1", reason: "workout captions" }),
      validIds,
    );
    expect(result).toEqual({ nicheId: "n1", reason: "workout captions" });
  });

  it("returns null nicheId when the model explicitly said null", () => {
    const result = parseClassifyResponse(
      JSON.stringify({ nicheId: null, reason: "off-topic content" }),
      validIds,
    );
    expect(result.nicheId).toBeNull();
    expect(result.reason).toBe("off-topic content");
  });

  it("rejects a hallucinated id that isn't in the supplied niche list", () => {
    const result = parseClassifyResponse(
      JSON.stringify({ nicheId: "made-up-id", reason: "guessed" }),
      validIds,
    );
    expect(result.nicheId).toBeNull();
  });

  it("returns null for malformed JSON instead of throwing", () => {
    expect(() =>
      parseClassifyResponse("not json at all {{{", validIds),
    ).not.toThrow();
    expect(parseClassifyResponse("not json at all {{{", validIds)).toEqual({
      nicheId: null,
      reason: null,
    });
  });

  it("returns null for empty/undefined/null content", () => {
    expect(parseClassifyResponse("", validIds)).toEqual({
      nicheId: null,
      reason: null,
    });
    expect(parseClassifyResponse(null, validIds)).toEqual({
      nicheId: null,
      reason: null,
    });
    expect(parseClassifyResponse(undefined, validIds)).toEqual({
      nicheId: null,
      reason: null,
    });
  });

  it("returns null when the parsed JSON isn't an object (e.g. a bare array or string)", () => {
    expect(parseClassifyResponse("[1,2,3]", validIds).nicheId).toBeNull();
    expect(parseClassifyResponse('"just a string"', validIds).nicheId).toBeNull();
    expect(parseClassifyResponse("null", validIds).nicheId).toBeNull();
  });

  it("returns null when nicheId is present but the wrong type", () => {
    const result = parseClassifyResponse(
      JSON.stringify({ nicheId: 123 }),
      validIds,
    );
    expect(result.nicheId).toBeNull();
  });

  it("returns null reason when reason is missing or the wrong type", () => {
    const result = parseClassifyResponse(JSON.stringify({ nicheId: "n1" }), validIds);
    expect(result.reason).toBeNull();
  });
});
