"use client";

/**
 * CampaignIncomeOutlook — display-only Projected row for ONE campaign,
 * scoped to the current calendar month (the dominant pay-cycle granularity
 * and the campaign page's default earnings scope).
 *
 * ⛔ NO "Earned so far" figure (owner 2026-10-20: "dont have ui repeating
 * same info multiple times"). At the deal page's default view the Earnings
 * tile already shows this month's earned — the same quantity, same scope.
 *
 * The number comes from GET /api/finances (campaignId-scoped) — the exact
 * same lib/finances/creator-projection.ts math the finances page uses. ZERO
 * duplicated math client-side, and it NEVER feeds payouts or pay cycles.
 */
import { useEffect, useState } from "react";
import { endOfMonth, startOfMonth } from "date-fns";

interface ProjectionLine {
  campaignId: string;
  maxPosts: number;
  basePayPerPost: number | null;
  projected: number;
}


function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function CampaignIncomeOutlook({
  campaignId,
  className = "mt-4",
}: {
  campaignId: string;
  /** Outer spacing. Defaults to the historical `mt-4` band spacing; a column
      child passes "mt-0" and lets its parent stack own the gap. */
  className?: string;
}) {
  const [line, setLine] = useState<ProjectionLine | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const now = new Date();
    const start = startOfMonth(now);
    const end = endOfMonth(now);
    const params = new URLSearchParams({
      campaignId,
      // The earnings read is narrowed to the same month the projection
      // covers, so the server does not sum the deal's whole history.
      start: start.toISOString(),
      end: end.toISOString(),
      projGranularity: "month",
      projStart: start.toISOString(),
      projEnd: end.toISOString(),
    });
    fetch(`/api/finances?${params}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load outlook (${res.status})`);
        return res.json();
      })
      .then((body) => {
        if (cancelled) return;
        setLine(
          (body.projection?.byCampaign as ProjectionLine[] | undefined)?.find(
            (l) => l.campaignId === campaignId,
          ) ?? null,
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load outlook");
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  return (
    /* One figure, stated as a dense row. A stat does not need a box of its
       own to be a stat. */
    <div
      className={`${className} bg-[var(--surface-secondary)] border border-themed rounded-xl px-4 py-3`}
      data-testid="campaign-income-outlook"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-xs text-themed-dim uppercase tracking-wider">
          Income outlook: this month
        </h3>
        <span className="text-[10px] uppercase tracking-wider text-themed-dim border border-themed rounded-md px-1.5 py-0.5">
          Display only
        </span>
      </div>

      {error ? (
        <p className="mt-2 text-sm text-themed-dim">{error}</p>
      ) : (
        /* Projected — max posts × base pay (lib/finances/creator-projection.ts) */
        <div className="mt-2 flex flex-wrap items-baseline gap-2">
          <span className="text-xs text-themed-dim">Projected</span>
          <span className="text-base font-medium text-themed-muted tabular-nums">
            {line ? fmtMoney(line.projected) : "-"}
          </span>
          <span className="text-[11px] text-themed-dim">
            {line
              ? `${line.maxPosts} post${line.maxPosts === 1 ? "" : "s"} max${
                  line.basePayPerPost !== null
                    ? ` × ${fmtMoney(line.basePayPerPost)}`
                    : ""
                }`
              : "Max posts × base pay"}
          </span>
        </div>
      )}
    </div>
  );
}
