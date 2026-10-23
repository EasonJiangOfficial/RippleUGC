/**
 * lib/planner/youtube-title.ts — the seed title for a YouTube destination.
 *
 * The empty-title case is the production bug: with a blank caption the
 * composer sent `title: ""` to a route whose schema is
 * `z.string().trim().min(1)`, so every such save was rejected. These cases pin
 * both halves — the seed is non-empty whenever ANY source has content, and it
 * is honestly "" (i.e. "block and ask") when none does.
 *
 * The seed is the WHOLE caption (owner directive, 2026-08-10), flattened to the
 * single line YouTube stores and cut to the platform's 100-char cap.
 */
import { describe, it, expect } from "vitest";
import {
  YOUTUBE_TITLE_MAX_LEN,
  resolveYouTubeTitle,
} from "@/lib/planner/youtube-title";

describe("resolveYouTubeTitle", () => {
  it("uses the ENTIRE caption, not just its first line", () => {
    expect(
      resolveYouTubeTitle({ caption: "GRWM before the gym\n\n#fyp #grwm" }),
    ).toBe("GRWM before the gym #fyp #grwm");
  });

  it("joins a two-paragraph caption with a single space", () => {
    expect(
      resolveYouTubeTitle({
        caption: "Paragraph one.\n\n  Paragraph   two.  \nAnd a tail.",
      }),
    ).toBe("Paragraph one. Paragraph two. And a tail.");
  });

  it("drops < and > — YouTube rejects a title containing either", () => {
    expect(
      resolveYouTubeTitle({ caption: "3 <hacks> for creators > everyone else" }),
    ).toBe("3 hacks for creators everyone else");
    expect(resolveYouTubeTitle({ caption: "<<<>>>" })).toBe("");
  });

  it("falls back to the video filename with its extension stripped", () => {
    expect(resolveYouTubeTitle({ caption: "", videoName: "grwm-take-3.mp4" })).toBe(
      "grwm-take-3",
    );
    expect(
      resolveYouTubeTitle({ caption: "   \n  ", videoName: "final.MOV" }),
    ).toBe("final");
  });

  it("leaves an extension-less filename alone", () => {
    expect(resolveYouTubeTitle({ videoName: "rawfootage" })).toBe("rawfootage");
  });

  it("prefers the caption over the filename", () => {
    expect(
      resolveYouTubeTitle({ caption: "My hook", videoName: "IMG_4821.mp4" }),
    ).toBe("My hook");
  });

  it("returns \"\" when there is genuinely nothing to title with", () => {
    // The composer must treat this as "block and ask", never as "send it" —
    // sending it is the bug this module exists for.
    expect(resolveYouTubeTitle({})).toBe("");
    expect(resolveYouTubeTitle({ caption: null, videoName: null })).toBe("");
    expect(resolveYouTubeTitle({ caption: "   ", videoName: "   " })).toBe("");
    expect(resolveYouTubeTitle({ caption: "\n\n\n" })).toBe("");
    expect(resolveYouTubeTitle({ caption: "" })).toBe("");
  });

  it("truncates a too-long caption at a word boundary, with no ellipsis", () => {
    const caption = `${"word ".repeat(40)}end`; // 203 chars of real words
    const out = resolveYouTubeTitle({ caption });

    expect(out.length).toBeLessThanOrEqual(YOUTUBE_TITLE_MAX_LEN);
    expect(out.length).toBeGreaterThan(YOUTUBE_TITLE_MAX_LEN * 0.6);
    expect(caption.startsWith(out)).toBe(true); // no ellipsis, no mid-word cut
    expect(out.endsWith("word")).toBe(true);
    expect(out).not.toMatch(/[…\s]$/);
  });

  it("hard-cuts when a single token leaves no usable word boundary", () => {
    expect(resolveYouTubeTitle({ caption: "a".repeat(200) })).toBe(
      "a".repeat(YOUTUBE_TITLE_MAX_LEN),
    );

    // "Hi " + one 200-char token: the only boundary sits at index 2, so
    // honouring it would gut the title. The hard cut wins.
    const withPrefix = resolveYouTubeTitle({ caption: `Hi ${"b".repeat(200)}` });
    expect(withPrefix.length).toBe(YOUTUBE_TITLE_MAX_LEN);
    expect(withPrefix.startsWith("Hi b")).toBe(true);
  });

  it("never leaves trailing whitespace", () => {
    const padded = `${"b".repeat(YOUTUBE_TITLE_MAX_LEN - 1)}   tail`;
    expect(resolveYouTubeTitle({ caption: padded })).toBe(
      "b".repeat(YOUTUBE_TITLE_MAX_LEN - 1),
    );
    expect(resolveYouTubeTitle({ caption: "  spaced  out  " })).toBe(
      "spaced out",
    );
  });

  it("stays inside YouTube's own 100-char limit for every input", () => {
    for (const caption of ["x".repeat(1), "y".repeat(2200), "z\n".repeat(500)]) {
      expect(resolveYouTubeTitle({ caption }).length).toBeLessThanOrEqual(100);
    }
    expect(YOUTUBE_TITLE_MAX_LEN).toBe(100);
  });
});
