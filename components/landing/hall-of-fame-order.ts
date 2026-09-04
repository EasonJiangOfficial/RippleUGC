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
