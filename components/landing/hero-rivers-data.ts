/**
 * Layout maths for the landing hero's thumbnail rivers.
 *
 * Pure data + pure functions so the row composition is testable without a DOM
 * or a GL context: `app/__tests__/landing-hero-rivers.test.tsx` asserts against
 * `public/landing/inspiration/manifest.json` that every scraped thumbnail is on
 * screen and that NO TILE APPEARS TWICE ANYWHERE.
 *
 * ⚠️ THE NO-REPEAT RULE IS ARITHMETIC, NOT STYLING. Owner, 2026-09-03: *"I see
 * some repeat thumbnails in the hero make sure there's enough thumbnails, so it
 * doesn't repeat, scrape more if you have to"*. A 1440x900 viewport shows about
 * 75 tiles at once across the five rows, so 30 files could not avoid repeating
 * however they were dealt. The fix was more files (30 -> 90, one per creator,
 * portrait only) plus a DISJOINT deal: each row takes its own slice of one
 * permutation, so a tile belongs to exactly one row and appears exactly once in
 * that row's strip.
 */

/** The scraped reel thumbnails, `01.jpg` … `90.jpg`. */
export const RIVER_FILE_COUNT = 90;

export const RIVER_FILES: readonly string[] = Array.from(
  { length: RIVER_FILE_COUNT },
  (_, i) => `${String(i + 1).padStart(2, "0")}.jpg`,
);

export const RIVER_DIR = "/landing/inspiration";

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
 * Tiles in ONE strip. Derived, so adding thumbnails widens the rows instead of
 * stranding the new files off-layout — and the suite pins that the file count
 * divides evenly, because a remainder would mean files nobody ever sees.
 *
 * ⚠️ It also sets the baked GL strip width: 18 * 224 = 4032px. `bake()` clamps
 * the tile size to MAX_TEXTURE_SIZE, so a much larger number degrades to a
 * softer strip rather than to a blank canvas — but keep it in mind before
 * doubling the tile count.
 */
export const TILES_PER_ROW = Math.floor(RIVER_FILE_COUNT / RIVER_ROWS.length);

/** Baked tile size for the GL strip textures (9:16, the reel aspect). */
export const TILE_TEX_W = 224;
export const TILE_TEX_H = 398;

/**
 * One permutation of every file, dealt out to the rows in disjoint slices.
 *
 * `stride` (37) is coprime with 90, so stepping through it visits all 90 files
 * exactly once — which is what makes each row's slice disjoint from every
 * other row's and gives the no-repeat guarantee. It is also far enough from 1
 * that neighbouring tiles are not neighbouring rows of the manifest, which is
 * sorted by view count and would otherwise deal five bands of similar posts.
 */
const STRIDE = 37;

function permutation(): string[] {
  const out: string[] = [];
  for (let i = 0; i < RIVER_FILE_COUNT; i++) {
    out.push(RIVER_FILES[(i * STRIDE) % RIVER_FILE_COUNT]);
  }
  return out;
}

/** The files in one row's strip. */
export function rowFiles(rowIndex: number): string[] {
  const all = permutation();
  return all.slice(rowIndex * TILES_PER_ROW, (rowIndex + 1) * TILES_PER_ROW);
}

/** Every tile on screen, row by row. */
export function allRowFiles(): string[][] {
  return RIVER_ROWS.map((_, i) => rowFiles(i));
}
