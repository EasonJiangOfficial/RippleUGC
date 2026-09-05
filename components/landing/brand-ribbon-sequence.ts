/**
 * THE BAND'S LOGO ORDER — what is written on each pass of the ribbon's strip.
 *
 * Owner, 2026-09-04: *"I'm seeing the same logos on each line. Also only some
 * logos show up in the inner ribbon. They should be random or something. It
 * shouldn't be repeating. On the ribbon"*.
 *
 * ═══ THE TWO THINGS THAT WERE WRONG, AND THEY ARE ONE FACT ═════════════════
 * The band's texture held ONE run of [label, ...brands] and was tiled with
 * `TEXTURE_WRAP_S = REPEAT`, while the strip's texture coordinate is
 *
 *     u = t · runsPerTurn / 2π + drift
 *
 * — an affine function of the helix angle. Two consequences fall straight out
 * of that and both are what the owner saw:
 *
 *   1. **Every turn is the same picture.** At `runsPerTurn = 1` (desktop), one
 *      turn advances `u` by exactly 1, so `u mod 1` — which is all the sampler
 *      sees — is IDENTICAL at the same angle on every turn. Three turns in
 *      frame meant the same five marks at the same three x positions, stacked.
 *
 *   2. **The near half can only ever show a fixed slice of the run.** The near
 *      pass is `cos t > 0`, i.e. a fixed half-turn of `t`, so it maps to the
 *      fixed window `u mod 1 ∈ [0.75, 1) ∪ [0, 0.25)`. With 3 label slots and
 *      18 brands that window holds the label, the first two brands and the
 *      last five: NINE brands could not appear on the inner band at all until
 *      the content drift (0.45 of a run over the whole track) had carried them
 *      there, which is past progress 0.55. It was never a texture cap or an
 *      atlas width — it is a UV window.
 *
 * ═══ SO THE STRIP CARRIES SEVERAL DIFFERENT PASSES ═════════════════════════
 * The atlas is baked once per PASS instead of once in total, and the shader
 * picks the layer from `floor(u)` — so consecutive turns read consecutive
 * passes and the picture repeats only every `passes` turns, which is further
 * apart than the frame is tall. This module decides what goes on each pass.
 *
 * The invariants, all of them measured by `brand-ribbon-sequence.test.ts`:
 *
 *   • every pass carries every brand exactly once (nothing is dropped)
 *   • no brand sits under itself on the turn below — which is NOT the same as
 *     "the same slot on the next pass", and that difference shipped the bug a
 *     second time. See `turnJoins`: only a frame at `runsPerTurn = 1` stacks
 *     slot i over slot i. The phone runs 0.9, so the turn below reads the next
 *     pass slid back 2.1 slots, and comparing position i against position i
 *     there tests a pair the visitor never sees while the real pair goes
 *     unchecked. The rule now takes the geometry's shift.
 *   • the last brand of a pass is never the first of the next, so the marks do
 *     not pair up across the join either
 *   • every brand lands on a near slot at least once AND on a far slot at
 *     least once, which is what puts the whole roster on the inner band
 *   • the wrap counts: pass `n − 1` is adjacent to pass 0 as well, because the
 *     strip repeats
 *
 * ⚠️ SEEDED, NEVER `Math.random`. The order has to be the same value on the
 * server and on the client and in every capture, so it comes from the same
 * `mulberry32` the light layer uses (`brand-ribbon-light.ts`) with a fixed
 * seed. Randomness here is a look, not entropy.
 */

/** Deterministic, so a capture of one scroll position is the same every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seed. Any value works; this one is fixed so the band never changes. */
export const RIBBON_SEQUENCE_SEED = 0x2f11;

/**
 * Does slot `slot` of `slots` land on the NEAR half of the cylinder?
 *
 * The near pass is `cos t > 0`, a half-turn centred on `t = 0`, and one pass
 * spans one turn — so the near half sees the first and last quarters of a pass
 * and the far half sees the middle half. This is the whole reason the roster
 * has to move between slots from pass to pass.
 *
 * ⚠️ IT IS THE DESKTOP GEOMETRY, AND THAT IS THE STRICT CASE. A frame whose
 * `runsPerTurn` is not exactly 1 (the phone runs 0.9) slides this window along
 * the strip a little on every turn, so it shows MORE of the run on the near
 * half, not less. Satisfying the window here satisfies it there. (The SAME
 * slide is the opposite of harmless for the adjacency rule — see `turnJoins`.)
 */
export function isNearSlot(slot: number, slots: number): boolean {
  const centre = (slot + 0.5) / slots;
  return centre < 0.25 || centre >= 0.75;
}

/** A seeded Fisher-Yates over `0 … n-1`. */
function shuffle(n: number, rnd: () => number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const swap = a[i];
    a[i] = a[j];
    a[j] = swap;
  }
  return a;
}

/**
 * WHICH PASS SITS UNDER THIS ONE, AND HOW FAR IT HAS SLID.
 *
 * ⚠️ THIS IS THE HALF THE FIRST FIX MISSED, AND IT MISSED IT ON THE PHONE. The
 * strip's texture coordinate is `u = t · runsPerTurn / 2π + drift` and the pass
 * is `floor(u)`, so one whole turn (`t += 2π`) advances `u` by `runsPerTurn`:
 *
 *   • **desktop, `runsPerTurn = 1`.** `u` gains exactly 1, so the turn below is
 *     the next pass at the SAME fraction of the run — slot i over slot i. The
 *     old `a[i] !== b[i]` test was right, but only here.
 *   • **the phone, `runsPerTurn = 0.9`.** `u` gains 0.9. Where that carries
 *     `floor(u)` the turn below is the next pass with `fract(u)` shifted by
 *     −0.1 of a run — with 21 slots, −2.1 slots. So the mark at slot i is
 *     stacked over slot i − 2 (and a tenth of i − 3) of the pass below, and
 *     `a[i] !== b[i]` compares a pair that is never vertically aligned. The
 *     shipped order duly had Jobright over Jobright and Shogo over Shogo on 2
 *     of its 4 turn-joins — the owner's exact complaint, surviving on mobile.
 *   • where the 0.9 does NOT carry the floor, the turn below is the SAME pass
 *     slid 18.9 slots. A pass is a permutation, so it cannot collide with
 *     itself at any shift; that case needs no constraint, which is why only
 *     `passDelta >= 1` is returned.
 *
 * Returned as slot offsets rather than a hard-coded window so a future frame
 * with some third `runsPerTurn` is covered by arithmetic and not by luck. The
 * shift is fractional, so BOTH bounding slots are returned: a mark 2.1 slots
 * over the join overlaps its neighbour below at −2 and at −3.
 */
export function turnJoins(
  runsPerTurn: number,
  slots: number,
): { passDelta: number; offset: number }[] {
  const out: { passDelta: number; offset: number }[] = [];
  for (const passDelta of new Set([
    Math.floor(runsPerTurn),
    Math.ceil(runsPerTurn),
  ])) {
    if (passDelta < 1) continue;
    const shift = (runsPerTurn - passDelta) * slots;
    for (const offset of new Set([Math.floor(shift), Math.ceil(shift)])) {
      out.push({ passDelta, offset });
    }
  }
  return out;
}

/**
 * No brand stacked over itself, where `below` is the turn under `above` slid by
 * `offset` slots.
 *
 * An offset that walks off either end lands on a label slot or on the run
 * beyond this one, so there is no mark to collide with and the position is
 * skipped. That is the conservative direction: it can only add work, never
 * excuse a collision.
 */
function noSharedColumn(
  above: readonly number[],
  below: readonly number[],
  offset: number,
): boolean {
  return above.every((brand, i) => {
    const j = i + offset;
    return j < 0 || j >= below.length || below[j] !== brand;
  });
}

/** The mark at the end of one pass is not the mark that opens the next. */
function noRepeatAtJoin(a: readonly number[], b: readonly number[]): boolean {
  return a[a.length - 1] !== b[0];
}

/**
 * How many brands still miss a half. Zero is the whole point: a brand that
 * only ever lands on far slots is a brand the visitor never reads, which is
 * the *"only some logos show up in the inner ribbon"* half of the report.
 */
function brandsMissingAHalf(
  passes: readonly (readonly number[])[],
  brands: number,
  labelSlots: number,
): number {
  const slots = labelSlots + brands;
  const near = new Set<number>();
  const far = new Set<number>();
  for (const pass of passes) {
    pass.forEach((brand, position) => {
      (isNearSlot(labelSlots + position, slots) ? near : far).add(brand);
    });
  }
  let missing = 0;
  for (let b = 0; b < brands; b++) if (!near.has(b) || !far.has(b)) missing++;
  return missing;
}

/**
 * Does `cand`, placed at index `p`, stack cleanly on everything already chosen?
 *
 * The strip repeats every `passes` runs, so pass indices are modular: the last
 * pass sits under the first one as surely as pass 0 sits over pass 1, and a
 * rule that only looked at `p - 1` would let the defect show once per repeat.
 */
function stacksClean(
  chosen: readonly (readonly number[])[],
  cand: readonly number[],
  p: number,
  passes: number,
  joins: readonly { passDelta: number; offset: number }[],
): boolean {
  return joins.every(({ passDelta, offset }) =>
    chosen.every((other, q) => {
      if ((q + passDelta) % passes === p && !noSharedColumn(other, cand, offset)) {
        return false; // `other` is the turn above `cand`
      }
      if ((p + passDelta) % passes === q && !noSharedColumn(cand, other, offset)) {
        return false; // `cand` is the turn above `other`
      }
      return true;
    }),
  );
}

/** One candidate set: adjacency satisfied by rejection, or nothing. */
function attempt(
  brands: number,
  passes: number,
  joins: readonly { passDelta: number; offset: number }[],
  seed: number,
): number[][] | null {
  const rnd = mulberry32(seed);
  const out: number[][] = [];
  for (let p = 0; p < passes; p++) {
    let picked: number[] | null = null;
    for (let tries = 0; tries < 200 && !picked; tries++) {
      const cand = shuffle(brands, rnd);
      // The join is the strip's LINEAR seam — pass p's last mark is followed by
      // pass p+1's first mark however the helix is wound — so it is geometry
      // independent and checked on consecutive passes only.
      const prev = out[p - 1];
      if (prev && !noRepeatAtJoin(prev, cand)) continue;
      if (p === passes - 1 && passes > 1 && !noRepeatAtJoin(cand, out[0])) continue;
      if (!stacksClean(out, cand, p, passes, joins)) continue;
      picked = cand;
    }
    if (!picked) return null;
    out.push(picked);
  }
  return out;
}

/** Whole-set attempts before we settle for the closest one found. */
const SEED_ATTEMPTS = 400;

/**
 * The brand order for each pass of the strip, as indices into the brand list.
 *
 * Deterministic for a given seed, and it always returns: adjacency is enforced
 * by construction, and the half-coverage constraint is met by trying seeds and
 * keeping the best one seen. In the shipped configuration the search lands on
 * a fully satisfying set within a handful of attempts (the test asserts zero
 * misses), so the "best effort" branch is a guarantee of termination and not a
 * quality the band is expected to rely on.
 */
export function ribbonPassOrder({
  brands,
  passes,
  labelSlots,
  runsPerTurn,
  seed = RIBBON_SEQUENCE_SEED,
}: {
  brands: number;
  passes: number;
  labelSlots: number;
  /**
   * The frame's runs per turn. REQUIRED, and deliberately not defaulted: the
   * default that would have been correct (1) is the desktop, and a new frame
   * that forgot to pass its own value would silently get the desktop's rule and
   * the phone's bug. See `turnJoins`.
   */
  runsPerTurn: number;
  seed?: number;
}): number[][] {
  if (brands <= 0 || passes <= 0) return [];
  if (brands === 1 || passes === 1) {
    // Nothing to arrange: one pass cannot differ from itself, and one brand
    // cannot move. Both are configuration mistakes rather than states to
    // support, but neither may throw in front of a visitor.
    return Array.from({ length: passes }, () =>
      Array.from({ length: brands }, (_, i) => i),
    );
  }
  const joins = turnJoins(runsPerTurn, labelSlots + brands);
  let best: number[][] | null = null;
  let bestMissing = Number.POSITIVE_INFINITY;
  for (let i = 0; i < SEED_ATTEMPTS; i++) {
    const set = attempt(brands, passes, joins, seed + i * 0x9e37);
    if (!set) continue;
    const missing = brandsMissingAHalf(set, brands, labelSlots);
    if (missing < bestMissing) {
      best = set;
      bestMissing = missing;
      if (missing === 0) break;
    }
  }
  if (best) return best;
  /**
   * ⚠️ THE LAST RESORT STILL BAKES `passes` RUNS. It used to return a single
   * shuffled pass, which sets `u_passes = 1` in the shader and puts the band
   * straight back on the one-tiled-run bug this module exists to kill — a
   * silent re-introduction of the defect rather than a loud failure. Distinct
   * shuffles are worse than a searched set and better than a tiled one: the
   * adjacency is unproven, but the picture still changes from turn to turn.
   */
  const rnd = mulberry32(seed);
  return Array.from({ length: passes }, () => shuffle(brands, rnd));
}
