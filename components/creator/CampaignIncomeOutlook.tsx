"use client";

/**
 * CampaignIncomeOutlook — display-only Current / Projected / Realistic row for
 * ONE campaign, scoped to the current calendar month (the dominant pay-cycle
 * granularity and the campaign page's default earnings scope).
 *
 * All three numbers come from GET /api/finances (campaignId-scoped) — the
 * exact same canonical earnings + lib/finances/projection.ts math the
 * finances page uses. ZERO duplicated math client-side, and these values
 * NEVER feed payouts or pay cycles.
 */
import { useEffect, useState } from "react";
import { endOfMonth, startOfMonth } from "date-fns";

interface ProjectionLine {
  campaignId: string;
  maxPosts: number;
  basePayPerPost: number | null;
  projected: number;
  attainment: number | null;
  realistic: number | null;
}

interface OutlookData {
  current: number;
  line: ProjectionLine | null;
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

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
      // …Projected/Realistic for the same full month.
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
    <div className="mt-6 bg-black/[0.03] dark:bg-white/[0.03] border border-themed rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-xs text-themed-dim uppercase tracking-wider">
          Income outlook — this month
        </h3>
        <span className="text-[10px] uppercase tracking-wider text-themed-dim border border-themed rounded-md px-1.5 py-0.5">
          Display only
        </span>
      </div>

      {error ? (
        <p className="text-sm text-themed-dim italic">{error}</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Current — exactly the canonical month earnings */}
          <div className="rounded-lg surface-secondary border border-themed p-3">
            <p className="text-xs text-themed-dim mb-1">Current</p>
            <p className="text-lg font-bold text-emerald-400 tabular-nums">
              {data ? fmtMoney(data.current) : "—"}
            </p>
            <p className="text-[11px] text-themed-dim mt-0.5">Earned so far</p>
          </div>

          {/* Projected — max posts × base pay (lib/finances/projection.ts) */}
          <div className="rounded-lg surface-secondary border border-themed p-3">
            <p className="text-xs text-themed-dim mb-1">Projected</p>
            <p className="text-lg font-bold text-blue-400 tabular-nums">
              {line ? fmtMoney(line.projected) : "—"}
            </p>
            <p className="text-[11px] text-themed-dim mt-0.5">
              {line
                ? `${line.maxPosts} post${line.maxPosts === 1 ? "" : "s"} max${
                    line.basePayPerPost !== null
                      ? ` × ${fmtMoney(line.basePayPerPost)}`
                      : ""
                  }`
                : "Max posts × base pay"}
            </p>
          </div>

          {/* Realistic — projection × historical attainment (never faked) */}
          <div className="rounded-lg surface-secondary border border-themed p-3">
            <p className="text-xs text-themed-dim mb-1">Realistic</p>
            <p
              className={`text-lg font-bold tabular-nums ${
                line && line.realistic !== null ? "text-themed" : "text-themed-dim"
              }`}
            >
              {line && line.realistic !== null ? fmtMoney(line.realistic) : "—"}
            </p>
            <p className="text-[11px] text-themed-dim mt-0.5">
              {line && line.attainment !== null
                ? `${Math.round(line.attainment * 100)}% of projection historically`
                : "Not enough history yet"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
