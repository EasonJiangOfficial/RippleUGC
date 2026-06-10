/**
 * Contract pins for the LIVE mode of
 * portfolio-scaffold/src/components/ExampleUGC.astro (account-driven
 * example videos) + the reference composition wiring in index.astro.
 *
 * Pinned:
 *  - The classic (manual) branch is gated on `!liveEndpoint` and the live
 *    branch on `liveEndpoint` — a manual portfolio renders EXACTLY the
 *    legacy markup and emits NO hydration script (byte-identity).
 *  - The hydration script is an inline `define:vars` script (conditionally
 *    rendered — hoisted/bundled scripts would load on every page).
 *  - Fail-soft hydration: swap only with ≥1 tile (`next.length > 0`), baked
 *    snapshot stays on fetch failure, per-image fallback to the baked copy.
 *  - The live grid repeats the strict-col + per-tile cap recipe (no
 *    auto-fit, no 1fr-bounded minmax, max-w-[220px] mx-auto tiles) and
 *    never replaces manual tiles (hydration region only wraps live tiles).
 *  - Live thumbnails must be https — no javascript:/data: src injection.
 *  - index.astro composes live items first with liveId + passes
 *    liveEndpoint, and feeds LIVE_EXAMPLE assets into deriveBrandBreakdown.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const COMPONENT_PATH = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/components/ExampleUGC.astro",
);
const INDEX_PATH = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/pages/index.astro",
);

const source = readFileSync(COMPONENT_PATH, "utf-8");
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");
const indexSource = readFileSync(INDEX_PATH, "utf-8");

describe("ExampleUGC.astro — live mode gating (byte-identity for manual)", () => {
  it("gates the classic Reveal branch on !liveEndpoint", () => {
    expect(code).toMatch(/items\.length > 0 && !liveEndpoint &&/);
  });

  it("gates the live branch (and therefore the script) on liveEndpoint", () => {
    expect(code).toMatch(/items\.length > 0 && liveEndpoint &&/);
  });

  it("uses an inline define:vars script (conditional emission, no bundling)", () => {
    expect(source).toContain("define:vars={{ liveEndpoint, bakedSrcById }}");
  });

  it("defaults liveEndpoint to null so existing call sites are unchanged", () => {
    expect(code).toMatch(/liveEndpoint = null/);
  });
});

describe("ExampleUGC.astro — live grid repeats the strict-cap recipe", () => {
  it("live grid uses strict columns keyed on items.length", () => {
    // The liveGridStyle string must reuse the exact strict-col recipe.
    const liveStyle = code.match(/const liveGridStyle[\s\S]*?\.join/);
    expect(liveStyle).not.toBeNull();
    if (liveStyle) {
      expect(liveStyle[0]).toContain('repeat(2, 1fr)');
      expect(liveStyle[0]).toContain('repeat(3, 1fr)');
      expect(liveStyle[0]).toContain("items.length <= 2");
      expect(liveStyle[0]).not.toContain("auto-fit");
      expect(liveStyle[0]).not.toContain("justify-content");
    }
  });

  it("every live <figure> tile carries the max-w-[220px] mx-auto hard cap", () => {
    const figures = code.match(/<figure\b[\s\S]*?>/g) ?? [];
    expect(figures.length).toBeGreaterThan(0);
    for (const opening of figures) {
      expect(opening).toContain("max-w-[220px]");
      expect(opening).toContain("mx-auto");
    }
  });

  it("only live tiles live inside the hydration region (manual tiles are never replaced)", () => {
    // Region wraps liveItems; manualItems render after it as siblings.
    const regionBlock = code.match(
      /data-live-region[\s\S]*?<\/div>\s*\{manualItems\.map/,
    );
    expect(regionBlock).not.toBeNull();
    expect(code).toContain("liveItems.map");
    expect(code).toContain("manualItems.map");
  });
});

describe("ExampleUGC.astro — fail-soft hydration contract", () => {
  it("swaps only when the payload produced at least one tile", () => {
    expect(source).toMatch(/next\.length > 0\)?\s*region\.replaceChildren|if \(next\.length > 0\) region\.replaceChildren/);
  });

  it("keeps the baked snapshot on fetch failure (catch is a no-op)", () => {
    expect(source).toMatch(/\.catch\(\(\) => \{/);
    expect(source).toContain("baked build-time snapshot stays");
  });

  it("falls back per-image to the baked copy when a CDN thumbnail 404s", () => {
    expect(source).toContain("img.src = fallback");
  });

  it("aborts the fetch after a timeout so a hung endpoint can't stall hydration", () => {
    expect(source).toContain("AbortController");
  });

  it("requires https thumbnails (no javascript:/data: src injection)", () => {
    expect(source).toContain('/^https:\\/\\//');
  });

  it("writes payload text via textContent only (no innerHTML)", () => {
    expect(source).not.toContain("innerHTML");
    expect(source).toContain("textContent");
  });
});

describe("index.astro — reference composition wiring", () => {
  it("composes live items first, each carrying liveId", () => {
    expect(indexSource).toMatch(/\.\.\.liveExampleItems,\s*\n\s*\.\.\.videoAssets/);
    expect(indexSource).toContain("liveId: item.id");
  });

  it("passes the brief's live endpoint to ExampleUGC", () => {
    expect(indexSource).toContain(
      "liveEndpoint={brief.liveExamples?.endpoint ?? null}",
    );
  });

  it("self-hides live items whose thumbnail asset failed to download", () => {
    expect(indexSource).toContain("liveAssetByFile.has(item.localFile)");
  });

  it("feeds LIVE_EXAMPLE assets into the BrandBreakdown derivation", () => {
    const workAssetsBlock = indexSource.match(
      /const workAssets = \[[\s\S]*?\];/,
    );
    expect(workAssetsBlock).not.toBeNull();
    if (workAssetsBlock) {
      expect(workAssetsBlock[0]).toContain('assetsByKind(assets, "LIVE_EXAMPLE")');
    }
  });
});
