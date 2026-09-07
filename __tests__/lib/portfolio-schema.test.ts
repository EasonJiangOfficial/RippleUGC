/**
 * Tests for the portfolio form zod schema — specifically the additive
 * changes from the Portfolio Maker design-elevation pass:
 *
 *   - `assetRefSchema` accepts optional `brand` and `viewCount`.
 *   - `featuredVideos` and its sub-schema were REMOVED — submissions that
 *     carry them must still parse (additional keys are stripped by zod's
 *     default behaviour) but `featuredVideos` is no longer a recognized
 *     field on the resulting object.
 *   - `viralScreenshots` accepts entries that carry `brand` + `viewCount`.
 *   - `PORTFOLIO_LIMITS.maxExampleVideoUrls` is gone; `maxViralScreenshots`
 *     remains.
 *   - `collectAssetRefs` still surfaces VIRAL_SCREENSHOT entries (their
 *     brand/viewCount metadata rides through on the AssetRef object).
 */
import { describe, expect, it } from "vitest";
import {
  PORTFOLIO_LIMITS,
  PortfolioFormSchema,
  assetRefSchema,
  collectAssetRefs,
  portfolioVideoCategorySchema,
} from "@/lib/portfolio/schema";

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A minimal asset-ref payload that the schema accepts. */
function asset(overrides: Partial<{
  storagePath: string;
  caption: string;
  brand: string;
  viewCount: string;
  category: string;
}> = {}) {
  return {
    storagePath:
      overrides.storagePath ?? "portfolio-assets/pfabcviral1zzzzzzzzzzzzz.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 100_000,
    caption: overrides.caption,
    brand: overrides.brand,
    viewCount: overrides.viewCount,
    ...(overrides.category !== undefined
      ? { category: overrides.category }
      : {}),
  };
}

/** A minimal-valid form payload, with overrides merged on top. */
function formInput(overrides: Record<string, unknown> = {}) {
  return {
    email: "ava@example.com",
    displayName: "Ava Reyes",
    preferredSlug: "ava-creates",
    niches: ["Beauty"],
    handles: [{ platform: "TIKTOK", handle: "@ava" }],
    ...overrides,
  };
}

// ─── assetRefSchema — brand + viewCount additive fields ──────────────────────

describe("assetRefSchema", () => {
  it("accepts an asset ref with no brand/viewCount", () => {
    const parsed = assetRefSchema.safeParse(asset());
    expect(parsed.success).toBe(true);
  });

  it("accepts an asset ref with brand + viewCount", () => {
    const parsed = assetRefSchema.safeParse(
      asset({ brand: "TurboAI", viewCount: "880k+" }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.brand).toBe("TurboAI");
      expect(parsed.data.viewCount).toBe("880k+");
    }
  });

  it("rejects a brand longer than 80 chars", () => {
    const parsed = assetRefSchema.safeParse(
      asset({ brand: "x".repeat(81) }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects a viewCount longer than 32 chars", () => {
    const parsed = assetRefSchema.safeParse(
      asset({ viewCount: "1".repeat(33) }),
    );
    expect(parsed.success).toBe(false);
  });

  it("trims surrounding whitespace from brand + viewCount", () => {
    const parsed = assetRefSchema.safeParse(
      asset({ brand: "  TurboAI  ", viewCount: "  1.2M  " }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.brand).toBe("TurboAI");
      expect(parsed.data.viewCount).toBe("1.2M");
    }
  });

  // ─── category (showcase grouping — additive + optional) ────────────────────

  it("accepts an asset ref with NO category (omitted = NORMAL default)", () => {
    const parsed = assetRefSchema.safeParse(asset());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      // Omitted, not defaulted — preserves byte-identity for un-categorized
      // portfolios (the brief hash stays stable).
      expect("category" in parsed.data).toBe(false);
      expect(parsed.data.category).toBeUndefined();
    }
  });

  it.each(["NORMAL", "ENGAGEMENT", "EXAMPLE", "WARMUP"])(
    "accepts the %s category",
    (category) => {
      const parsed = assetRefSchema.safeParse(asset({ category }));
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.category).toBe(category);
    },
  );

  it("rejects an unknown category value", () => {
    const parsed = assetRefSchema.safeParse(asset({ category: "VIRAL" }));
    expect(parsed.success).toBe(false);
  });
});

describe("portfolioVideoCategorySchema", () => {
  it("exposes exactly the four published+organizational categories", () => {
    expect(portfolioVideoCategorySchema.options).toEqual([
      "NORMAL",
      "ENGAGEMENT",
      "EXAMPLE",
      "WARMUP",
    ]);
  });
});

// ─── PortfolioFormSchema — featuredVideos removal + viralScreenshots ─────────

describe("PortfolioFormSchema", () => {
  it("parses a minimal valid submission", () => {
    const parsed = PortfolioFormSchema.safeParse(formInput());
    expect(parsed.success).toBe(true);
  });

  it("no longer exposes `featuredVideos` on the parsed shape", () => {
    const parsed = PortfolioFormSchema.safeParse(formInput());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      // The field was removed; parsed.data must not carry it.
      expect("featuredVideos" in parsed.data).toBe(false);
    }
  });

  it("strips a stale `featuredVideos` key from input without failing", () => {
    // A v1 cached draft from before the field was removed may carry
    // `featuredVideos: [...]` in localStorage. The schema must not reject the
    // payload outright; zod's default object behaviour drops unknown keys.
    const parsed = PortfolioFormSchema.safeParse({
      ...formInput(),
      featuredVideos: [
        { url: "https://www.tiktok.com/@x/video/1", brand: "Acme" },
      ],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      // The key MUST not survive into the parsed object — otherwise a stale
      // value would silently leak through to brief.json and re-introduce the
      // dead featuredVideos contract.
      expect("featuredVideos" in parsed.data).toBe(false);
    }
  });

  it("accepts viralScreenshots with brand + viewCount per entry", () => {
    const parsed = PortfolioFormSchema.safeParse(
      formInput({
        viralScreenshots: [
          asset({ brand: "TurboAI", viewCount: "880k+" }),
          asset({
            storagePath: "portfolio-assets/pfabcviral2zzzzzzzzzzzzz.jpg",
            viewCount: "1.2M+",
          }),
        ],
      }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.viralScreenshots).toHaveLength(2);
      expect(parsed.data.viralScreenshots[0].brand).toBe("TurboAI");
      expect(parsed.data.viralScreenshots[0].viewCount).toBe("880k+");
    }
  });

  it("caps viralScreenshots at PORTFOLIO_LIMITS.maxViralScreenshots", () => {
    const over = Array.from({ length: PORTFOLIO_LIMITS.maxViralScreenshots + 1 }, (_, i) =>
      asset({ storagePath: `portfolio-assets/pfabcviralzzzzzzzzzzzz${i}.jpg` }),
    );
    const parsed = PortfolioFormSchema.safeParse(
      formInput({ viralScreenshots: over }),
    );
    expect(parsed.success).toBe(false);
  });

  it("accepts a per-entry category on viralScreenshots + exampleVideos", () => {
    const parsed = PortfolioFormSchema.safeParse(
      formInput({
        viralScreenshots: [asset({ category: "ENGAGEMENT" })],
        exampleVideos: [
          {
            storagePath: "portfolio-assets/pfabcclip1zzzzzzzzzzzzzz.mp4",
            mimeType: "video/mp4",
            sizeBytes: 1_000_000,
            category: "EXAMPLE",
          },
        ],
      }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.viralScreenshots[0].category).toBe("ENGAGEMENT");
      expect(parsed.data.exampleVideos[0].category).toBe("EXAMPLE");
    }
  });

  it("accepts liveExamples with a postId→category map (accountIds optional)", () => {
    // The STORED form copy carries only `categories` (accountIds live on
    // dedicated columns), so accountIds must be optional and a categories-only
    // liveExamples object must parse.
    const parsed = PortfolioFormSchema.safeParse(
      formInput({
        liveExamples: { categories: { post_a: "ENGAGEMENT", post_b: "EXAMPLE" } },
      }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.liveExamples?.categories).toEqual({
        post_a: "ENGAGEMENT",
        post_b: "EXAMPLE",
      });
      expect(parsed.data.liveExamples?.accountIds).toBeUndefined();
    }
  });

  it("rejects an unknown category in the liveExamples map", () => {
    const parsed = PortfolioFormSchema.safeParse(
      formInput({ liveExamples: { categories: { post_a: "BOGUS" } } }),
    );
    expect(parsed.success).toBe(false);
  });

  it("still accepts the live SELECTION shape (accountIds present)", () => {
    const parsed = PortfolioFormSchema.safeParse(
      formInput({ liveExamples: { accountIds: ["acc1", "acc2"] } }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.liveExamples?.accountIds).toEqual(["acc1", "acc2"]);
    }
  });
});

// ─── PORTFOLIO_LIMITS — featured-video cap removed ───────────────────────────

describe("PORTFOLIO_LIMITS", () => {
  it("no longer exposes maxExampleVideoUrls", () => {
    expect(
      (PORTFOLIO_LIMITS as Record<string, unknown>).maxExampleVideoUrls,
    ).toBeUndefined();
  });

  it("still exposes the viral-screenshots cap", () => {
    expect(PORTFOLIO_LIMITS.maxViralScreenshots).toBeGreaterThan(0);
  });
});

// ─── collectAssetRefs — VIRAL_SCREENSHOT entries thread brand/viewCount ──────

describe("collectAssetRefs", () => {
  it("emits VIRAL_SCREENSHOT entries that carry the brand + viewCount", () => {
    const parsed = PortfolioFormSchema.parse(
      formInput({
        viralScreenshots: [asset({ brand: "TurboAI", viewCount: "880k+" })],
      }),
    );
    const refs = collectAssetRefs(parsed);
    const viral = refs.find((r) => r.kind === "VIRAL_SCREENSHOT");
    expect(viral).toBeDefined();
    expect(viral?.ref.brand).toBe("TurboAI");
    expect(viral?.ref.viewCount).toBe("880k+");
  });

  it("threads the category through VIRAL_SCREENSHOT + EXAMPLE_VIDEO refs", () => {
    const parsed = PortfolioFormSchema.parse(
      formInput({
        viralScreenshots: [asset({ category: "ENGAGEMENT" })],
        exampleVideos: [
          {
            storagePath: "portfolio-assets/pfabcclip1zzzzzzzzzzzzzz.mp4",
            mimeType: "video/mp4",
            sizeBytes: 1_000_000,
            category: "EXAMPLE",
          },
        ],
      }),
    );
    const refs = collectAssetRefs(parsed);
    expect(
      refs.find((r) => r.kind === "VIRAL_SCREENSHOT")?.ref.category,
    ).toBe("ENGAGEMENT");
    expect(
      refs.find((r) => r.kind === "EXAMPLE_VIDEO")?.ref.category,
    ).toBe("EXAMPLE");
  });
});
