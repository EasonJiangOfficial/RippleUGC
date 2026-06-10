/**
 * Brief-builder tests for live example videos + the MANUAL-PORTFOLIO
 * REGRESSION PIN.
 *
 * The pin is the mechanism that keeps existing manual portfolios building
 * byte-identically: `buildBrief` for a portfolio without a live selection
 * must produce EXACTLY the legacy JSON shape — same keys, same order, no
 * `liveExamples` key, no LIVE_EXAMPLE assets. The worker hashes
 * `JSON.stringify(sanitizedBrief)` for the skill-output cache, so any
 * accidental new key would change the hash, miss the cache and re-generate
 * (and re-deploy different bytes) for every untouched manual portfolio.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async (path: string) => `signed:${path}`),
}));

import { buildBrief } from "@/lib/portfolio/brief";
import type { LiveExamplePick } from "@/lib/portfolio/live-examples";

const BASE_URL = "https://rippleugc.com";
process.env.NEXTAUTH_URL = BASE_URL;

function makePortfolio(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pf_live1",
    slug: "ava",
    briefVersion: 1,
    status: "GENERATING",
    paidAt: null,
    trialEndsAt: new Date("2030-01-01T00:00:00.000Z"),
    // Live-selection columns — default to the manual shape.
    publicId: null,
    liveExamplesEnabled: false,
    liveExampleAccountIds: [],
    liveExampleUserId: null,
    formData: {
      email: "ava@example.com",
      displayName: "Ava",
      preferredSlug: "ava",
      niches: ["beauty"],
      handles: [{ platform: "TIKTOK", handle: "@ava" }],
      metrics: [],
      brands: [],
      testimonials: [],
      aesthetic: { vibe: "MINIMAL" },
    },
    ...overrides,
  };
}

const PICKS: LiveExamplePick[] = [
  {
    postId: "post_a",
    platform: "INSTAGRAM",
    views: 1_200_000,
    viewsDisplay: "1.2M",
    thumbnailUrl: "https://cdn.ig.example/a.jpg",
    caption: "Launch GRWM",
    postedAt: "2026-06-01T00:00:00.000Z",
    brand: "Acme",
  },
  {
    postId: "post_b",
    platform: "TIKTOK",
    views: 80_000,
    viewsDisplay: "80K",
    thumbnailUrl: "https://cdn.tt.example/b.jpg",
    caption: null,
    postedAt: "2026-05-01T00:00:00.000Z",
    brand: null,
  },
];

describe("buildBrief — manual portfolio regression pin", () => {
  it("emits EXACTLY the legacy shape (keys + order) when no live selection exists", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const portfolio = makePortfolio() as any;
    const brief = await buildBrief({
      portfolio,
      assets: [],
      adminBrands: [],
    });

    // Top-level key ORDER is part of the byte-identity contract — the brief
    // hash is computed over JSON.stringify of this object.
    expect(Object.keys(brief)).toEqual([
      "schemaVersion",
      "portfolioId",
      "slug",
      "briefVersion",
      "feedback",
      "form",
      "assets",
      "trial",
    ]);
    expect("liveExamples" in brief).toBe(false);
    expect(brief.assets).toEqual([]);
    // And the serialized form carries no live key either.
    expect(JSON.stringify(brief)).not.toContain("liveExamples");
    expect(JSON.stringify(brief)).not.toContain("LIVE_EXAMPLE");
  });

  it("ignores passed picks when the portfolio is not opted in (defense in depth)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const portfolio = makePortfolio() as any;
    const brief = await buildBrief({
      portfolio,
      assets: [],
      adminBrands: [],
      liveExamples: PICKS,
    });
    expect("liveExamples" in brief).toBe(false);
    expect(brief.assets).toEqual([]);
  });

  it("omits the key when enabled but publicId is missing (endpoint would be unservable)", async () => {
    const portfolio = makePortfolio({
      liveExamplesEnabled: true,
      liveExampleAccountIds: ["acc1"],
      liveExampleUserId: "user1",
      publicId: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
    const brief = await buildBrief({
      portfolio,
      assets: [],
      adminBrands: [],
      liveExamples: PICKS,
    });
    expect("liveExamples" in brief).toBe(false);
  });
});

describe("buildBrief — live portfolio", () => {
  const PUBLIC_ID = "0123456789abcdef0123456789abcdef";

  function livePortfolio() {
    return makePortfolio({
      liveExamplesEnabled: true,
      liveExampleAccountIds: ["acc1", "acc2"],
      liveExampleUserId: "user1",
      publicId: PUBLIC_ID,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
  }

  it("carries the tokenized endpoint + the snapshot items", async () => {
    const brief = await buildBrief({
      portfolio: livePortfolio(),
      assets: [],
      adminBrands: [],
      liveExamples: PICKS,
    });
    expect(brief.liveExamples).toEqual({
      endpoint: `${BASE_URL}/api/portfolio/live/${PUBLIC_ID}`,
      items: [
        {
          id: "post_a",
          platform: "INSTAGRAM",
          brand: "Acme",
          viewCount: "1.2M",
          caption: "Launch GRWM",
          localFile: "live_example-post_a.jpg",
        },
        {
          id: "post_b",
          platform: "TIKTOK",
          brand: null,
          viewCount: "80K",
          caption: null,
          localFile: "live_example-post_b.jpg",
        },
      ],
    });
  });

  it("adds one LIVE_EXAMPLE brief asset per pick with brand + viewCount for BrandBreakdown", async () => {
    const brief = await buildBrief({
      portfolio: livePortfolio(),
      assets: [],
      adminBrands: [],
      liveExamples: PICKS,
    });
    const liveAssets = brief.assets.filter((a) => a.kind === "LIVE_EXAMPLE");
    expect(liveAssets).toHaveLength(2);
    expect(liveAssets[0]).toMatchObject({
      id: "live-post_a",
      localFile: "live_example-post_a.jpg",
      // The worker's downloadTo fetches this platform CDN URL like any
      // signed URL; the deployed site then serves its OWN baked copy.
      signedUrl: "https://cdn.ig.example/a.jpg",
      mimeType: "image/jpeg",
      brand: "Acme",
      viewCount: "1.2M",
    });
    expect(liveAssets[1].brand).toBeNull();
    // Live assets sort after every manual/admin asset.
    expect(liveAssets[0].sortOrder).toBeGreaterThanOrEqual(2000);
  });

  it("money-free: the serialized brief carries no payment-shaped live fields", async () => {
    const brief = await buildBrief({
      portfolio: livePortfolio(),
      assets: [],
      adminBrands: [],
      liveExamples: PICKS,
    });
    const live = JSON.stringify(brief.liveExamples);
    expect(live).not.toMatch(/pay|earn|cpm|amount|rate|Snapshot/);
  });

  it("empty pick → no liveExamples key (section falls back to manual items)", async () => {
    const brief = await buildBrief({
      portfolio: livePortfolio(),
      assets: [],
      adminBrands: [],
      liveExamples: [],
    });
    expect("liveExamples" in brief).toBe(false);
    expect(brief.assets.some((a) => a.kind === "LIVE_EXAMPLE")).toBe(false);
  });
});
