import { describe, it, expect } from "vitest";
import {
  YOUTUBE_TITLE_MAX_LEN,
  buildFinalCaption,
  buildYouTubePublishCaption,
  buildYouTubePublishDescription,
  buildYouTubePublishTitle,
  deriveYouTubeBaseTitle,
  flattenToYouTubeTitle,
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

  it("keeps the description as the first line, hashtags in their own block", () => {
    // The YouTube title is derived from the description alone — hashtags are
    // appended separately by buildYouTubePublishTitle — so they must never be
    // folded into the description's own first line here.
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

describe("flattenToYouTubeTitle", () => {
  it("flattens newlines to single spaces and collapses whitespace runs", () => {
    expect(flattenToYouTubeTitle("one\ntwo\n\n  three\t four ")).toBe(
      "one two three four",
    );
  });

  it("drops < and > (the Data API rejects a title containing either)", () => {
    expect(flattenToYouTubeTitle("a <b> c > d")).toBe("a b c d");
  });

  it("returns \"\" for content-free text", () => {
    expect(flattenToYouTubeTitle("")).toBe("");
    expect(flattenToYouTubeTitle("  \n\t ")).toBe("");
  });

  it("cuts at a word boundary, without an ellipsis", () => {
    const out = flattenToYouTubeTitle(`${"word ".repeat(40)}end`);
    expect(out.length).toBeLessThanOrEqual(YOUTUBE_TITLE_MAX_LEN);
    expect(out.endsWith("word")).toBe(true);
    expect(out).not.toContain("…");
  });

  it("hard-cuts when the only boundary would gut the title", () => {
    expect(flattenToYouTubeTitle("a".repeat(300)).length).toBe(
      YOUTUBE_TITLE_MAX_LEN,
    );
    expect(flattenToYouTubeTitle(`Hi ${"b".repeat(300)}`).length).toBe(
      YOUTUBE_TITLE_MAX_LEN,
    );
  });

  it("honours a caller-supplied max", () => {
    expect(flattenToYouTubeTitle("alpha beta gamma", 12)).toBe("alpha beta");
  });
});

describe("deriveYouTubeBaseTitle", () => {
  it("uses the ENTIRE description, not just its first line", () => {
    expect(deriveYouTubeBaseTitle(null, "Paragraph one.\n\nParagraph two.")).toBe(
      "Paragraph one. Paragraph two.",
    );
  });

  it("an explicitly-set youtubeTitle still wins over the caption", () => {
    expect(deriveYouTubeBaseTitle("Explicit Title", "A\nB")).toBe(
      "Explicit Title",
    );
    expect(deriveYouTubeBaseTitle("  Padded  ", "A\nB")).toBe("Padded");
  });

  it("falls through to the caption when youtubeTitle is empty/whitespace", () => {
    expect(deriveYouTubeBaseTitle("", "A\nB")).toBe("A B");
    expect(deriveYouTubeBaseTitle("   ", "A\nB")).toBe("A B");
    expect(deriveYouTubeBaseTitle(undefined, "A\nB")).toBe("A B");
  });

  it("falls back to \"Untitled\" when both are empty", () => {
    expect(deriveYouTubeBaseTitle(null, "")).toBe("Untitled");
    expect(deriveYouTubeBaseTitle(null, "   \n  ")).toBe("Untitled");
    expect(deriveYouTubeBaseTitle(null, "<>")).toBe("Untitled");
  });

  it("stays inside YouTube's 100-char cap for a long caption", () => {
    const long = `${"sentence ".repeat(30)}tail`;
    const out = deriveYouTubeBaseTitle(null, long);
    expect(out.length).toBeLessThanOrEqual(YOUTUBE_TITLE_MAX_LEN);
    expect(out.endsWith("sentence")).toBe(true);
    expect(long.startsWith(out)).toBe(true);
  });
});

describe("buildYouTubePublishTitle", () => {
  it("titles a two-paragraph caption with BOTH paragraphs", () => {
    expect(
      buildYouTubePublishTitle(null, "Hook line\n\nSecond para", null, null),
    ).toBe("Hook line Second para");
  });

  it("appends hashtags after the flattened caption", () => {
    expect(
      buildYouTubePublishTitle(null, "Hook line\nmore", null, "#fyp #music"),
    ).toBe("Hook line more #fyp #music");
  });

  it("never exceeds the platform cap, whatever the inputs", () => {
    for (const description of ["", "x".repeat(4000), "w ".repeat(400)]) {
      const out = buildYouTubePublishTitle(
        null,
        description,
        "#a".repeat(60),
        null,
      );
      expect(out.length).toBeLessThanOrEqual(YOUTUBE_TITLE_MAX_LEN);
      expect(out.length).toBeGreaterThan(0);
    }
  });
});
