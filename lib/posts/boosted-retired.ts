/**
 * lib/posts/boosted-retired.ts — BOOSTED POSTING HAS ENDED (owner 2026-10-21).
 *
 * Owner, verbatim: "turn off boosted posting across the board for everyone,
 * swello is disconinuiign services" and "for posting boosted posting no longer
 * exists". Every post write path strips Swello intent with these two helpers,
 * so an old client (or a crafted request) can never stamp a target the normal
 * rail would then refuse, and nothing is ever sent to Swello.
 */

/** The Swello-only modes a per-account settings entry can carry. */
function isSwelloMode(value: unknown): boolean {
  const mode = (value as { mode?: unknown } | null | undefined)?.mode;
  return mode === "SWELLO" || mode === "SWELLO_ACCOUNT_DEFAULTS";
}

/** Drop every Swello-mode entry from a per-account settings map. Native entries stay. */
export function withoutSwelloModes<T>(map: Record<string, T> | undefined): Record<string, T> | undefined {
  if (!map) return map;
  return Object.fromEntries(Object.entries(map).filter(([, value]) => !isSwelloMode(value)));
}

/** The PostTarget columns that mean "send this through Swello". */
export const SWELLO_TARGET_INTENT_KEYS = [
  "igFacebookCrosspost",
  "swelloUseAccountDefaults",
  "swelloTrialReel",
  "tiktokSoundUrl",
] as const;

type SwelloTargetIntentKey = (typeof SWELLO_TARGET_INTENT_KEYS)[number];
/** Distributes over a union, so each target shape keeps its own fields. */
type WithoutIntent<T> = T extends unknown ? Omit<T, SwelloTargetIntentKey> : never;

/** A new target without any Swello intent column. */
export function withoutSwelloTargetIntent<T extends object>(target: T): WithoutIntent<T> {
  const copy = { ...target } as Record<string, unknown>;
  for (const key of SWELLO_TARGET_INTENT_KEYS) delete copy[key];
  return copy as WithoutIntent<T>;
}
