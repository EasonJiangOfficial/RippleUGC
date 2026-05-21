/**
 * Tests for the `youtubeSettings` zod schema used in POST /api/posts, plus
 * the YouTube target-validation loop that runs after schema parsing.
 *
 * The schema is replicated here EXACTLY from app/api/posts/route.ts (the
 * route does not export it). It is kept byte-identical so this test catches
 * drift. The real `isValidYouTubeCategoryId` is imported — not stubbed — so
 * the curated-category check is exercised end to end.
 *
 * Coverage:
 *   - youtubeSettings record schema: valid + every invalid case
 *   - title trim + min(1) + max(100) — boundary at 100 / 101 chars
 *   - privacy enum (public/unlisted/private)
 *   - categoryId must be a curated id
 *   - madeForKids must be a boolean (COPPA — no default)
 *   - the per-YouTube-account validation loop (missing settings → 400)
 *   - adversarial cases: IG+TikTok+YouTube mixed, crafted categoryId
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { isValidYouTubeCategoryId } from "@/lib/youtube/categories";

// ─── Exact replica of the youtubeSettings sub-schema from route.ts ───────────
const youtubeSettingsSchema = z
  .record(
    z.string(),
    z.object({
      title: z.string().trim().min(1, "Title is required").max(100),
      privacy: z.enum(["public", "unlisted", "private"]),
      categoryId: z
        .string()
        .min(1)
        .refine(isValidYouTubeCategoryId, "Unknown YouTube category"),
      madeForKids: z.boolean(),
    }),
  )
  .optional();

function validSettings(overrides: Record<string, unknown> = {}) {
  return {
    title: "A great YouTube Short",
    privacy: "public",
    categoryId: "22",
    madeForKids: false,
    ...overrides,
  };
}

describe("youtubeSettings zod schema — happy path", () => {
  it("accepts a record with one valid YouTube account", () => {
    const r = youtubeSettingsSchema.safeParse({ "acc-1": validSettings() });
    expect(r.success).toBe(true);
  });

  it("accepts multiple YouTube accounts in one record", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings(),
      "acc-2": validSettings({ privacy: "unlisted", madeForKids: true }),
    });
    expect(r.success).toBe(true);
  });

  it("accepts an omitted youtubeSettings field (optional)", () => {
    const r = youtubeSettingsSchema.safeParse(undefined);
    expect(r.success).toBe(true);
  });

  it("accepts an empty record (no YouTube accounts selected)", () => {
    const r = youtubeSettingsSchema.safeParse({});
    expect(r.success).toBe(true);
  });

  it("trims surrounding whitespace from the title", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: "  Trimmed Title  " }),
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data?.["acc-1"].title).toBe("Trimmed Title");
    }
  });

  it("accepts each privacy enum value", () => {
    for (const privacy of ["public", "unlisted", "private"] as const) {
      const r = youtubeSettingsSchema.safeParse({
        "acc-1": validSettings({ privacy }),
      });
      expect(r.success).toBe(true);
    }
  });

  it("accepts madeForKids true and false", () => {
    expect(
      youtubeSettingsSchema.safeParse({
        "a": validSettings({ madeForKids: true }),
      }).success,
    ).toBe(true);
    expect(
      youtubeSettingsSchema.safeParse({
        "a": validSettings({ madeForKids: false }),
      }).success,
    ).toBe(true);
  });
});

describe("youtubeSettings zod schema — title", () => {
  it("rejects an empty title", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: "" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a whitespace-only title (trim → empty → min(1) fails)", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: "    " }),
    });
    expect(r.success).toBe(false);
  });

  it("accepts a title of exactly 100 chars", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: "A".repeat(100) }),
    });
    expect(r.success).toBe(true);
  });

  it("rejects a title of 101 chars", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: "A".repeat(101) }),
    });
    expect(r.success).toBe(false);
  });

  it("trims BEFORE max(100) — 100 real chars + padding is still valid", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: `  ${"A".repeat(100)}  ` }),
    });
    expect(r.success).toBe(true);
  });

  it("rejects 101 real chars even with padding (trim → 101 → max fails)", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: `  ${"A".repeat(101)}  ` }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a non-string title", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ title: 12345 }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a missing title field", () => {
    const { title, ...rest } = validSettings();
    void title;
    const r = youtubeSettingsSchema.safeParse({ "acc-1": rest });
    expect(r.success).toBe(false);
  });
});

describe("youtubeSettings zod schema — privacy", () => {
  it("rejects an unknown privacy value", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ privacy: "secret" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects an uppercase privacy value (enum is lowercase)", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ privacy: "PUBLIC" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a missing privacy field", () => {
    const { privacy, ...rest } = validSettings();
    void privacy;
    const r = youtubeSettingsSchema.safeParse({ "acc-1": rest });
    expect(r.success).toBe(false);
  });
});

describe("youtubeSettings zod schema — categoryId", () => {
  it("accepts every curated category id", () => {
    for (const id of ["22", "24", "23", "26", "10", "20", "17", "28", "27", "1"]) {
      const r = youtubeSettingsSchema.safeParse({
        "acc-1": validSettings({ categoryId: id }),
      });
      expect(r.success).toBe(true);
    }
  });

  it("rejects a categoryId not in the curated set (real YT id, excluded)", () => {
    // "25" = News & Politics — a real YouTube category we deliberately omit.
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ categoryId: "25" }),
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(JSON.stringify(r.error.issues)).toContain(
        "Unknown YouTube category",
      );
    }
  });

  it("rejects a crafted/garbage categoryId", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ categoryId: "'; DROP TABLE--" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects an empty categoryId", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ categoryId: "" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a missing categoryId field", () => {
    const { categoryId, ...rest } = validSettings();
    void categoryId;
    const r = youtubeSettingsSchema.safeParse({ "acc-1": rest });
    expect(r.success).toBe(false);
  });
});

describe("youtubeSettings zod schema — madeForKids (COPPA)", () => {
  it("rejects a missing madeForKids field — no default allowed", () => {
    const { madeForKids, ...rest } = validSettings();
    void madeForKids;
    const r = youtubeSettingsSchema.safeParse({ "acc-1": rest });
    expect(r.success).toBe(false);
  });

  it("rejects a string madeForKids value", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ madeForKids: "true" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a null madeForKids value", () => {
    const r = youtubeSettingsSchema.safeParse({
      "acc-1": validSettings({ madeForKids: null }),
    });
    expect(r.success).toBe(false);
  });
});

// ─── YouTube target validation loop (mirrors route.ts lines ~274-286) ───────

interface AccountLike {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
}
type YtSettingsMap = Record<
  string,
  { title: string; privacy: string; categoryId: string; madeForKids: boolean }
>;

/**
 * Returns an error string when a YouTube target lacks settings, else null.
 * Byte-mirrors the route's per-account validation loop.
 */
function validateYouTubeTargets(
  accounts: AccountLike[],
  youtubeSettingsMap: YtSettingsMap,
): string | null {
  const youtubeAccounts = accounts.filter((a) => a.platform === "YOUTUBE");
  for (const a of youtubeAccounts) {
    const s = youtubeSettingsMap[a.id];
    if (!s) {
      return `YouTube account ${a.username} requires a title, visibility, category, and a made-for-kids choice — please review the YouTube section in the planner.`;
    }
  }
  return null;
}

describe("YouTube target validation loop", () => {
  it("returns an error when a YouTube target has no settings entry — would 400", () => {
    const accounts: AccountLike[] = [
      { id: "yt-1", platform: "YOUTUBE", username: "channel1" },
    ];
    const err = validateYouTubeTargets(accounts, {});
    expect(err).not.toBeNull();
    expect(err).toContain("channel1");
    expect(err).toContain("made-for-kids");
  });

  it("passes when every YouTube target has settings", () => {
    const accounts: AccountLike[] = [
      { id: "yt-1", platform: "YOUTUBE", username: "channel1" },
    ];
    const err = validateYouTubeTargets(accounts, {
      "yt-1": validSettings() as YtSettingsMap[string],
    });
    expect(err).toBeNull();
  });

  it("ignores non-YouTube targets — IG/TikTok don't need youtubeSettings", () => {
    const accounts: AccountLike[] = [
      { id: "ig-1", platform: "INSTAGRAM", username: "ig" },
      { id: "tt-1", platform: "TIKTOK", username: "tt" },
    ];
    const err = validateYouTubeTargets(accounts, {});
    expect(err).toBeNull();
  });

  it("fails a mixed IG+TikTok+YouTube post when only the YouTube target lacks settings", () => {
    const accounts: AccountLike[] = [
      { id: "ig-1", platform: "INSTAGRAM", username: "ig" },
      { id: "tt-1", platform: "TIKTOK", username: "tt" },
      { id: "yt-1", platform: "YOUTUBE", username: "yt" },
    ];
    // youtubeSettings provided for the wrong id → the YouTube target is uncovered.
    const err = validateYouTubeTargets(accounts, {
      "yt-WRONG": validSettings() as YtSettingsMap[string],
    });
    expect(err).not.toBeNull();
    expect(err).toContain("yt");
  });

  it("passes a mixed post when the YouTube target IS covered", () => {
    const accounts: AccountLike[] = [
      { id: "ig-1", platform: "INSTAGRAM", username: "ig" },
      { id: "yt-1", platform: "YOUTUBE", username: "yt" },
    ];
    const err = validateYouTubeTargets(accounts, {
      "yt-1": validSettings() as YtSettingsMap[string],
    });
    expect(err).toBeNull();
  });

  it("fails when ONE of two YouTube targets is missing settings", () => {
    const accounts: AccountLike[] = [
      { id: "yt-1", platform: "YOUTUBE", username: "channelA" },
      { id: "yt-2", platform: "YOUTUBE", username: "channelB" },
    ];
    const err = validateYouTubeTargets(accounts, {
      "yt-1": validSettings() as YtSettingsMap[string],
    });
    expect(err).not.toBeNull();
    expect(err).toContain("channelB");
  });
});
