"use client";

/**
 * CampaignIncomeOutlook — display-only Current / Projected row for ONE
 * campaign, scoped to the current calendar month (the dominant pay-cycle
 * granularity and the campaign page's default earnings scope).
 *
 * Both numbers come from GET /api/finances (campaignId-scoped) — the exact
 * same canonical earnings + lib/finances/projection.ts math the finances
 * page uses. ZERO duplicated math client-side, and these values NEVER feed
 * payouts or pay cycles.
 */
import { useEffect, useState } from "react";
import { endOfMonth, startOfMonth } from "date-fns";

interface ProjectionLine {
  campaignId: string;
  maxPosts: number;
  basePayPerPost: number | null;
  projected: number;
}

interface OutlookData {
  current: number;
  line: ProjectionLine | null;
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Micro-caps mono label (visual spec § Type — `micro`). */
const LABEL = "font-mono text-micro uppercase text-themed-muted";

export function CampaignIncomeOutlook({ campaignId }: { campaignId: string }) {
  const [data, setData] = useState<OutlookData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const now = new Date();
    const start = startOfMonth(now);
    const end = endOfMonth(now);
    const params = new URLSearchParams({
      campaignId,
      // Current = canonical earnings for this calendar month…
      start: start.toISOString(),
      end: end.toISOString(),
      // …Projected for the same full month.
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
        const line: ProjectionLine | null =
          (body.projection?.byCampaign as ProjectionLine[] | undefined)?.find(
            (l) => l.campaignId === campaignId,
          ) ?? null;
        setData({ current: body.summary?.totalEarned ?? 0, line });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load outlook");
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  const line = data?.line ?? null;

  return (
    <div className="surface-secondary mt-6 border border-[var(--hairline)] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className={LABEL}>Income outlook: this month</h3>
        {/* Tag variant: 1px current-colour border, 2px radius, no fill. */}
        <span className="rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-themed-muted">
          Display only
        </span>
      </div>

      {error ? (
        <p className="text-body-sm italic text-themed-muted">{error}</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Current — exactly the canonical month earnings */}
          <div className="surface-card p-3">
            <p className={LABEL}>Current</p>
            <p className="mt-2 font-mono text-[20px] font-semibold leading-none tabular-nums text-[var(--color-success)]">
              {data ? fmtMoney(data.current) : "-"}
            </p>
            <p className="mt-1.5 text-body-sm text-themed-muted">Earned so far</p>
          </div>

          {/* Projected — max posts × base pay (lib/finances/projection.ts) */}
          <div className="surface-card p-3">
            <p className={LABEL}>Projected</p>
            <p className="mt-2 font-mono text-[20px] font-semibold leading-none tabular-nums text-themed">
              {line ? fmtMoney(line.projected) : "-"}
            </p>
            <p className="mt-1.5 text-body-sm text-themed-muted">
              {line
                ? `${line.maxPosts} post${line.maxPosts === 1 ? "" : "s"} max${
                    line.basePayPerPost !== null
                      ? ` × ${fmtMoney(line.basePayPerPost)}`
                      : ""
                  }`
                : "Max posts × base pay"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
