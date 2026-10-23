/**
 * HALL OF FAME — turn the creator cards (18 at first; the owner adds to the
 * folder) into point sets, offline, once.
 *
 * Owner, 2026-09-03: *"the particles should match the shape of the images.
 * I don't want it to really use the images. I just want the particles to
 * reference images in terms of what to form into."*
 *
 * So the photos never ship. Each card (a blue-on-white engraving, 941×1672)
 * becomes exactly `N` (48,000) points placed by error-diffusion dithering over its INK
 * map (darkness, with the edges boosted so a face reads, not just its
 * silhouette), jittered off the grid, ordered along a Hilbert curve (so a
 * morph moves neighbourhoods together, a school), and packed as
 *   x  uint16 (0..65535 → 0..1 of the card width)
 *   y  uint16 (0..65535 → 0..1 of the card height)
 *   ink uint8 (0..255 → how dark the ink is there; the field's alpha)
 * → `public/landing/hall-of-fame/points.bin` (cards × N × 5 bytes; 4,560,000 for 19) plus a
 * manifest. Same N per card, so a morph is a 1:1 point mapping.
 *
 * The manifest also carries each card's NAME and HANDLE, in the same order as
 * the points (owner, 2026-09-04: *"did I name the image files? If I did, put
 * the name with text over it ... I want to kind of honor these UGC creators"*).
 * The labels live on the owner's Desktop set, `"Name - @handle.jpg"`, and are
 * matched to the Downloads PNGs by first name; the owner's spelling slips
 * between the two folders are in `ALIAS`.
 *
 * Run:  npx tsx scripts/build-hall-of-fame-points.mts
 *   SRC="/path/to/pngs" to point at another folder; LABELS="/path/to/jpgs"
 *   for the named set. Defaults are the owner's Downloads and Desktop
 *   folders, which is why this is a script and not a build step.
 */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const SRC = process.env.SRC ?? "/Users/easonjiangabc/Downloads/Ripple Hall of Fame";
const LABELS = process.env.LABELS ?? "/Users/easonjiangabc/Desktop/ripple-creator-thumbnails";
const OUT = join(process.cwd(), "public/landing/hall-of-fame");
/**
 * 2026-09-04, owner: *"for the pixel field there needs to be more pixels ...
 * the images the pixels are creating don't have enough detail"* — 7,000 → 17,000;
 * then *"Make the image size literally the entire left-hand side of the screen
 * so you need way more fish pixel things"* — 17,000 → 48,000 points per card.
 * Same N for every card, so a morph stays a 1:1 mapping.
 */
const N = 48000;
/**
 * Working raster width; height follows the card's aspect. Raised with N
 * (176 → 264 → 440) so the dither has ~7 cells per point to place detail in;
 * at a smaller width the eyes and jaw of a face land on the same cells.
 */
const W = 440;
/** Creators the owner explicitly removed from the public field. */
const EXCLUDED_HANDLES = new Set([
  // 2026-10-09 owner: "remove katie chen from the particle swarm".
  "@dear.kxtie",
  "@wendy.studying",
  "@therichardlin",
  // 2026-09-08 owner: take these off the landing particle field.
  // Akira was in that cut, then put back 2026-09-08, then
  // taken off the landing page again 2026-09-18.
  "@akira.ugc",
  "@sun_nicoco",
  "@sashaondaphone",
  "@studyingwkristen",
  "@henry.liftzz",
  "@fion3r",
  "@babblershii",
  "@andy.learnz",
  "@girlearningtocode",
  "@allegralearns",
  "@alfonsostudy",
  "@moushicastudies",
  "@jordanstudies0",
  "@alexstudymode",
  "@writingwitheason",
  "@savstudies",
]);
/** Downloads stem (lower-cased, before any " - ") → Desktop first name (lower-cased). */
const ALIAS: Record<string, string> = {
  amy: "ami",
  finoa: "fionr",
  sahsa: "sasha",
  savara: "savarah",
  sunnico: "sun_nicoco",
};

/** `"Alex - @alexstudymode.jpg"` → the label for the Downloads file that shares its first name. */
function readLabels() {
  const byFirst = new Map<string, { name: string; handle: string }>();
  for (const f of readdirSync(LABELS)) {
    const m = /^(.+?)\s*-\s*(@\S+)\.(?:jpe?g|png)$/i.exec(f);
    if (!m) continue;
    byFirst.set(m[1].trim().toLowerCase(), { name: m[1].trim(), handle: m[2] });
  }
  return (pngName: string) => {
    // "amy.png", "Alex - @alexstudymode.png", "Aman Yadghaz.png": the first word is the key.
    const stem = pngName.replace(/\.png$/i, "").split(/\s+-\s+|\s+/)[0].trim().toLowerCase();
    const label = byFirst.get(ALIAS[stem] ?? stem);
    if (!label) throw new Error(`no label in ${LABELS} for ${pngName} (first name "${stem}")`);
    return label;
  };
}
/**
 * The frame every card is placed in (16 of the 18 are 941×1672; two are a
 * little wider). A wider card fits the frame's width and is centred
 * vertically, so the field never changes shape between cards.
 */
const FRAME_ASPECT = 941 / 1672;

/** Distance along a Hilbert curve covering the W×H raster (a 512-cell grid; the raster is smaller). */
function hilbert(x: number, y: number, H: number): number {
  const n = 512;
  // The raster is W wide and H tall; scale the taller side onto the grid.
  const k = n / Math.max(W, H);
  let px = Math.min(n - 1, Math.floor(x * k));
  let py = Math.min(n - 1, Math.floor(y * k));
  let d = 0;
  for (let s = n / 2; s > 0; s = Math.floor(s / 2)) {
    const rx = (px & s) > 0 ? 1 : 0;
    const ry = (py & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        px = s - 1 - px;
        py = s - 1 - py;
      }
      [px, py] = [py, px];
    }
  }
  return d;
}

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
  const labelFor = readLabels();
  const files = readdirSync(SRC)
    .filter((f) => /\.png$/i.test(f))
    .sort()
    .filter((file) => !EXCLUDED_HANDLES.has(labelFor(file).handle));
  if (files.length === 0) throw new Error(`no PNGs in ${SRC}`);
  const rand = mulberry32(1337);
  const out = Buffer.alloc(files.length * N * 5);
  let aspect = 0;
  const cards = files.map(labelFor);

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
    // Order the points along a Hilbert curve, so point i of card A and point
    // i of card B sit at about the same place on their curves: neighbours on
    // one card leave together and arrive together, and the morph reads as a
    // school moving, not 48,000 fish each crossing the card alone. (This used
    // to be a shuffle, which is exactly the independent-streak look the owner
    // wants gone: "these particles are like fish underwater".)
    cells.sort((a, b) => hilbert(a % W, Math.floor(a / W), H) - hilbert(b % W, Math.floor(b / W), H));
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
    console.log(files[k], "→", cards[k].name, cards[k].handle, "cells", cells.length);
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "points.bin"), out);
  writeFileSync(
    join(OUT, "manifest.json"),
    JSON.stringify({ images: files.length, points: N, aspect: Number(aspect.toFixed(4)), cards }),
  );
  console.log("wrote", out.length, "bytes for", files.length, "cards ×", N, "points; aspect", aspect.toFixed(4));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
