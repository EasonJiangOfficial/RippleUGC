"use client";

import { Info, TrendingDown } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  Tooltip as HoverTip,
  TooltipContent as HoverTipContent,
  TooltipProvider as HoverTipProvider,
  TooltipTrigger as HoverTipTrigger,
} from "@/components/shadcn/tooltip";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import type { CalendarMonthLoss } from "@/components/finances/EarningsCalendar";
import {
  formatLocalMonthHeading,
  localMonthKey,
} from "@/lib/finances/earnings-calendar";

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * "Money Lost" (owner, 2026-10-17: "use negative psychology"). Loss framing,
 * stated plainly in dollars: what the creator's unposted daily-target videos
 * would have earned (computeMissedEarnings' rate ladder). An ESTIMATE for the calendar's
 * displayed month, never added to any earned, profit or payout figure.
 */
export function MoneyLostCard({
  loss,
  now,
}: {
  loss: CalendarMonthLoss;
  /** Test/harness clock; defaults to the real one. */
  now?: Date;
}) {
  const period =
    loss.month === localMonthKey(now)
      ? "this month"
      : `in ${formatLocalMonthHeading(loss.month)}`;
  // Owner, 2026-10-19: "it should be money missed not posts missed".
  const value = loss.missed > 0 ? fmtMoney(-loss.total) : fmtMoney(0);
  const subtitle =
    loss.missed > 0
      ? `Left on the table ${period}. Estimated from your average pay per video.`
      : `Every daily video target met ${period}`;
  return (
    <Card data-testid="money-lost-card" className="p-5 min-w-0">
      <div className="flex items-center gap-3 mb-3 min-w-0">
        <MeaningIcon
          meaning="money"
          icon={TrendingDown}
          tile
          tileSize={32}
          className="w-4 h-4"
          tileClassName="rounded-xl"
        />
        <span className="text-xs text-themed-dim truncate">Money Lost</span>
        <HoverTipProvider delayDuration={0}>
          <HoverTip>
            <HoverTipTrigger asChild>
              <button
                type="button"
                aria-label="How money lost is estimated"
                data-testid="money-lost-info"
                className="ml-auto inline-flex shrink-0 items-center justify-center rounded-sm text-themed-dim transition-colors hover:text-themed-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
              >
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </HoverTipTrigger>
            <HoverTipContent side="bottom" className="max-w-xs">
              For every finished day under your daily video target, we use
              your average pay per video on that deal. With no history yet, we
              use the deal&apos;s pay terms, then your other deals, then
              Ripple&apos;s average. Not part of your earnings or payouts.
            </HoverTipContent>
          </HoverTip>
        </HoverTipProvider>
      </div>
      <p
        className={`text-xl sm:text-2xl font-bold truncate tabular-nums ${
          loss.missed > 0 ? "text-[var(--color-danger)]" : "text-themed"
        }`}
        title={value}
      >
        {value}
      </p>
      <p className="mt-1 text-caption text-themed-muted">{subtitle}</p>
    </Card>
  );
}
