/**
 * Asset resolution helpers.
 *
 * The worker downloads every brief asset into `assets/` next to `brief.json`.
 * The skill copies the assets it uses into `src/assets/` (or `public/`) of the
 * generated `./out` project and references them from components. These helpers
 * filter/sort the `brief.assets` array by kind so component code stays terse.
 */
import type { BriefAsset, AssetKind } from "./types";

/** All assets of a given kind, sorted by `sortOrder`. */
export function assetsByKind(
  assets: readonly BriefAsset[],
  kind: AssetKind,
): BriefAsset[] {
  return assets
    .filter((a) => a.kind === kind)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

/** The first asset of a kind (e.g. the single profile picture), or null. */
export function firstAsset(
  assets: readonly BriefAsset[],
  kind: AssetKind,
): BriefAsset | null {
  return assetsByKind(assets, kind)[0] ?? null;
}

/**
 * Public-path helper. The skill places used assets under `public/assets/` so
 * Astro copies them verbatim into `dist/`. Given a brief asset, this returns
 * the path the generated site should reference.
 */
export function publicAssetPath(asset: BriefAsset): string {
  return `/assets/${asset.localFile}`;
}
