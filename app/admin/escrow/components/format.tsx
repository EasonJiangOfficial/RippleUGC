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
  DEPOSIT: "bg-[var(--color-success)]/15 text-[var(--color-success)]",
  DEPOSIT_FEE: "bg-[var(--surface-secondary)] text-themed-muted",
  PAYOUT: "bg-[var(--surface-secondary)] text-themed-muted",
  PAYOUT_FEE: "bg-[var(--surface-secondary)] text-themed-muted",
  REFUND_TO_BRAND: "bg-[var(--color-warning)]/15 text-[var(--color-warning)]",
  ADJUSTMENT: "bg-[var(--color-warning)]/15 text-[var(--color-warning)]",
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
          ? "bg-[var(--color-success)]/15 text-[var(--color-success)]"
          : "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
      }`}
    >
      {status}
    </span>
  );
}
