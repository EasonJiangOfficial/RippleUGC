/**
 * Persistent warning on a UGC Deal detail page when connected posts sit
 * outside a trustworthy view / payout window. Renders nothing when the
 * condition is false. Not dismissible: other deal-page banners
 * (RequiredPlatformsNudge) stay up while their condition holds.
 *
 * Tokens only (RIPPLE-LINEAR-SPEC). Warning plate matches
 * components/shadcn/alert.tsx, with themed title/body so the row stays
 * calm instead of painting every word warning-amber.
 */
import { AlertTriangle } from "lucide-react";

export const DEAL_VIEW_WINDOW_BANNER_TITLE =
  "Some videos sit outside this UGC Deal's view window";

export const DEAL_VIEW_WINDOW_BANNER_BODY =
  "Some videos were posted before this UGC Deal existed, or outside the view window. View refresh pulls the latest lifetime views, not the views from payout time. Payout and earnings numbers for those older videos can be off.";

export function DealViewWindowBanner({ visible }: { readonly visible: boolean }) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="deal-view-window-banner"
      className="flex w-full items-start gap-3 rounded-xl border px-4 py-3"
      style={{
        borderColor: "color-mix(in srgb, var(--color-warning) 28%, transparent)",
        background: "color-mix(in srgb, var(--color-warning) 12%, transparent)",
      }}
    >
      <AlertTriangle
        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]"
        aria-hidden="true"
      />
      <div className="min-w-0">
        <p className="text-[13px] font-medium leading-snug tracking-[-0.006em] text-themed">
          {DEAL_VIEW_WINDOW_BANNER_TITLE}
        </p>
        <p className="mt-1 text-[13px] leading-relaxed text-themed-muted">
          {DEAL_VIEW_WINDOW_BANNER_BODY}
        </p>
      </div>
    </div>
  );
}
