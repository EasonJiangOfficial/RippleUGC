"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { StatCard } from "../AdminUI";
import type { PfBuilderOverview } from "./types";

/** Overview / monitoring section of the Portfolio Builder dashboard. */
export default function OverviewSection() {
  const [data, setData] = useState<PfBuilderOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/portfolio-builder/overview");
      if (res.ok) setData((await res.json()) as PfBuilderOverview);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = async (portfolioId: string): Promise<void> => {
    setRetrying(portfolioId);
    try {
      await fetch("/api/admin/portfolios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: portfolioId, action: "requeue" }),
      });
      await load();
    } finally {
      setRetrying(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex justify-center py-20">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
      </div>
    );
  }
  if (!data) {
    return (
      <p className="py-12 text-center text-sm text-themed-muted">
        Could not load monitoring data.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-themed">
          Generation monitoring
        </h2>
        <button
          type="button"
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm text-themed-muted hover:text-themed"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      {/* Top-line counts */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard
          label="Total portfolios"
          value={data.portfolioTotal}
          icon={Layers}
          color="primary"
        />
        <StatCard
          label="Live"
          value={
            (data.portfoliosByStatus.LIVE_TRIAL ?? 0) +
            (data.portfoliosByStatus.PAID ?? 0)
          }
          icon={Layers}
          color="green"
        />
        <StatCard
          label="Generating"
          value={data.portfoliosByStatus.GENERATING ?? 0}
          icon={Loader2}
          color="amber"
        />
        <StatCard
          label="Failed"
          value={data.portfoliosByStatus.GENERATION_FAILED ?? 0}
          icon={AlertTriangle}
          color="red"
        />
      </div>

      {/* Job + queue breakdown */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
          <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
            Generation jobs by status
          </h3>
          <div className="space-y-2">
            {Object.entries(data.jobsByStatus).map(([status, count]) => (
              <div
                key={status}
                className="flex items-center justify-between text-sm"
              >
                <span className="text-themed-muted">{status}</span>
                <span className="font-mono tabular-nums font-semibold text-themed">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
          <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
            Queue depth
          </h3>
          {data.queueDepth.available ? (
            <div className="space-y-2 text-sm">
              <Row label="Waiting" value={data.queueDepth.waiting} />
              <Row label="Active" value={data.queueDepth.active} />
              <Row label="Delayed" value={data.queueDepth.delayed} />
              <Row label="Failed (BullMQ)" value={data.queueDepth.failed} />
            </div>
          ) : (
            <p className="text-sm text-[var(--color-warning)]">
              Queue unavailable. Redis may be down.
            </p>
          )}
        </div>
      </div>

      {/* Recent failures */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
          Recent failures
        </h3>
        {data.recentFailures.length === 0 ? (
          <p className="py-6 text-center text-sm text-themed-muted">
            No failed jobs.
          </p>
        ) : (
          <div className="space-y-3">
            {data.recentFailures.map((f) => (
              <div
                key={f.jobId}
                className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-themed">
                      {f.slug}
                    </p>
                    <p className="text-xs text-themed-dim">
                      {f.type} · {new Date(f.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => retry(f.portfolioId)}
                    disabled={retrying === f.portfolioId}
                    className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted hover:text-themed disabled:opacity-50"
                  >
                    {retrying === f.portfolioId ? (
                      <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                    ) : (
                      <RotateCcw className="h-3 w-3" />
                    )}
                    Retry
                  </button>
                </div>
                {f.errorMessage && (
                  <p className="mt-2 break-words rounded bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-1 text-xs text-[var(--color-danger)]">
                    {f.errorMessage.slice(0, 400)}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-themed-muted">{label}</span>
      <span className="font-mono tabular-nums font-semibold text-themed">{value}</span>
    </div>
  );
}
