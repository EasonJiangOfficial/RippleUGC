/**
 * Shared formatting + tiny badge components for the admin escrow pages.
 * Not a test file, not a route — a plain client-safe helper module colocated
 * with the pages that use it (mirrors app/admin/components' per-tab helper
 * files).
 */

export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const ENTRY_TYPE_STYLES: Record<string, string> = {
  DEPOSIT: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]",
  DEPOSIT_FEE: "bg-[var(--surface-secondary)] text-themed-muted",
  PAYOUT: "bg-[var(--surface-secondary)] text-themed-muted",
  PAYOUT_FEE: "bg-[var(--surface-secondary)] text-themed-muted",
  REFUND_TO_BRAND: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  ADJUSTMENT: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
};

export function EntryTypeBadge({ type }: { type: string }) {
  const style = ENTRY_TYPE_STYLES[type] ?? "bg-[var(--surface-secondary)] text-themed-muted";
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${style}`}
    >
      {type.replace(/_/g, " ")}
    </span>
  );
}

export function StatusBadge({ status }: { status: "ACTIVE" | "FROZEN" }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
        status === "ACTIVE"
          ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
          : "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]"
      }`}
    >
      {status}
    </span>
  );
}

/** U6 fast-follow (H12) — compact relative age for the proposal queue, e.g.
 * "3m", "5h", "2d". Deliberately coarse (no seconds) — a proposal's age only
 * matters at the minute/hour/day granularity when deciding whether to chase
 * a second admin for approval. */
export function formatAge(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}
