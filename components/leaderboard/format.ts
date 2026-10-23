/**
 * Pure leaderboard metric formatters — NO "use client" boundary.
 *
 * These live apart from `shared.tsx` (which IS a client module) so that SERVER
 * components can both import AND CALL them. Calling a function exported from a
 * "use client" module from inside a server component throws at runtime
 * ("Attempted to call fmtCompact() from the server but it's on the client") —
 * which is exactly what broke the server-rendered /creators/[slug] profile.
 *
 * `shared.tsx` re-exports both for its existing client consumers, so importing
 * `{ fmtCompact }` from "@/components/leaderboard/shared" keeps working in
 * client components. SERVER components must import from THIS module directly.
 */

import { formatCompactCount } from "@/lib/format-views";

/**
 * Compact metric formatter (8123456 → "8.1M").
 *
 * The unit table, the carry rule and the `B` tier all live in
 * `formatCompactCount` (lib/format-views.ts, PR #1556). This is the
 * LEADERBOARD wrapper around it, and it exists only for the three things that
 * function deliberately does not do, because its own callers (single post view
 * counts) never need them:
 *
 *   - negatives — leaderboard deltas go both ways ("-1.5K vs prior")
 *   - non-finite / null input — chart tick formatters are fed loose values
 *   - sub-unit rounding — "13", not "12.6"
 *
 * Do NOT re-add a unit ladder here. Two ladders is how 999,950 came to print
 * "1000.0K" on one card and "1.0M" on another.
 */
export function fmtCompact(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0";
  return `${v < 0 ? "-" : ""}${formatCompactCount(Math.round(Math.abs(v)))}`;
}

/** Whole-dollar currency formatter for leaderboard money ("$1,234"). */
export function fmtMoney(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "$0";
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}
