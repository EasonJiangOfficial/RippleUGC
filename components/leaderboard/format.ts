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

/** Compact metric formatter (8123456 → "8.1M"). */
export function fmtCompact(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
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
