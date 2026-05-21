/**
 * Abbreviate a count for compact UI display — e.g. 4_200 → "4.2K",
 * 1_300_000 → "1.3M". Shared by every Inspiration card.
 */
export function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}
