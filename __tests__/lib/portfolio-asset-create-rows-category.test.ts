/**
 * Unit test for `assetCreateRows` (lib/portfolio/edit-brief.ts) — specifically
 * the showcase-gated `category` threading added with video categorization.
 *
 * `assetCreateRows` builds the PortfolioAsset create rows the worker reads, so
 * it MUST carry the per-video `category` onto VIRAL_SCREENSHOT + EXAMPLE_VIDEO
 * rows (and strip it on every other kind, like brand/viewCount).
 *
 * edit-brief.ts pulls in prisma/queue/storage at module load, so those are
 * mocked even though this test only exercises the pure `assetCreateRows`.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/storage", () => ({ deleteStorageObject: vi.fn() }));

import { assetCreateRows } from "@/lib/portfolio/edit-brief";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";

function form(overrides: Record<string, unknown> = {}) {
  return PortfolioFormSchema.parse({
    email: "ava@example.com",
    displayName: "Ava",
    preferredSlug: "ava-creates",
    niches: ["Beauty"],
    handles: [{ platform: "TIKTOK", handle: "@ava" }],
    ...overrides,
  });
}

describe("assetCreateRows — category threading", () => {
  it("threads category onto VIRAL_SCREENSHOT + EXAMPLE_VIDEO rows", () => {
    const rows = assetCreateRows(
      form({
        viralScreenshots: [
          {
            storagePath: "portfolio-assets/pfv1asset000000000000000.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 100,
            category: "ENGAGEMENT",
          },
        ],
        exampleVideos: [
          {
            storagePath: "portfolio-assets/pfc1asset000000000000000.mp4",
            mimeType: "video/mp4",
            sizeBytes: 1000,
            category: "EXAMPLE",
          },
        ],
      }),
    );
    const viral = rows.find((r) => r.kind === "VIRAL_SCREENSHOT");
    const clip = rows.find((r) => r.kind === "EXAMPLE_VIDEO");
    expect(viral?.category).toBe("ENGAGEMENT");
    expect(clip?.category).toBe("EXAMPLE");
  });

  it("stores null category when omitted (= NORMAL default)", () => {
    const rows = assetCreateRows(
      form({
        viralScreenshots: [
          {
            storagePath: "portfolio-assets/pfv1asset000000000000000.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 100,
          },
        ],
      }),
    );
    expect(rows.find((r) => r.kind === "VIRAL_SCREENSHOT")?.category).toBeNull();
  });

  it("never carries category on non-showcase kinds (defence in depth)", () => {
    const rows = assetCreateRows(
      form({
        // lifestylePhotos are LIFESTYLE kind — a stray category must be stripped.
        lifestylePhotos: [
          {
            storagePath: "portfolio-assets/pflifeasset0000000000000.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 100,
            category: "WARMUP",
          },
        ],
      }),
    );
    expect(rows.find((r) => r.kind === "LIFESTYLE")?.category).toBeNull();
  });
});
