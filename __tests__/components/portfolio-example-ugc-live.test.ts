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
 *  - The live strip repeats the manual recipe: a centered flex row
 *    (`display: flex` + `width: max-content` + `margin-inline: auto`) of
 *    fixed-width `w-[150px] sm:w-[200px] shrink-0` tiles — and never replaces
 *    manual tiles (the hydration region only wraps live tiles).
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

describe("ExampleUGC.astro — live strip repeats the flex-strip recipe", () => {
  it("live strip is a centered flex row (max-content + margin-inline auto), not a grid", () => {
    // The liveRowStyle string must mirror the manual rowStyle: a flex strip,
    // never a grid / auto-fit / justify-content recipe.
    const liveStyle = code.match(/const liveRowStyle\s*=\s*["'][\s\S]*?["']/);
    expect(liveStyle).not.toBeNull();
    if (liveStyle) {
      expect(liveStyle[0]).toContain("display: flex");
      expect(liveStyle[0]).toContain("width: max-content");
      expect(liveStyle[0]).toContain("margin-inline: auto");
      expect(liveStyle[0]).not.toContain("grid");
      expect(liveStyle[0]).not.toContain("auto-fit");
      expect(liveStyle[0]).not.toContain("justify-content");
    }
  });

  it("every live <figure> tile is a fixed-width, non-shrinking strip tile (w-[150px] → sm:w-[200px], shrink-0)", () => {
    const figures = code.match(/<figure\b[\s\S]*?>/g) ?? [];
    expect(figures.length).toBeGreaterThan(0);
    for (const opening of figures) {
      expect(opening).toContain("w-[150px]");
      expect(opening).toContain("sm:w-[200px]");
      expect(opening).toContain("shrink-0");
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
    // The empty catch IS the fail-soft contract: on any network/shape failure
    // nothing is swapped, so the server-rendered baked tiles stay in place.
    expect(source).toContain(".catch(() => {})");
    expect(source).toMatch(/baked snapshot in place/i);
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
