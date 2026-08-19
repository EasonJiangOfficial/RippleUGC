/**
 * lib/planner/youtube-title.ts — the seed title for a YouTube destination.
 *
 * The empty-title case is the production bug: with a blank caption the
 * composer sent `title: ""` to a route whose schema is
 * `z.string().trim().min(1)`, so every such save was rejected. These cases pin
 * both halves — the seed is non-empty whenever ANY source has content, and it
 * is honestly "" (i.e. "block and ask") when none does.
 */
import { describe, it, expect } from "vitest";
import {
  YOUTUBE_TITLE_SEED_MAX,
  resolveYouTubeTitle,
} from "@/lib/planner/youtube-title";

describe("resolveYouTubeTitle", () => {
  it("uses the caption's FIRST line, not the whole caption", () => {
    expect(
      resolveYouTubeTitle({ caption: "GRWM before the gym\n\n#fyp #grwm" }),
    ).toBe("GRWM before the gym");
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
  });

  it("caps the seed and never leaves trailing whitespace", () => {
    const long = "a".repeat(200);
    const out = resolveYouTubeTitle({ caption: long });
    expect(out.length).toBe(YOUTUBE_TITLE_SEED_MAX);

    const padded = `${"b".repeat(YOUTUBE_TITLE_SEED_MAX - 1)}   tail`;
    expect(resolveYouTubeTitle({ caption: padded })).toBe(
      "b".repeat(YOUTUBE_TITLE_SEED_MAX - 1),
    );
  });

  it("stays inside YouTube's own 100-char limit for every input", () => {
    for (const caption of ["x".repeat(1), "y".repeat(2200), "z\n".repeat(500)]) {
      expect(resolveYouTubeTitle({ caption }).length).toBeLessThanOrEqual(100);
    }
  });
});
