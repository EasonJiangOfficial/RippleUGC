"use client";

/**
 * Warning on a UGC Deal detail page when connected posts sit outside a
 * trustworthy view / payout window. Renders nothing when the condition is
 * false. Dismiss is a viewer preference (localStorage per deal id): it does
 * not change the underlying data condition.
 *
 * Dismiss is permanent in ordinary use and re-arms ONLY when the drift
 * exposure the creator already declined has materially grown — the rule and
 * the reasoning live in lib/campaigns/deal-view-window-dismiss.ts.
 *
 * Tokens only (RIPPLE-LINEAR-SPEC). Warning plate matches
 * components/shadcn/alert.tsx, with themed title/body so the row stays
 * calm instead of painting every word warning-amber. Dismiss X matches
 * BannerRow (icon size, 44px / 24px hit target, tokens).
 */
import { useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import {
  dealViewWindowBannerDismissKey,
  dealViewWindowDismissBaseline,
  dealViewWindowDismissValue,
  isDealViewWindowDismissed,
} from "@/lib/campaigns/deal-view-window-dismiss";

export const DEAL_VIEW_WINDOW_BANNER_TITLE =
  "Some videos sit outside this UGC Deal's view window";

export const DEAL_VIEW_WINDOW_BANNER_BODY =
  "Some videos were posted before this UGC Deal existed, or outside the view window. View refresh pulls the latest lifetime views, not the views from payout time. Payout and earnings numbers for those older videos can be off.";

export function DealViewWindowBanner({
  visible,
  dealId,
  atRiskViews,
}: {
  readonly visible: boolean;
  readonly dealId: string;
  /** Views carried by the at-risk posts — dealViewWindowRisk().atRiskViews. */
  readonly atRiskViews: number;
}) {
  const dismissKey = dealViewWindowBannerDismissKey(dealId);
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(dismissKey);
      // A legacy dismissal ("1") recorded no exposure. Adopt today's as its
      // baseline so it keeps its promise now AND can re-arm on the next
      // material change, instead of being silent forever.
      if (stored !== null && dealViewWindowDismissBaseline(stored) === null) {
        window.localStorage.setItem(
          dismissKey,
          dealViewWindowDismissValue(atRiskViews),
        );
        setDismissed(true);
        return;
      }
      setDismissed(isDealViewWindowDismissed(stored, atRiskViews));
    } catch {
      setDismissed(false);
    }
  }, [dismissKey, atRiskViews]);

  if (!visible || dismissed !== false) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(
        dismissKey,
        dealViewWindowDismissValue(atRiskViews),
      );
    } catch {
      // localStorage unavailable — stays hidden this session only
    }
  };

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
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug tracking-[-0.006em] text-themed">
          {DEAL_VIEW_WINDOW_BANNER_TITLE}
        </p>
        <p className="mt-1 text-[13px] leading-relaxed text-themed-muted">
          {DEAL_VIEW_WINDOW_BANNER_BODY}
        </p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:h-6 sm:w-6"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
