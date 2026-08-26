/**
 * Abbreviate a count for compact UI display — e.g. 4_200 → "4.2K",
 * 1_300_000 → "1.3M". Shared by every Inspiration card.
 */

import { formatCompactCount } from "@/lib/format-views";
export function formatCompact(n: number): string {
  if (n < 1_000) return String(Math.round(n));
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

/**
 * Compact "how fresh is this" label for an ISO instant — "today", "3d ago",
 * "2mo ago". Used by the Ask format citation card's trending chip. Returns
 * null for an unparseable input so the caller can simply skip the chip.
 */
export function formatRelativeDays(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return "today";
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}
