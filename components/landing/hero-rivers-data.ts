/**
 * Layout maths for the landing hero's thumbnail rivers.
 *
 * Pure data + pure functions so the row composition is testable without a DOM
 * or a GL context: `app/__tests__/landing-hero-rivers.test.tsx` asserts against
 * `public/landing/inspiration/manifest.json` that every scraped thumbnail is on
 * screen and that no row ever shows the same tile twice in a row.
 */

/** The scraped Instagram reel thumbnails, `01.jpg` … `30.jpg`. */
export const RIVER_FILE_COUNT = 30;

export const RIVER_FILES: readonly string[] = Array.from(
  { length: RIVER_FILE_COUNT },
  (_, i) => `${String(i + 1).padStart(2, "0")}.jpg`,
);

export const RIVER_DIR = "/landing/inspiration";

/** Tiles in ONE strip. The strip is duplicated to make the marquee seamless,
 *  so a row shows 2x this many tiles and 16 covers 2x a 1440 viewport at the
 *  desktop band height. Also the baked GL strip width: 16 * 224 = 3584px, under
 *  the 4096 texture floor every WebGL2 implementation guarantees. */
export const TILES_PER_ROW = 16;

/** Baked tile size for the GL strip textures (9:16, the reel aspect). */
export const TILE_TEX_W = 224;
export const TILE_TEX_H = 398;

/**
 * Row config. Directions alternate (owner: "each row alternating left and
 * right"), every row has its own loop duration ("at different pacings"), and
 * `phase` slides the strip's start so tile edges never line up into columns.
 */
export interface RiverRow {
  /** Seconds for one full loop of the duplicated strip. */
  readonly durationSec: number;
  /** -1 travels left, +1 travels right. */
  readonly dir: -1 | 1;
  /** Fraction of one strip the row starts pre-scrolled by, 0..1. */
  readonly phase: number;
}

export const RIVER_ROWS: readonly RiverRow[] = [
  { durationSec: 38, dir: -1, phase: 0 },
  { durationSec: 52, dir: 1, phase: 0.37 },
  { durationSec: 44, dir: -1, phase: 0.13 },
  { durationSec: 60, dir: 1, phase: 0.61 },
  { durationSec: 48, dir: -1, phase: 0.28 },
];

/** Rows drawn at <640px. Fewer, so each tile stays big enough to read. */
export const MOBILE_ROW_COUNT = 3;

/**
 * The files in one row's strip.
 *
 * `stride` (11) is coprime with 30, so 16 consecutive steps land on 16
 * DISTINCT files — no tile ever repeats inside a row, seam included. The
 * per-row start offset (7) is also coprime with 30, so the five rows between
 * them cover all 30 files.
 */
export function rowFiles(rowIndex: number): string[] {
  const out: string[] = [];
  for (let k = 0; k < TILES_PER_ROW; k++) {
    out.push(RIVER_FILES[(rowIndex * 7 + k * 11) % RIVER_FILE_COUNT]);
  }
  return out;
}

/** Every tile on screen, row by row. */
export function allRowFiles(): string[][] {
  return RIVER_ROWS.map((_, i) => rowFiles(i));
}
