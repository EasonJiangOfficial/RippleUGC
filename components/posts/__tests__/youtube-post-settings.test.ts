/**
 * Unit tests for isYouTubeSettingsValid + DEFAULT_YOUTUBE_SETTINGS.
 *
 * This is the planner's submit-gate AND the server-side mirror used by
 * POST /api/posts. The compliance-critical rule: madeForKids must be an
 * explicit boolean (COPPA). The default is `false` ("not made for kids" —
 * the common UGC case) so creators aren't forced to pick on every upload,
 * but it stays a reviewable, editable toggle. Title must be non-empty and
 * ≤ 100 chars after trim.
 *
 * Only the pure validator is exercised here — no React render (node env).
 */
import { describe, it, expect } from "vitest";
import {
  isYouTubeSettingsValid,
  DEFAULT_YOUTUBE_SETTINGS,
  type YouTubeSettings,
} from "../YouTubePostSettings";

function valid(overrides: Partial<YouTubeSettings> = {}): YouTubeSettings {
  return {
    title: "A perfectly fine title",
    privacy: "public",
    categoryId: "22",
    madeForKids: false,
    ...overrides,
  };
}

describe("DEFAULT_YOUTUBE_SETTINGS", () => {
  it("defaults madeForKids to false (not made for kids) — the common UGC case", () => {
    expect(DEFAULT_YOUTUBE_SETTINGS.madeForKids).toBe(false);
  });

  it("starts with an empty title", () => {
    expect(DEFAULT_YOUTUBE_SETTINGS.title).toBe("");
  });

  it("defaults privacy to public", () => {
    expect(DEFAULT_YOUTUBE_SETTINGS.privacy).toBe("public");
  });

  it("defaults categoryId to 24 (Entertainment) — UGC-friendly", () => {
    // YouTube category 24 = Entertainment. Picked as the default for UGC
    // creator content; the user can change per-post in the planner. See
    // lib/youtube/categories.ts for the full id-to-name map.
    expect(DEFAULT_YOUTUBE_SETTINGS.categoryId).toBe("24");
  });

  it("is itself invalid by default — the empty title still forces completion", () => {
    // madeForKids now defaults to false (valid), but title starts empty and
    // is prefilled from the caption's first line at render time, so the bare
    // default is still incomplete until a title exists.
    expect(isYouTubeSettingsValid(DEFAULT_YOUTUBE_SETTINGS)).toBe(false);
  });
});

describe("isYouTubeSettingsValid — happy path", () => {
  it("accepts complete settings with madeForKids=false", () => {
    expect(isYouTubeSettingsValid(valid())).toBe(true);
  });

  it("accepts complete settings with madeForKids=true", () => {
    expect(isYouTubeSettingsValid(valid({ madeForKids: true }))).toBe(true);
  });

  it("accepts each privacy value", () => {
    expect(isYouTubeSettingsValid(valid({ privacy: "public" }))).toBe(true);
    expect(isYouTubeSettingsValid(valid({ privacy: "unlisted" }))).toBe(true);
    expect(isYouTubeSettingsValid(valid({ privacy: "private" }))).toBe(true);
  });
});

describe("isYouTubeSettingsValid — title", () => {
  it("rejects an empty title", () => {
    expect(isYouTubeSettingsValid(valid({ title: "" }))).toBe(false);
  });

  it("rejects a whitespace-only title", () => {
    expect(isYouTubeSettingsValid(valid({ title: "   " }))).toBe(false);
    expect(isYouTubeSettingsValid(valid({ title: "\t\n  " }))).toBe(false);
  });

  it("accepts a title of exactly 100 chars", () => {
    expect(isYouTubeSettingsValid(valid({ title: "A".repeat(100) }))).toBe(true);
  });

  it("rejects a title of 101 chars", () => {
    expect(isYouTubeSettingsValid(valid({ title: "A".repeat(101) }))).toBe(
      false,
    );
  });

  it("measures length AFTER trimming — leading/trailing spaces don't count", () => {
    // 100 real chars + surrounding whitespace → valid after trim.
    const padded = `   ${"A".repeat(100)}   `;
    expect(isYouTubeSettingsValid(valid({ title: padded }))).toBe(true);
  });

  it("rejects when trimmed content exceeds 100 even with padding", () => {
    const padded = `  ${"A".repeat(101)}  `;
    expect(isYouTubeSettingsValid(valid({ title: padded }))).toBe(false);
  });

  it("accepts a single-character title", () => {
    expect(isYouTubeSettingsValid(valid({ title: "x" }))).toBe(true);
  });
});

describe("isYouTubeSettingsValid — categoryId", () => {
  it("rejects an empty categoryId", () => {
    expect(isYouTubeSettingsValid(valid({ categoryId: "" }))).toBe(false);
  });

  it("accepts any non-empty categoryId (curated-set check is separate)", () => {
    // isYouTubeSettingsValid only requires a non-empty id; the curated-set
    // restriction is enforced by the zod schema (isValidYouTubeCategoryId).
    expect(isYouTubeSettingsValid(valid({ categoryId: "22" }))).toBe(true);
  });
});

describe("isYouTubeSettingsValid — privacy", () => {
  it("rejects an unknown privacy value", () => {
    expect(
      isYouTubeSettingsValid(
        valid({ privacy: "secret" as unknown as YouTubeSettings["privacy"] }),
      ),
    ).toBe(false);
  });

  it("rejects an empty privacy string", () => {
    expect(
      isYouTubeSettingsValid(
        valid({ privacy: "" as unknown as YouTubeSettings["privacy"] }),
      ),
    ).toBe(false);
  });
});

describe("isYouTubeSettingsValid — madeForKids (COPPA)", () => {
  it("rejects a null made-for-kids choice — must be explicit", () => {
    expect(isYouTubeSettingsValid(valid({ madeForKids: null }))).toBe(false);
  });

  it("rejects a non-boolean made-for-kids value", () => {
    expect(
      isYouTubeSettingsValid(
        valid({
          madeForKids: "true" as unknown as YouTubeSettings["madeForKids"],
        }),
      ),
    ).toBe(false);
    expect(
      isYouTubeSettingsValid(
        valid({
          madeForKids: 1 as unknown as YouTubeSettings["madeForKids"],
        }),
      ),
    ).toBe(false);
    expect(
      isYouTubeSettingsValid(
        valid({
          madeForKids:
            undefined as unknown as YouTubeSettings["madeForKids"],
        }),
      ),
    ).toBe(false);
  });

  it("narrows the type so madeForKids is a boolean after the guard passes", () => {
    const s = valid({ madeForKids: true });
    if (isYouTubeSettingsValid(s)) {
      // Type-level assertion: s.madeForKids is now `boolean`, not `boolean|null`.
      const mfk: boolean = s.madeForKids;
      expect(typeof mfk).toBe("boolean");
    } else {
      throw new Error("expected valid");
    }
  });
});

describe("isYouTubeSettingsValid — combined failures", () => {
  it("rejects when multiple fields are invalid at once", () => {
    expect(
      isYouTubeSettingsValid({
        title: "",
        privacy: "private",
        categoryId: "",
        madeForKids: null,
      }),
    ).toBe(false);
  });
});
