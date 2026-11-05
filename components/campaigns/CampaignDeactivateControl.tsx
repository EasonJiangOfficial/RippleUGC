"use client";

/**
 * Soft-archive toggle for a creator campaign. Same POST/DELETE
 * `/api/campaigns/[id]/archive` action as before; this file is only the
 * control. Authz stays on the route (owner-scoped) and on the page that
 * chooses to render this.
 *
 * Lives in the campaign PageHeader title row so it is not buried inside
 * Revenue Tracking / view-bonus-and-pay.
 */

const GHOST_BTN =
  "inline-flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:text-themed disabled:opacity-40";

export function CampaignDeactivateControl({
  archivedAt,
  toggling,
  disabled,
  onDeactivate,
  onReactivate,
}: {
  archivedAt: string | null;
  toggling: boolean;
  disabled?: boolean;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  const archived = Boolean(archivedAt);
  return (
    <div
      data-testid="campaign-deactivate-control"
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed">
        <span
          aria-hidden="true"
          className="h-[7px] w-[7px] shrink-0"
          style={{
            backgroundColor: archived
              ? "var(--color-warning)"
              : "var(--color-success)",
          }}
        />
        {archived ? "Deactivated" : "Active"}
      </p>
      <button
        type="button"
        onClick={archived ? onReactivate : onDeactivate}
        disabled={toggling || disabled}
        className={`${GHOST_BTN} shrink-0`}
      >
        {toggling ? "…" : archived ? "Reactivate" : "Deactivate"}
      </button>
    </div>
  );
}
