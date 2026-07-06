import { describe, it, expect } from "vitest";
import {
  rankInspirationVideos,
  hasScriptContent,
  scriptTextFromVideo,
  captionTextFromVideo,
  type RankableInspirationVideo,
} from "@/lib/ultra/rank-inspiration-videos";

const NOW = new Date("2026-07-06T12:00:00.000Z");

function video(
  over: Partial<RankableInspirationVideo> & { id: string },
): RankableInspirationVideo {
  return {
    caption: "Caption",
    transcript: "Transcript body",
    viewCount: 10_000,
    postedAt: new Date("2026-07-05T12:00:00.000Z"),
    ...over,
  };
}

describe("hasScriptContent", () => {
  it("accepts transcript or caption", () => {
    expect(hasScriptContent(video({ id: "a", transcript: "hi" }))).toBe(true);
    expect(hasScriptContent(video({ id: "b", transcript: null, caption: "cap" }))).toBe(true);
    expect(hasScriptContent(video({ id: "c", transcript: null, caption: null }))).toBe(false);
  });
});

describe("scriptTextFromVideo", () => {
  it("prefers transcript over caption", () => {
    expect(scriptTextFromVideo(video({ id: "a" }))).toBe("Transcript body");
    expect(
      scriptTextFromVideo(video({ id: "b", transcript: null, caption: "Only caption" })),
    ).toBe("Only caption");
  });
});

describe("captionTextFromVideo", () => {
  it("uses caption when present else script", () => {
    expect(captionTextFromVideo(video({ id: "a" }))).toBe("Caption");
    expect(
      captionTextFromVideo(video({ id: "b", caption: null, transcript: "Script only" })),
    ).toBe("Script only");
  });
});

describe("rankInspirationVideos", () => {
  it("excludes used ids and empty videos, ranks by trend score", () => {
    const hot = video({ id: "hot", viewCount: 500_000, postedAt: new Date("2026-07-06T10:00:00.000Z") });
    const cold = video({ id: "cold", viewCount: 100, postedAt: new Date("2026-06-01T12:00:00.000Z") });
    const empty = video({ id: "empty", transcript: null, caption: null });
    const used = video({ id: "used" });

    const ranked = rankInspirationVideos(
      [cold, empty, used, hot],
      new Set(["used"]),
      2,
      NOW,
    );

    expect(ranked.map((v) => v.id)).toEqual(["hot", "cold"]);
  });
});
