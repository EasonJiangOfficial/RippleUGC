/**
 * HALL OF FAME — turn the 18 creator cards into point sets, offline, once.
 *
 * Owner, 2026-09-03: *"the particles should match the shape of the images.
 * I don't want it to really use the images. I just want the particles to
 * reference images in terms of what to form into."*
 *
 * So the photos never ship. Each card (a blue-on-white engraving, 941×1672)
 * becomes exactly `N` (17,000) points placed by error-diffusion dithering over its INK
 * map (darkness, with the edges boosted so a face reads, not just its
 * silhouette), jittered off the grid, shuffled, and packed as
 *   x  uint16 (0..65535 → 0..1 of the card width)
 *   y  uint16 (0..65535 → 0..1 of the card height)
 *   ink uint8 (0..255 → how dark the ink is there; the field's alpha)
 * → `public/landing/hall-of-fame/points.bin` (18 × N × 5 bytes = 1,530,000) plus a tiny
 * manifest. Same N per card, so a morph is a 1:1 point mapping.
 *
 * Run:  npx tsx scripts/build-hall-of-fame-points.mts
 *   SRC="/path/to/pngs" to point at another folder; default is the owner's
 *   Downloads folder, which is why this is a script and not a build step.
 */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const SRC = process.env.SRC ?? "/Users/easonjiangabc/Downloads/Ripple Hall of Fame";
const OUT = join(process.cwd(), "public/landing/hall-of-fame");
/**
 * 2026-09-04, owner: *"for the pixel field there needs to be more pixels ...
 * the images the pixels are creating don't have enough detail"* — 7,000 → 17,000
 * points per card. Same N for every card, so a morph stays a 1:1 mapping.
 */
const N = 17000;
/**
 * Working raster width; height follows the card's aspect. Raised with N
 * (176 → 264) so the dither has ~7 cells per point to place detail in; at the
 * old width the eyes and jaw of a 17,000-point face landed on the same cells.
 */
const W = 264;
/**
 * The frame every card is placed in (16 of the 18 are 941×1672; two are a
 * little wider). A wider card fits the frame's width and is centred
 * vertically, so the field never changes shape between cards.
 */
const FRAME_ASPECT = 941 / 1672;

/** Deterministic PRNG so a re-run gives the same file. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function importanceMap(file: string) {
  const meta = await sharp(file).metadata();
  const H = Math.round((W * (meta.height ?? 1)) / (meta.width ?? 1));
  const { data } = await sharp(file)
    .resize(W, H, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const lum = (x: number, y: number) => data[y * W + x] / 255;
  const imp = new Float32Array(W * H);
  const ink = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = 1 - lum(x, y);
      // Sobel magnitude, clamped at the borders.
      const l = lum(Math.max(0, x - 1), y);
      const r = lum(Math.min(W - 1, x + 1), y);
      const u = lum(x, Math.max(0, y - 1));
      const dn = lum(x, Math.min(H - 1, y + 1));
      const edge = Math.min(1, Math.hypot(r - l, dn - u) * 2);
      // Tone first, edges second: a face is mostly tone, but the jaw line and
      // the eyes are edges, and without them a portrait is a blob.
      imp[y * W + x] = Math.pow(d, 1.15) + 0.55 * edge;
      ink[y * W + x] = Math.min(1, d + 0.35 * edge);
    }
  }
  return { imp, ink, H };
}

function dither(imp: Float32Array, W: number, H: number, want: number) {
  // Scale so the expected point count is `want`, then diffuse the error.
  let sum = 0;
  for (const v of imp) sum += v;
  const scale = want / sum;
  const err = new Float32Array(W * H);
  const on: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const v = imp[i] * scale + err[i];
      const q = v >= 0.5 ? 1 : 0;
      if (q) on.push(i);
      const e = v - q;
      if (x + 1 < W) err[i + 1] += (e * 7) / 16;
      if (y + 1 < H) {
        if (x > 0) err[i + W - 1] += (e * 3) / 16;
        err[i + W] += (e * 5) / 16;
        if (x + 1 < W) err[i + W + 1] += e / 16;
      }
    }
  }
  return on;
}

async function main() {
  const files = readdirSync(SRC)
    .filter((f) => /\.png$/i.test(f))
    .sort();
  if (files.length === 0) throw new Error(`no PNGs in ${SRC}`);
  const rand = mulberry32(1337);
  const out = Buffer.alloc(files.length * N * 5);
  let aspect = 0;

  for (let k = 0; k < files.length; k++) {
    const file = join(SRC, files[k]);
    const { imp, ink, H } = await importanceMap(file);
    const own = W / H;
    aspect = FRAME_ASPECT;
    // Fit the card inside the frame: a wider card keeps the frame's width and
    // shrinks vertically; a taller one keeps the height and shrinks sideways.
    const kx = Math.min(1, own / FRAME_ASPECT);
    const ky = Math.min(1, FRAME_ASPECT / own);
    let cells = dither(imp, W, H, N);
    // Exactly N: trim at random, or top up with jittered duplicates of the
    // darkest cells (never a bare repeat — the jitter is what hides it).
    while (cells.length > N) cells.splice(Math.floor(rand() * cells.length), 1);
    const byInk = [...cells].sort((a, b) => ink[b] - ink[a]);
    let fill = 0;
    while (cells.length < N) cells.push(byInk[fill++ % byInk.length]);
    // Shuffle so point i of card A maps to a random point of card B.
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    cells.forEach((cell, i) => {
      const cx = cell % W;
      const cy = Math.floor(cell / W);
      const x = 0.5 + ((cx + rand()) / W - 0.5) * kx;
      const y = 0.5 + ((cy + rand()) / H - 0.5) * ky;
      const o = (k * N + i) * 5;
      out.writeUInt16LE(Math.round(Math.min(1, Math.max(0, x)) * 65535), o);
      out.writeUInt16LE(Math.round(Math.min(1, Math.max(0, y)) * 65535), o + 2);
      out.writeUInt8(Math.round(Math.min(1, Math.max(0.12, ink[cell])) * 255), o + 4);
    });
    console.log(files[k], "cells", cells.length);
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "points.bin"), out);
  writeFileSync(
    join(OUT, "manifest.json"),
    JSON.stringify({ images: files.length, points: N, aspect: Number(aspect.toFixed(4)) }),
  );
  console.log("wrote", out.length, "bytes for", files.length, "cards ×", N, "points; aspect", aspect.toFixed(4));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
