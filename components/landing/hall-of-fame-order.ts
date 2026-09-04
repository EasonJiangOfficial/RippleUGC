/**
 * The order the Hall of Fame field shows its cards in.
 *
 * Owner, 2026-09-03: *"it rearranges itself in random orders"*. Random, but
 * fair: every card shows once before any repeats (a shuffled bag), and a new
 * bag never opens on the card that just closed the old one — that would read
 * as a morph to itself, i.e. a stall.
 */

/** A shuffled 0..n-1, never starting with `avoid` when n > 1. */
export function shuffledBag(n: number, rand: () => number, avoid = -1): number[] {
  const bag = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  if (n > 1 && bag[0] === avoid) {
    const k = 1 + Math.floor(rand() * (n - 1));
    [bag[0], bag[k]] = [bag[k], bag[0]];
  }
  return bag;
}

/** An endless, fair sequence of card indices. */
export function* cardOrder(n: number, rand: () => number): Generator<number> {
  let last = -1;
  for (;;) {
    for (const i of shuffledBag(n, rand, last)) {
      last = i;
      yield i;
    }
  }
}

/**
 * Where a point is at morph progress `t` (0..1) between `a` and `b`, with a
 * per-point delay (`stagger`, 0..1 of the window) and a sideways bulge so the
 * transit reads as flight rather than a crossfade. Pure, so it is testable and
 * so the shader and this agree.
 */
export function morphEase(t: number, stagger: number, spread = 0.45): number {
  const e = Math.min(1, Math.max(0, (t - stagger * spread) / (1 - spread)));
  return e * e * (3 - 2 * e);
}

/*
 * ── The school ────────────────────────────────────────────────────────────
 * Owner, 2026-09-04: *"if you make the particles have triangles attached to
 * them to make it look like fins of fish, it kind of makes sense ... these
 * particles are like fish underwater"*. Forty-eight thousand fish taking
 * straight lines to their next spot read as static, not as a school, so the
 * transit bends: every fish rides a slow current (`schoolFlow`, a smooth field
 * of WHERE the fish is, so neighbours share it and a patch of the school turns
 * together) and starts on a sweep across the card (`morphStagger`) rather than
 * at a lottery. Both are windowed by sin(πe), so a morph begins exactly on
 * the last card and ends exactly on the next — the snap the owner saw
 * (*"as if the image resets before they move"*) cannot come back through the
 * curve.
 *
 * These are the CPU copies of what the vertex shader in HallOfFameField
 * computes; the field calls them once per morph START to snapshot where every
 * fish is, and the two must agree to the pixel, so change both or neither.
 */

/** Share of the morph window over which fish start (the stagger). */
export const MORPH_SPREAD = 0.45;
/** Sideways bulge of a fish's own flight, as a share of its travel. */
export const MORPH_BULGE = 0.14;
/** Amplitude of the shared current, in card units (card height = 1). */
export const FLOW_AMP = 0.075;

/** A smooth, slow current at card position (x, y); `seed` picks the morph's current. */
export function schoolFlow(x: number, y: number, seed: number): [number, number] {
  const s = seed * 6.2831853;
  const u = Math.sin(x * 5.1 + y * 2.3 + s) + 0.5 * Math.sin(y * 9.7 - s * 1.7 + x * 3.1);
  const v = Math.cos(y * 4.3 - x * 2.9 + s * 1.3) + 0.5 * Math.cos(x * 8.9 + s + y * 2.7);
  return [u, v];
}

/**
 * When a fish leaves: mostly a sweep across the card along `dir` (a unit
 * vector, new every morph), a little of its own lottery `rnd` (0..1).
 */
export function morphStagger(fx: number, fy: number, dirX: number, dirY: number, rnd: number): number {
  const sweep = Math.min(1, Math.max(0, ((fx - 0.5) * dirX + (fy - 0.5) * dirY) * 1.25 + 0.5));
  return 0.65 * sweep + 0.35 * rnd;
}

/** Where a fish is at eased progress `e` (0..1) on its way from (fx, fy) to (tx, ty). */
export function fishPosition(
  fx: number,
  fy: number,
  tx: number,
  ty: number,
  e: number,
  bulge: number,
  seed: number,
): [number, number] {
  const dx = tx - fx;
  const dy = ty - fy;
  const qx = fx + dx * e;
  const qy = fy + dy * e;
  const w = Math.sin(Math.PI * e);
  const [u, v] = schoolFlow(qx, qy, seed);
  return [qx + w * (-dy * bulge * MORPH_BULGE + u * FLOW_AMP), qy + w * (dx * bulge * MORPH_BULGE + v * FLOW_AMP)];
}
