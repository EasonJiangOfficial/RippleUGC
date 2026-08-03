/**
 * lib/planner/post-title.ts — "(untitled)" can never reach the screen again.
 *
 * §1: 21 of the first rows read `(untitled)` with no video, making an empty
 * state the page's most repeated visual element. Q30 settles it: derive a
 * title from the filename or the caption instead.
 *
 * The guard at the bottom is the load-bearing one — it asserts the LITERAL
 * string is unreachable, not merely that the happy paths look nice.
 */
import { describe, it, expect } from "vitest";
import { derivePostTitle, UNNAMED_POST_TITLE } from "@/lib/planner/post-title";

describe("derivePostTitle", () => {
  it("prefers the caption — what the creator would call it themselves", () => {
    expect(
      derivePostTitle({
        description: "GRWM hook test",
        video: { filename: "clip-001.mp4" },
      }),
    ).toBe("GRWM hook test");
  });

  it("takes only the FIRST non-empty line of a multi-line caption", () => {
    expect(
      derivePostTitle({ description: "\n\n  storytime draft \nrest of the copy" }),
    ).toBe("storytime draft");
  });

  it("falls back to the video filename — the Drive-import case", () => {
    // Auto-imported rows routinely have no caption but a meaningful filename.
    expect(
      derivePostTitle({ description: "", video: { filename: "grwm-hook_test.mp4" } }),
    ).toBe("grwm hook test");
  });

  it("strips only a MEDIA extension, keeping interior dots", () => {
    expect(derivePostTitle({ description: null, video: { filename: "v2.final.mov" } })).toBe(
      "v2.final",
    );
  });

  it("falls back to the reference video's title — the Plan-path case", () => {
    expect(
      derivePostTitle({
        description: null,
        video: null,
        referenceVideoSnapshot: { title: "unboxing v2" },
      }),
    ).toBe("unboxing v2");
  });

  it("ignores a malformed reference snapshot instead of throwing", () => {
    for (const snapshot of [null, undefined, "nope", 42, {}, { title: 7 }, { title: "  " }]) {
      expect(derivePostTitle({ description: null, referenceVideoSnapshot: snapshot })).toBe(
        UNNAMED_POST_TITLE,
      );
    }
  });

  it("clamps a very long title with an ellipsis", () => {
    const long = "x".repeat(200);
    const out = derivePostTitle({ description: long });
    expect(out.length).toBe(81);
    expect(out.endsWith("…")).toBe(true);
  });

  it("NEVER returns the string this whole change exists to delete", () => {
    const inputs = [
      {},
      { description: null },
      { description: "" },
      { description: "   \n  " },
      { description: null, video: null },
      { description: null, video: { filename: "" } },
      { description: null, video: { filename: ".mp4" } },
      { description: null, video: { filename: "___" } },
      { description: null, referenceVideoSnapshot: {} },
    ];
    for (const input of inputs) {
      const out = derivePostTitle(input);
      expect(out).not.toMatch(/untitled/i);
      expect(out.trim().length).toBeGreaterThan(0);
    }
  });

  it("its own placeholder does not contain the word either", () => {
    expect(UNNAMED_POST_TITLE).not.toMatch(/untitled/i);
  });
});
