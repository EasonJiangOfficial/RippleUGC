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
 * ═══ 2026-08-31 — THE PARAGRAPH BECAME ONE WORD AND AN `i` ═════════════════
 * Owner, verbatim, on a screenshot of this row: *"move this subtext into an i
 * icon next to it or something instead of having this big paragraph out"*.
 *
 * ⛔ THIS FILE'S OLD DOCBLOCK ARGUED THE OPPOSITE and was right about the
 * RISK, so read why the risk is gone before putting the paragraph back:
 *
 *   1. "It is reversible" IS the part a creator needs BEFORE clicking, so it
 *      DID NOT GO INTO THE TOOLTIP. The single word "Reversible" stays
 *      printed, next to the button, in every state. What moved behind the `i`
 *      is only the MECHANICS (planner rows, active surfaces, earnings kept) —
 *      detail, not reassurance. A screen that showed "Deactivate" with the
 *      calming half hidden would be strictly worse than the paragraph, which
 *      is the one outcome this split exists to avoid.
 *   2. "A tooltip is unreachable on touch" was true of a bare `title`, and of
 *      a plain Radix tooltip, which closes on `pointerdown`. It is not true of
 *      {@link InfoTip}: a real <button> trigger that opens on hover, on focus
 *      AND on tap. See that file.
 *
 * The confirm step is unchanged — the caller's handler still asks — because
 * the button is in an easy place to hit by accident. Reactivating stays one
 * click: it is the constructive direction.
 */

import { InfoTip } from "@/components/ui/InfoTip";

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
      {/* ⚠️ THE TRIGGER SITS UNDER THE BUTTON, NOT BY THE STATUS CHIP. A
          hesitating hand is on "Deactivate"; an `i` parked at the other end of
          the row is somewhere they never look. */}
      <div className="flex items-center gap-1.5 text-micro text-themed-muted">
        <span data-testid="deal-status-reassurance">
          {archived ? "Reactivate anytime" : "Reversible"}
        </span>
        <InfoTip
          side="bottom"
          label={
            archived
              ? "What being deactivated means"
              : "What deactivating does"
          }
          testId="deal-status-detail"
        >
          {archived
            ? "No new daily planner rows, and hidden from active surfaces. Past posts and earnings are kept."
            : "Deactivating stops new daily planner rows and hides this UGC deal from active surfaces. Earnings and past posts stay intact, and you can reactivate it anytime."}
        </InfoTip>
      </div>
    </div>
  );
}
