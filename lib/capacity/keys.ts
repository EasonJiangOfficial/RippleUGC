/**
 * Shared Redis key builders for the capacity feature.
 *
 * Kept in its own dependency-free module so the lightweight, hot-path
 * `instrument.ts` (imported by scraping / publishing / embedding chokepoints)
 * does not transitively pull in `collectors.ts` (which imports prisma +
 * asr-budget). Both `instrument.ts` and `collectors.ts` import from here.
 */

/** Redis key where the latest captured RapidAPI rate-limit headers are stashed. */
export function rapidApiHeaderKey(host: string): string {
  return `usage:rapidapi:${host}:headers`;
}
