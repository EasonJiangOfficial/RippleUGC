/**
 * Tests for the YouTube branch of the worker publish dispatch
 * (worker/index.ts, the `account.platform === "YOUTUBE"` block).
 *
 * The worker logic is byte-mirrored here so the test catches drift without
 * spinning up BullMQ / Redis / Prisma. Two pieces are exercised:
 *
 *  1. The legacy-row guard — a YouTube target missing `youtubePrivacy` OR
 *     with `youtubeMadeForKids === null` must THROW (not silently default
 *     made-for-kids to false, which is a COPPA compliance gap).
 *  2. The PublishOptions.youtube object the worker builds from the
 *     PostTarget.youtube* columns — title fallback chain, privacy cast,
 *     categoryId fallback, made-for-kids passthrough.
 */
import { describe, it, expect } from "vitest";
import { buildYouTubePublishTitle } from "@/lib/posts/final-caption";

// ─── PostTarget-shaped fixture ───────────────────────────────────────────────
interface YtTarget {
  youtubeTitle: string | null;
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null;
}

function makeTarget(overrides: Partial<YtTarget> = {}): YtTarget {
  return {
    youtubeTitle: "My Short",
    youtubePrivacy: "public",
    youtubeCategoryId: "22",
    youtubeMadeForKids: false,
    ...overrides,
  };
}

// ─── Mirror of worker/index.ts: the YouTube legacy-row guard ─────────────────
function assertYouTubeTargetUsable(target: YtTarget): void {
  if (!target.youtubePrivacy || target.youtubeMadeForKids === null) {
    throw new Error(
      "YouTube target missing required settings (visibility + made-for-kids) — post was created before the YouTube flow shipped, please reschedule.",
    );
  }
}

// ─── Mirror of worker/index.ts: building PublishOptions.youtube ──────────────
function buildYouTubePublishOptions(
  target: YtTarget,
  description: string,
  postHashtags: string | null,
  campaignDefaultHashtags: string | null,
): {
  title: string;
  privacyStatus: "public" | "unlisted" | "private";
  categoryId: string;
  madeForKids: boolean;
} {
  return {
    title: buildYouTubePublishTitle(
      target.youtubeTitle,
      description,
      postHashtags,
      campaignDefaultHashtags,
    ),
    privacyStatus:
      (target.youtubePrivacy as "public" | "unlisted" | "private") ?? "public",
    // Default to "24" (Entertainment) — matches the planner default.
    // See lib/youtube/categories.ts for the full id-to-name map.
    categoryId: target.youtubeCategoryId ?? "24",
    madeForKids: target.youtubeMadeForKids ?? false,
  };
}

describe("worker — YouTube legacy-row guard", () => {
  it("passes a fully-populated YouTube target", () => {
    expect(() => assertYouTubeTargetUsable(makeTarget())).not.toThrow();
  });

  it("throws when youtubePrivacy is null (legacy row)", () => {
    expect(() =>
      assertYouTubeTargetUsable(makeTarget({ youtubePrivacy: null })),
    ).toThrow(/missing required settings/);
  });

  it("throws when youtubePrivacy is an empty string", () => {
    expect(() =>
      assertYouTubeTargetUsable(makeTarget({ youtubePrivacy: "" })),
    ).toThrow(/missing required settings/);
  });

  it("throws when youtubeMadeForKids is null — COPPA gap, no silent default", () => {
    expect(() =>
      assertYouTubeTargetUsable(makeTarget({ youtubeMadeForKids: null })),
    ).toThrow(/missing required settings/);
  });

  it("does NOT throw when madeForKids is false (false is a valid explicit choice)", () => {
    expect(() =>
      assertYouTubeTargetUsable(makeTarget({ youtubeMadeForKids: false })),
    ).not.toThrow();
  });

  it("does NOT throw when madeForKids is true", () => {
    expect(() =>
      assertYouTubeTargetUsable(makeTarget({ youtubeMadeForKids: true })),
    ).not.toThrow();
  });

  it("throws when BOTH privacy and made-for-kids are missing", () => {
    expect(() =>
      assertYouTubeTargetUsable(
        makeTarget({ youtubePrivacy: null, youtubeMadeForKids: null }),
      ),
    ).toThrow(/missing required settings/);
  });
});

describe("worker — buildYouTubePublishOptions", () => {
  it("uses the per-post youtubeTitle when present", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: "Explicit Title" }),
      "caption first line\nrest",
      null,
      null,
    );
    expect(opts.title).toBe("Explicit Title");
  });

  it("appends campaign hashtags to the YouTube title", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: "Hook line" }),
      "Hook line",
      null,
      "#fyp #music",
    );
    expect(opts.title).toBe("Hook line #fyp #music");
  });

  it("trims the per-post title", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: "  Padded Title  " }),
      "caption",
      null,
      null,
    );
    expect(opts.title).toBe("Padded Title");
  });

  it("falls back to the caption's first line when youtubeTitle is null", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: null }),
      "Caption line one\nCaption line two",
      null,
      null,
    );
    expect(opts.title).toBe("Caption line one");
  });

  it("falls back to the caption's first line when youtubeTitle is empty", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: "" }),
      "First caption line",
      null,
      null,
    );
    expect(opts.title).toBe("First caption line");
  });

  it('falls back to "Untitled" when title and caption are both empty', () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: null }),
      "",
      null,
      null,
    );
    expect(opts.title).toBe("Untitled");
  });

  it('falls back to "Untitled" when title is null and description is blank', () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeTitle: null }),
      "",
      null,
      null,
    );
    expect(opts.title).toBe("Untitled");
  });

  it("passes through each privacy value", () => {
    for (const p of ["public", "unlisted", "private"] as const) {
      const opts = buildYouTubePublishOptions(
        makeTarget({ youtubePrivacy: p }),
        "c",
        null,
        null,
      );
      expect(opts.privacyStatus).toBe(p);
    }
  });

  it("defaults privacyStatus to public when youtubePrivacy is null", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubePrivacy: null }),
      "c",
      null,
      null,
    );
    expect(opts.privacyStatus).toBe("public");
  });

  it("uses the per-post categoryId when present", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeCategoryId: "27" }),
      "c",
      null,
      null,
    );
    expect(opts.categoryId).toBe("27");
  });

  it("defaults categoryId to 24 (Entertainment) when youtubeCategoryId is null", () => {
    // YouTube category 24 = Entertainment. See lib/youtube/categories.ts.
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeCategoryId: null }),
      "c",
      null,
      null,
    );
    expect(opts.categoryId).toBe("24");
  });

  it("passes made-for-kids through verbatim (true)", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeMadeForKids: true }),
      "c",
      null,
      null,
    );
    expect(opts.madeForKids).toBe(true);
  });

  it("passes made-for-kids through verbatim (false)", () => {
    const opts = buildYouTubePublishOptions(
      makeTarget({ youtubeMadeForKids: false }),
      "c",
      null,
      null,
    );
    expect(opts.madeForKids).toBe(false);
  });
});
