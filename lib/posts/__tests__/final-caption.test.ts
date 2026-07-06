import { describe, it, expect } from "vitest";
import {
  buildFinalCaption,
  buildYouTubePublishCaption,
  buildYouTubePublishDescription,
} from "@/lib/posts/final-caption";

describe("buildFinalCaption", () => {
  it("uses the post's own hashtags when present", () => {
    expect(buildFinalCaption("My video", "#a #b", "#campaign")).toBe(
      "My video\n\n#a #b",
    );
  });

  it("falls back to the campaign default when the post has no hashtags (the bug fix)", () => {
    expect(buildFinalCaption("My video", null, "#fyp #music")).toBe(
      "My video\n\n#fyp #music",
    );
    expect(buildFinalCaption("My video", undefined, "#fyp")).toBe(
      "My video\n\n#fyp",
    );
    expect(buildFinalCaption("My video", "   ", "#fyp")).toBe("My video\n\n#fyp");
  });

  it("appends nothing when neither the post nor the campaign has hashtags", () => {
    expect(buildFinalCaption("My video", null, null)).toBe("My video");
    expect(buildFinalCaption("My video", "", "")).toBe("My video");
    expect(buildFinalCaption("My video", "  ", undefined)).toBe("My video");
  });

  it("post hashtags win over campaign default (no merge/duplication)", () => {
    expect(buildFinalCaption("Hi", "#own", "#default")).toBe("Hi\n\n#own");
  });

  it("keeps the description as the first line (so the YouTube title extraction stays correct)", () => {
    // The YouTube title is derived from finalCaption.split("\\n")[0]; hashtags
    // must never push themselves onto the first line.
    const out = buildFinalCaption("Send this to someone", null, "#fyp #music");
    expect(out.split("\n")[0]).toBe("Send this to someone");
  });

  it("preserves the exact hashtag string (casing/spacing) it selects", () => {
    expect(buildFinalCaption("v", "  #Keep #Me  ", null)).toBe("v\n\n  #Keep #Me  ");
    expect(buildFinalCaption("v", null, "  #Camp #Tags  ")).toBe(
      "v\n\n  #Camp #Tags  ",
    );
  });
});

describe("buildYouTubePublishDescription", () => {
  it("uses the post description without appending hashtags", () => {
    expect(buildYouTubePublishDescription("My video")).toBe("My video");
  });

  it("returns a non-empty fallback when the post description is blank", () => {
    expect(buildYouTubePublishDescription("   ")).toBe(" ");
  });
});

describe("buildYouTubePublishCaption", () => {
  it("uses trimmed description", () => {
    expect(buildYouTubePublishCaption("  hello  ")).toBe("hello");
  });

  it("falls back to a single space when empty (PFM requires non-empty)", () => {
    expect(buildYouTubePublishCaption("")).toBe(" ");
    expect(buildYouTubePublishCaption("   ")).toBe(" ");
  });
});
