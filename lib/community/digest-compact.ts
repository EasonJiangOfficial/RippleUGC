/**
 * Compact number for a Discord digest — 812 · 3.9K · 10.9M · 1.4B.
 *
 * Its own local ladder rather than `formatCompactCount` (lib/format-views.ts)
 * because the digest contract strips a trailing ".0" ("1M", not "1.0M").
 *
 * CARRY. Each cutoff sits BELOW the raw divisor so a value that would round up
 * to a full thousand of the unit below promotes into the next unit instead:
 * 999,999 takes the M branch and prints "1M", never "1000K"; 999,999,950 takes
 * the B branch and prints "1B", never "1000M". `999_500` / `999_500_000` are
 * the same 0.9995 fraction of their divisor, so the two tiers round alike.
 *
 * Server-safe: no `"use client"` import, so the worker and the card renderer
 * can both call it. Shared by discord-digest.ts (the chat message) and
 * digest-card-image.ts (the rendered PNG) — they carried byte-identical
 * private copies until 2026-08-26, and a tier added to one missed the other.
 */
export function formatCompact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 999_500) return `${(v / 1000).toFixed(1)}K`.replace(".0K", "K");
  if (v < 999_500_000)
    return `${(v / 1_000_000).toFixed(1)}M`.replace(".0M", "M");
  return `${(v / 1_000_000_000).toFixed(1)}B`.replace(".0B", "B");
}
