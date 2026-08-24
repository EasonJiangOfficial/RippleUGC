"use client";

/**
 * DealStatusControl — the UGC deal's Active / Deactivated state plus the
 * button that flips it.
 *
 * It used to live INSIDE the Revenue Tracking card, above the pay fields.
 * Deactivating has nothing to do with revenue: it stops new daily planner rows
 * and hides the deal from active surfaces. It is a page-level action, so it
 * now sits in the page header, across from the deal name.
 *
 * The explanatory sentence stays WITH the button rather than behind a tooltip
 * or inside the confirm: "it is reversible" is the part a creator needs to
 * read BEFORE clicking, and a tooltip is unreachable on touch. The confirm
 * step itself is unchanged — the caller's handler still asks — because the
 * button is now in a far easier place to hit by accident. Reactivating stays
 * one click: it is the constructive direction.
 */
export function DealStatusControl({
  archived,
  busy,
  disabled,
  onDeactivate,
  onReactivate,
}: {
  archived: boolean;
  busy: boolean;
  disabled?: boolean;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  return (
    <div
      className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end"
      data-testid="deal-status-control"
    >
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-medium uppercase tracking-wider ${
            archived
              ? "border-themed text-themed-dim"
              : "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${archived ? "bg-[var(--text-dim)]" : "bg-[var(--color-success)]"}`}
            aria-hidden
          />
          {archived ? "Deactivated" : "Active"}
        </span>
        <button
          type="button"
          onClick={archived ? onReactivate : onDeactivate}
          disabled={busy || disabled}
          className="rounded-md border border-themed-strong px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
        >
          {busy ? "…" : archived ? "Reactivate" : "Deactivate"}
        </button>
      </div>
      <p className="max-w-[22rem] text-[11px] leading-snug text-themed-dim sm:text-right">
        {archived
          ? "No new daily rows and hidden from active surfaces. Past posts and earnings are kept. Reactivate anytime."
          : "Deactivating stops new daily planner rows and hides this UGC deal from active surfaces. Earnings and past posts stay intact, and it is reversible."}
      </p>
    </div>
  );
}
