/**
 * lib/va/schedule/slots.ts
 *
 * PURE slot-resolution helpers: break avoidance + global stagger (`skipBreaks`)
 * and the deterministic anti-fingerprint `jitter`. Zero I/O, no input mutation.
 */

import { JITTER_MAX_MIN, type ShiftBreak } from "./types";

/** Break-collision push step, minutes. */
const PUSH_STEP_MIN = 5;

/** Is `min` inside any break? Returns the covering break's end, else null. */
function breakEndCovering(
  min: number,
  breaks: readonly ShiftBreak[],
): number | null {
  for (const b of breaks) {
    if (min >= b.startMin && min < b.endMin) return b.endMin;
  }
  return null;
}

/**
 * Resolve a candidate local minute against breaks and already-placed neighbors.
 *
 * - A minute landing inside a break is pushed to that break's end.
 * - Then, while it is within `gapMin` of any neighbor (or lands back inside a
 *   break), it is pushed forward in `PUSH_STEP_MIN` steps until clear.
 *
 * `placedSameDayMins` is the set of local minutes already placed for the SAME
 * day across ALL of the VA's campaigns (the global stagger constraint). Inputs
 * are not mutated. The returned value may exceed the shift end — the caller
 * treats that as overflow.
 */
export function skipBreaks(
  candidateMin: number,
  breaks: readonly ShiftBreak[],
  placedSameDayMins: readonly number[],
  gapMin: number,
): number {
  let min = candidateMin;
  const bEnd = breakEndCovering(min, breaks);
  if (bEnd !== null) min = bEnd;

  // Guarded loop: each iteration strictly increases `min`, so it terminates.
  for (let guard = 0; guard < 10_000; guard += 1) {
    const inBreak = breakEndCovering(min, breaks);
    if (inBreak !== null) {
      min = inBreak;
      continue;
    }
    const collides = placedSameDayMins.some(
      (p) => Math.abs(min - p) < gapMin,
    );
    if (!collides) return min;
    min += PUSH_STEP_MIN;
  }
  return min;
}

// ─── Jitter ──────────────────────────────────────────────────────────────────

/** Deterministic 32-bit djb2 hash of a string (stable across runs). */
function djb2(input: string): number {
  let h = 5381;
  for (let i = 0; i < input.length; i += 1) {
    h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

/**
 * Deterministic per-video jitter in whole minutes within [−maxMin, +maxMin].
 * The same `videoId` always yields the same jitter (anti-fingerprint spread
 * that is stable across replays). Default bound ±3 min (§2.2).
 */
export function jitter(videoId: string, maxMin: number = JITTER_MAX_MIN): number {
  const span = maxMin * 2 + 1; // e.g. maxMin=3 → 7 buckets [-3..+3]
  return (djb2(videoId) % span) - maxMin;
}
